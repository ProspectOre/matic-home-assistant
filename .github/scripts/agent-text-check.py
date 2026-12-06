#!/usr/bin/env python3
"""Fail when a repository's agent-facing text drifts from what tools can verify.

Usage: agent-text-check.py [REPO_ROOT]
One canonical copy is kept by the repository owner; each repository vendors it
byte-identical at .github/scripts/agent-text-check.py and runs it in `ci`.
Optional REPO_ROOT/.github/agent-text.json:
  {"agent_docs": ["docs/agent-*.md"], "line_limits": {"docs/big.md": 300},
   "secret_allow": ["App/fixture.pem"], "reference_skip": ["projects/*.md"]}
reference_skip is for paths outside this repository, such as wiki cards, that CI
cannot see.

Checks (stdlib only, no network):
  claude-import   CLAUDE.md, when present, is exactly "@AGENTS.md"; an AGENTS.md
                  needs that CLAUDE.md beside it so every agent loads one file.
  reference       every relative Markdown link and backticked repo path in agent
                  docs resolves. Absolute machine paths, URLs, globs and
                  placeholders are skipped.
  size            agent docs stay within 150 lines unless line_limits says more.
  hook            every script under .claude/hooks/ is registered in
                  .claude/settings.json; an unregistered hook never runs.
  attribution     the head commit message and the pull request title carry no
                  AI/tool attribution (Co-Authored-By an AI, "Generated with ...").
  secret          no tracked text file holds a private key or a live-format token
                  (test files and Firebase client configs are skipped).
Agent docs: AGENTS.md and CLAUDE.md anywhere, .claude/**/*.md, .cursor/**,
.cursorrules, .github/copilot-instructions.md, plus agent_docs globs.
"""

import fnmatch
import json
import os
import re
import subprocess
import sys
from pathlib import Path

MAX_LINES = 150
LINK = re.compile(r"(?<!!)\[[^\]]*\]\(([^)\s]+)(?:\s+\"[^\"]*\")?\)")
TICK = re.compile(r"`([^`\n]+)`")
PATHISH = re.compile(r"^[A-Za-z0-9_.@-][A-Za-z0-9_./@+-]*$")
KNOWN_EXT = re.compile(r"\.(md|mdc|py|mjs|js|ts|tsx|sh|json|yml|yaml|toml|swift|kt|kts|gradle|plist|xcstrings|txt|rb|go)$")
ATTRIBUTION = [
    re.compile(r"^co-authored-by:.*(claude|anthropic|openai|codex|copilot|chatgpt|gpt-|gemini|cursor)", re.I | re.M),
    re.compile(r"generated (with|by) \[?(claude|codex|chatgpt|copilot|gemini|cursor)", re.I),
    re.compile(r"\U0001F916 generated", re.I),
]
TOKEN_SHAPES = {
    "private key": re.compile(r"-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----[ \t]*\r?\n[A-Za-z0-9+/=]{40,}"),
    "AWS access key": re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
    "GitHub token": re.compile(r"\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})\b"),
    "Slack token": re.compile(r"\bxox[abposr]-[A-Za-z0-9-]{10,}\b"),
    "Anthropic key": re.compile(r"\bsk-ant-[A-Za-z0-9_-]{20,}"),
    "OpenAI key": re.compile(r"\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{40,}"),
    "Google API key": re.compile(r"\bAIza[0-9A-Za-z_-]{35}\b"),
    "Stripe key": re.compile(r"\b[rs]k_live_[A-Za-z0-9]{20,}"),
}
# Test fixtures hold fake keys on purpose; Firebase client config keys are public identifiers.
DEFAULT_SECRET_ALLOW = ["test/*", "tests/*", "*/test/*", "*/tests/*", "*/__tests__/*", "*Tests/*", "*/fixtures/*",
                        "test_*", "*/test_*", "*_test.*", "*.test.*", "*.spec.*", "*Test.kt", "*Tests.swift",
                        "*GoogleService-Info*.plist", "*google-services*.json"]
AGENT_GLOBS = ["AGENTS.md", "*/AGENTS.md", "CLAUDE.md", "*/CLAUDE.md", ".claude/*.md", ".claude/*/*.md",
               ".claude/*/*/*.md", ".cursor/*", ".cursor/*/*", ".cursorrules", ".github/copilot-instructions.md"]


def attributed(text):
    """True when text carries AI/tool attribution; merge-pr refuses such squash messages too."""
    return any(p.search(text or "") for p in ATTRIBUTION)


def tracked(root):
    try:
        out = subprocess.run(["git", "-C", str(root), "ls-files", "-z"], capture_output=True, check=True).stdout
        return sorted(p for p in out.decode().split("\0") if p)
    except (OSError, subprocess.CalledProcessError):
        return sorted(str(p.relative_to(root)) for p in root.rglob("*") if p.is_file() and ".git" not in p.parts)


def agent_docs(files, extra):
    globs = AGENT_GLOBS + list(extra)
    return [f for f in files if any(fnmatch.fnmatchcase(f, g) for g in globs)]


def strip_code_blocks(text):
    return re.sub(r"^(```|~~~).*?^\1", "", text, flags=re.S | re.M)


def candidate_paths(text):
    body = strip_code_blocks(text)
    for target in LINK.findall(body):
        yield target, True
    for token in TICK.findall(body):
        yield token, False


def ignored(root, path):
    try:
        return subprocess.run(["git", "-C", str(root), "check-ignore", "-q", "--no-index", path],
                              capture_output=True).returncode == 0
    except OSError:
        return False


def unresolved(root, doc, target, is_link, files, skip=()):
    target = target.split("#", 1)[0].split("?", 1)[0].strip()
    if any(fnmatch.fnmatchcase(target, g) for g in skip):
        return False
    if not target or re.match(r"^[a-z][a-z0-9+.-]*:", target, re.I) or target.startswith(("/", "~", "$")):
        return False
    if not is_link:
        if " " in target or not PATHISH.match(target) or any(c in target for c in "*<>{}|"):
            return False
        if target.startswith(("-", "@")) or re.fullmatch(r"\.[A-Za-z0-9]+", target):
            return False
        if not (KNOWN_EXT.search(target) or target.endswith("/") and "/" in target.rstrip("/")):
            return False
    clean = target.rstrip("/")
    base = Path(doc).parent
    for cand in {os.path.normpath(base / clean), os.path.normpath(clean)}:
        if cand.startswith(".."):
            continue
        if cand in files or any(f.startswith(cand + "/") for f in files) or (root / cand).exists():
            return False
    if not is_link:
        name = clean.lstrip("./")
        if any(f == name or f.endswith("/" + name) or ("/" + name + "/") in ("/" + f) for f in files):
            return False
    tail = "/" if target.endswith("/") else ""
    return not any(ignored(root, p + tail) for p in {os.path.normpath(base / clean), os.path.normpath(clean)})


def check(root, event_path=None):
    root = Path(root).resolve()
    errors = []
    cfg_path = root / ".github/agent-text.json"
    cfg = json.loads(cfg_path.read_text()) if cfg_path.exists() else {}
    files = tracked(root)
    fileset = set(files)
    docs = agent_docs(files, cfg.get("agent_docs", []))

    for agents in [f for f in files if f == "AGENTS.md" or f.endswith("/AGENTS.md")]:
        claude = str(Path(agents).parent / "CLAUDE.md").lstrip("./") or "CLAUDE.md"
        if claude not in fileset:
            errors.append(f"claude-import: {claude} missing beside {agents}; add it containing @AGENTS.md")
    for claude in [f for f in files if f == "CLAUDE.md" or f.endswith("/CLAUDE.md")]:
        if (root / claude).read_text().strip() != "@AGENTS.md":
            errors.append(f"claude-import: {claude} must contain only @AGENTS.md")

    limits = cfg.get("line_limits", {})
    for doc in docs:
        path = root / doc
        if not path.is_file() or path.suffix not in (".md", ".mdc", "") and doc != ".cursorrules":
            continue
        text = path.read_text(errors="replace")
        limit = limits.get(doc, MAX_LINES)
        lines = text.count("\n") + (0 if text.endswith("\n") else 1)
        if lines > limit:
            errors.append(f"size: {doc} has {lines} lines (limit {limit}); move procedure into code or split by task")
        for target, is_link in candidate_paths(text):
            if unresolved(root, doc, target, is_link, fileset, cfg.get("reference_skip", [])):
                errors.append(f"reference: {doc} points to {target}, which does not exist")

    hooks = [f for f in files if f.startswith(".claude/hooks/")]
    if hooks:
        settings = (root / ".claude/settings.json").read_text() if (root / ".claude/settings.json").exists() else ""
        for hook in hooks:
            if Path(hook).name not in settings:
                errors.append(f"hook: {hook} is not registered in .claude/settings.json, so it never runs")

    messages = []
    try:
        messages.append(("head commit", subprocess.run(["git", "-C", str(root), "log", "-1", "--format=%B"],
                                                       capture_output=True, text=True, check=True).stdout))
    except (OSError, subprocess.CalledProcessError):
        pass
    event_path = event_path or os.environ.get("GITHUB_EVENT_PATH")
    if event_path and Path(event_path).is_file():
        pr = json.loads(Path(event_path).read_text()).get("pull_request") or {}
        messages.append(("pull request title", pr.get("title") or ""))
    for where, text in messages:
        if attributed(text):
            errors.append(f"attribution: {where} carries AI/tool attribution; remove it")

    allow = DEFAULT_SECRET_ALLOW + list(cfg.get("secret_allow", []))
    for f in files:
        if any(fnmatch.fnmatchcase(f, g) for g in allow):
            continue
        path = root / f
        try:
            if path.stat().st_size > 2_000_000:
                continue
            text = path.read_text()
        except (OSError, UnicodeDecodeError):
            continue
        for shape, pattern in TOKEN_SHAPES.items():
            if pattern.search(text):
                errors.append(f"secret: {f} contains what looks like a {shape}; remove it or list the file in secret_allow")
    return errors


def main(argv):
    errors = check(argv[1] if len(argv) > 1 else ".")
    for e in errors:
        print(f"::error::{e}" if os.environ.get("GITHUB_ACTIONS") else e)
    if errors:
        return 1
    print("agent-text: ok")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
