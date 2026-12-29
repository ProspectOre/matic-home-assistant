#!/usr/bin/env python3
"""Fail when a repository's agent-facing text drifts from what tools can verify.

Usage: agent-text-check.py [REPO_ROOT]
One canonical copy is kept by the repository owner. A repository that uses it
vendors it byte-identical at .github/scripts/agent-text-check.py and runs it in
`ci`; the owner's daily check reports copies that differ.
Optional REPO_ROOT/.github/agent-text.json:
  {"agent_docs": ["docs/agent-*.md"], "line_limits": {"docs/big.md": 300},
   "secret_allow": ["App/fixture.pem"], "reference_skip": ["projects/*.md"],
   "attribution": false}
reference_skip is for paths outside this repository, such as wiki cards, that CI
cannot see. "attribution": false hands that check to a repository's own job.

Checks (stdlib only, no network):
  claude-import   CLAUDE.md, when present, is exactly "@AGENTS.md"; an AGENTS.md
                  needs that CLAUDE.md beside it so every agent loads one file.
  reference       every relative Markdown link and backticked repo path in agent
                  docs resolves. Absolute machine paths, URLs, globs and
                  placeholders are skipped.
  size            agent docs stay within 150 lines unless line_limits says more.
  hook            every script directly in .claude/hooks/ is named by a hook
                  command in .claude/settings.json; an unregistered hook never runs. Docs,
                  data files and helpers that another hook sources are exempt.
  attribution     no pull request title carries AI/tool attribution (an AI
                  Co-Authored-By trailer, a "Generated with <tool>" line).
                  In a commit, that text or an AI tool as the author only warns:
                  removing it means rewriting pushed history, which agents may
                  not force-push, so a failure would hold the pull request up.
                  GitHub's default squash message turns such an author into a
                  Co-authored-by trailer, so a warned pull request is merged
                  with its own message. On a pull request every commit from its base to
                  its head is read (check out with fetch-depth: 0, or the head and
                  base are fetched from origin, and a shallow clone is deepened;
                  when either stays missing, or fewer commits are found than the
                  pull request has, the check warns). A pull request into another
                  branch skips commits already on the default branch: they passed
                  its own checks, and a merge of it into a release branch would
                  otherwise re-read history that cannot be rewritten. On any other
                  event, the head commit. A title edited after the last run is not
                  re-checked, and a push run may be skipped when its tree already
                  passed; merge-pr refuses an attributed squash message on the
                  merges it makes.
  secret          no tracked text file holds a private key or a live-format token
                  (test files, Firebase client configs and files over 2 MB are
                  skipped). Only the file and the kind of match are printed, never
                  the match.
Agent docs: AGENTS.md and CLAUDE.md anywhere, .claude/**/*.md, .cursor/**,
.cursorrules, .github/copilot-instructions.md, plus agent_docs globs.
"""

import fnmatch
import json
import os
import re
import shlex
import subprocess
import sys
from pathlib import Path

MAX_LINES = 150
LINK = re.compile(r"(?<!!)\[[^\]]*\]\(([^)\s]+)(?:\s+\"[^\"]*\")?\)")
TICK = re.compile(r"`([^`\n]+)`")
# A reference-style link definition, `[label]: target "title"`, whose target may start the next line;
# a footnote (`[^1]: ...`) is not one.
LINK_DEF = re.compile(r"^ {0,3}\[(?!\^)[^\]]+\]:[ \t]*(?:\n[ \t]*)?<?([^\s>]+)>?", re.M)
PATHISH = re.compile(r"^[A-Za-z0-9_.@-][A-Za-z0-9_./@+-]*$")
KNOWN_EXT = re.compile(r"\.(md|mdc|py|mjs|js|ts|tsx|sh|json|yml|yaml|toml|swift|kt|kts|gradle|plist|xcstrings|txt|rb|go|"
                       r"sql|html|css|xml)$")
TOOLS = r"(?:claude|codex|chatgpt|copilot|gemini|cursor)"
# A tool may carry its maker's name: "GitHub Copilot", "OpenAI Codex", "Google Gemini", "Anthropic Claude".
VENDOR = r"(?:(?:github|google|openai|anthropic|microsoft)[ \t]+)"
VENDOR_HANDLE = r"(?:(?:github|google|openai|anthropic|microsoft)-)"  # the same in a bot handle
ATTRIBUTION = [
    # A trailer naming a tool, not a person who shares a first name: a bare "Claude" is a person's
    # name unless its address is a tool's (the next pattern), so Claude needs a product or model word.
    re.compile(r"^co-authored-by:[ \t]*(?:" + VENDOR + TOOLS + r"\b[^<\n]*|claude[ \t]+(?:code|opus|sonnet|haiku|fable|ai)\b[^<\n]*|anthropic\w*|"
               r"openai\w*|codex\w*|copilot\w*|chatgpt|gpt-[\w.-]+|gemini[\w .-]*|cursor(?:[ \t]*agent)?)[ \t]*<",
               re.I | re.M),
    # A trailer whose address is a tool's, whatever name it carries, including a tool's GitHub App
    # noreply address (`123+claude[bot]@users.noreply.github.com`).
    re.compile(r"^co-authored-by:[^\n<]*<[^>\n]*(?:@anthropic\.com|@openai\.com|@cursor\.(?:com|sh)|"
               r"copilot@users\.noreply\.github\.com|"
               r"(?<=[<+])" + VENDOR_HANDLE + "?" + TOOLS + r"[\w-]*\[bot\]@users\.noreply\.github\.com)>", re.I | re.M),
    # A "Generated with <tool>" line, not prose that mentions generated output mid-sentence: at a
    # line start it must be the whole line (a wrapped sentence goes on after the tool's name).
    re.compile(r"^[\W_]*generated (?:with|by) \[?" + VENDOR + "?" + TOOLS + r"(?:[ \t]+(?:code|agent|cli|ai))?\]?"
               r"(?:\([^)\n]*\))?[\W_]*$", re.I | re.M),
    # The same line-start tag followed by a separator and a description, as in a title
    # "Generated with GitHub Copilot: add map support"; a wrapped sentence has no separator.
    re.compile(r"^[\W_]*generated (?:with|by) \[?" + VENDOR + "?" + TOOLS + r"(?:[ \t]+(?:code|agent|cli|ai))?\]?"
               r"(?:\([^)\n]*\))?[ \t]*(?:[:|\u00b7\u2013\u2014]|[ \t]-[ \t])", re.I | re.M),
    # The same tag after a separator; a hyphen counts only after a space, so "auto-generated by Codex" is prose.
    re.compile(r"(?:[(\[|\u00b7\u2014][ \t]*|[ \t]-[ \t]*)generated (?:with|by) \[?" + VENDOR + "?" + TOOLS + r"\b", re.I | re.M),
]
NEWLINE = r"(?:\r?\n|(?:\\r)?\\n)"  # a real line break or a JSON-escaped one
TOKEN_SHAPES = {
    # Legacy PEM and OpenPGP armor may put headers (Proc-Type, DEK-Info; Version, Comment) and a blank line
    # before the body.
    "private key": re.compile(r"-----BEGIN (?:(?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY|PGP PRIVATE KEY BLOCK)-----"
                              r"[ \t]*" + NEWLINE +
                              r"(?:[A-Za-z][A-Za-z0-9-]*:[^\r\n\\]*" + NEWLINE + r"){0,8}(?:[ \t]*" + NEWLINE + r")?"
                              r"[A-Za-z0-9+/=]{40,}"),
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


def git(root, *args):
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0"}
    return subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True, env=env)


def commits_to_check(root, pr):
    """(where, author, message) to check for attribution: the PR's own commits, or the head commit on a push.
    The message is None when the commits can't be read.

    A pull_request checkout is GitHub's synthetic merge commit, often at depth 1, so its
    message is "Merge X into Y"; read the PR head instead, fetching it when it is absent."""
    if not pr:
        out = git(root, "log", "-1", "--format=%an <%ae>%n%B")
        author, _, body = out.stdout.partition("\n")
        return [("head commit", author, body)] if out.returncode == 0 else []
    head = (pr.get("head") or {}).get("sha") or ""
    base = (pr.get("base") or {}).get("sha") or ""
    count = max(int(pr.get("commits") or 1), 1)
    if not re.fullmatch(r"[0-9a-f]{40}", head):
        return [("pull request commits", "", None)]
    if git(root, "cat-file", "-e", head + "^{commit}").returncode != 0:
        git(root, "fetch", "--no-tags", "--quiet", "--depth", str(count + 1), "origin", ref_for(pr, head))
    if git(root, "cat-file", "-e", head + "^{commit}").returncode != 0:
        return [("pull request commits", "", None)]
    # Without the base, the newest commits by date could be the base's own after a merge from it,
    # hiding older PR commits, so the base is fetched and the commits count as unread without it.
    if not re.fullmatch(r"[0-9a-f]{40}", base):
        return [("pull request commits", "", None)]
    if git(root, "cat-file", "-e", base + "^{commit}").returncode != 0:
        git(root, "fetch", "--no-tags", "--quiet", "--depth", "1", "origin", base)
    if git(root, "cat-file", "-e", base + "^{commit}").returncode != 0:
        return [("pull request commits", "", None)]
    found = pr_log(root, base, head)
    # A shallow clone stops the log at its boundary, so earlier commits would pass unread.
    if found is not None and len(found) < count and git(root, "rev-parse", "--is-shallow-repository").stdout.strip() == "true":
        git(root, "fetch", "--no-tags", "--quiet", "--unshallow", "origin", ref_for(pr, head))
        found = pr_log(root, base, head)
    if found is None or len(found) < count:
        return [("pull request commits", "", None)]
    landed = default_tip(root, pr)
    found = pr_log(root, base, head, landed) if landed else found
    return [("pull request commits", "", None)] if found is None else found


def default_tip(root, pr):
    """The default branch's tip for a pull request into another branch, or None."""
    base = pr.get("base") or {}
    branch = (base.get("repo") or {}).get("default_branch") or ""
    if not branch or base.get("ref") == branch or not re.fullmatch(r"[\w.-]+(?:/[\w.-]+)*", branch):
        return None
    ref = f"refs/remotes/origin/{branch}"
    if git(root, "rev-parse", "-q", "--verify", ref + "^{commit}").returncode != 0:
        git(root, "fetch", "--no-tags", "--quiet", "origin", f"+refs/heads/{branch}:{ref}")
    out = git(root, "rev-parse", "-q", "--verify", ref + "^{commit}")
    return out.stdout.strip() if out.returncode == 0 else None


def ref_for(pr, head):
    return f"+refs/pull/{int(pr.get('number') or 0)}/head" if pr.get("number") else head


def pr_log(root, base, head, landed=None):
    out = git(root, "log", "--format=%H%n%an <%ae>%n%B%x00", f"{base}..{head}", *(["--not", landed] if landed else []))
    if out.returncode != 0:
        return None
    found = []
    for entry in out.stdout.split("\0"):
        sha, _, rest = entry.strip("\n").partition("\n")
        author, _, body = rest.partition("\n")
        if sha:
            found.append((f"commit {sha[:12]}", author, body))
    return found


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
    for target in LINK.findall(body) + LINK_DEF.findall(body):
        yield target, True
    for token in TICK.findall(body):
        yield token, False


def ignored(root, path):
    try:
        return subprocess.run(["git", "-C", str(root), "check-ignore", "-q", "--no-index", "--", path],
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
    # A Markdown link resolves beside its document only; a backticked path may also be repo-root relative.
    cands = {os.path.normpath(base / clean)} | (set() if is_link else {os.path.normpath(clean)})
    for cand in cands:
        if cand.startswith(".."):
            continue
        if cand in files or any(f.startswith(cand + "/") for f in files) or (root / cand).exists():
            return False
    if not is_link:
        name = clean
        while name.startswith("./"):
            name = name[2:]
        if any(f == name or f.endswith("/" + name) or ("/" + name + "/") in ("/" + f) for f in files):
            return False
    tail = "/" if target.endswith("/") else ""
    return not any(ignored(root, p + tail) for p in cands)


RUNNERS = {"bash", "sh", "zsh", "dash", "source", ".", "python", "python3", "node", "ruby", "perl"}
PREFIX_WORDS = {"exec", "command", "env", "time", "nohup", "if", "then", "else", "elif", "do", "while", "until",
                "!", "{", "&&", "||"}


def runs_script(name, script):
    """True when shell text runs the file called name: as a command word, or as the script an
    interpreter or `source`/`.` reads. A mention in a comment, a string or an argument does not count."""
    text = re.sub(r"\\\n", " ", script)
    for line in text.splitlines():
        try:
            lexer = shlex.shlex(line, posix=True, punctuation_chars=";&|()<>")
            lexer.whitespace_split = True
            tokens = list(lexer)
        except ValueError:
            continue
        command = []
        for token in tokens + [";"]:
            if token and set(token) <= set(";&|()<>"):
                if command_runs(name, command):
                    return True
                command = []
            else:
                command.append(token)
    return False


def command_runs(name, words):
    words = [w for w in words if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*=.*", w)]
    while words and words[0] in PREFIX_WORDS:
        words = words[1:]
    if not words:
        return False
    if words[0].rsplit("/", 1)[-1] == name:
        return True
    if words[0].rsplit("/", 1)[-1] in RUNNERS:
        script = next((w for w in words[1:] if not w.startswith("-")), "")
        return script.rsplit("/", 1)[-1] == name
    return False


def registered_hook_commands(path, errors):
    """Return every hooks.<event>[].hooks[] command line in a Claude settings file. An entry with
    `args` (exec form, run without a shell) counts as its command and arguments quoted together."""
    if not path.is_file():
        return []
    try:
        settings = json.loads(path.read_text())
    except (ValueError, UnicodeDecodeError):
        errors.append("hook: .claude/settings.json is not valid JSON, so no hook in it can run")
        return []
    commands = []
    events = settings.get("hooks") if isinstance(settings, dict) else None
    for matchers in (events.values() if isinstance(events, dict) else []):
        for matcher in (matchers if isinstance(matchers, list) else []):
            entries = matcher.get("hooks") if isinstance(matcher, dict) else None
            for entry in (entries if isinstance(entries, list) else []):
                command = entry.get("command") if isinstance(entry, dict) else None
                args = entry.get("args") if isinstance(entry, dict) else None
                if isinstance(command, str) and isinstance(args, list) and all(isinstance(a, str) for a in args):
                    commands.append(shlex.join([command, *args]))
                elif isinstance(command, str):
                    commands.append(command)
    return commands


def check(root, event_path=None, warnings=None):
    """The problems that fail the check. What only warns is added to the warnings list, when given."""
    root = Path(root).resolve()
    errors = []
    warnings = [] if warnings is None else warnings
    cfg_path = root / ".github/agent-text.json"
    cfg = json.loads(cfg_path.read_text()) if cfg_path.exists() else {}
    files = tracked(root)
    fileset = set(files)
    docs = agent_docs(files, cfg.get("agent_docs", []))

    for agents in [f for f in files if f == "AGENTS.md" or f.endswith("/AGENTS.md")]:
        claude = (Path(agents).parent / "CLAUDE.md").as_posix()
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

    hooks = [f for f in files if f.startswith(".claude/hooks/") and f.count("/") == 2
             and Path(f).suffix not in (".md", ".txt", ".json", ".yml", ".yaml")]
    if hooks:
        commands = registered_hook_commands(root / ".claude/settings.json", errors)
        bodies = {h: (root / h).read_text(errors="replace") for h in hooks if (root / h).is_file()}
        # A hook runs when a settings command runs it, or a hook that runs sources or calls it.
        reached = [h for h in hooks if any(runs_script(Path(h).name, c) for c in commands)]
        for runner in reached:
            reached += [h for h in hooks if h not in reached and runs_script(Path(h).name, bodies.get(runner, ""))]
        for hook in hooks:
            if hook not in reached:
                errors.append(f"hook: {hook} is not registered in .claude/settings.json, so it never runs")

    if cfg.get("attribution", True):
        event_path = event_path or os.environ.get("GITHUB_EVENT_PATH")
        pr = {}
        if event_path and Path(event_path).is_file():
            pr = json.loads(Path(event_path).read_text()).get("pull_request") or {}
        if attributed(pr.get("title")):
            errors.append("attribution: pull request title carries AI/tool attribution; remove it")
        found = len(warnings)
        for where, author, text in commits_to_check(root, pr):
            if text is None:
                warnings.append(f"attribution: could not read the {where}; check out with fetch-depth: 0")
            elif attributed(text):
                warnings.append(f"attribution: {where} carries AI/tool attribution")
            # Read as the trailer a squash merge would write for this author.
            if author and attributed(f"Co-authored-by: {author}"):
                warnings.append(f"attribution: {where} is authored by {author}")
        if pr and len(warnings) > found:
            warnings.append("attribution: leave the commits as they are; squash merge with your own --subject and "
                            "--body, so the default message can't carry this to the base branch")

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
    warnings = []
    errors = check(argv[1] if len(argv) > 1 else ".", warnings=warnings)
    actions = os.environ.get("GITHUB_ACTIONS")
    for w in warnings:
        print(f"::warning::{w}" if actions else f"warning: {w}")
    for e in errors:
        print(f"::error::{e}" if actions else e)
    if errors:
        return 1
    print("agent-text: ok")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
