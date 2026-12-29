#!/usr/bin/env python3
"""Fail when a repository's workflows drift from the delivery contract.

Usage: delivery-contract.py [REPO_ROOT]
Reads REPO_ROOT/.github/delivery-contract.json:
  {"workflows": {"ci.yml": "ci", "release.yml": "dispatch", "nightly.yml": "nightly"},
   "hosted": false, "dependabot": true}
Kinds: ci (pull_request + push to main + concurrency), dispatch (workflow_dispatch /
workflow_call / repository_dispatch only), nightly (one schedule, at most one file).
deploy (push to main and/or a schedule, optional workflow_dispatch, on a
throwaway pool runner even when hosted:true, top-level concurrency on one fixed
group name shared by every deploy workflow, never cancelling a running deploy).
GitHub keeps one pending run per group, so a newer run replaces an older waiting
one; each deploy ships the newest main.
hosted:false requires each visible runs-on list to contain self-hosted and rejects
reusable-workflow jobs whose runner cannot be proven; a dispatch workflow may call a
dispatch file in the same repository that only workflow_call starts, since its runners
are checked here too. A ci job may instead use exactly
SWITCHABLE_RUNS_ON: GitHub-hosted ubuntu-24.04-arm while the repository is public (free,
and it keeps fork heads off the pool), the pool's Linux labels while it is private.
It does so only when the allowlist above SWITCHABLE_GUARD holds (switchable_refusals):
a lexically plain file, an explicit read-only token, no credentials, and the guard
first with nothing that runs past it; deploy, dispatch and nightly jobs may not, and
any other expression or hosted label still fails. No repository variable chooses a
runner: a workflow that reads vars.CI_LINUX_RUNNER fails (RUNNER_VARIABLE).
A runs-on naming a retired host (RETIRED_RUNNER_LABELS) fails in every workflow.
Contract: wiki workflows/delivery-contract.md. Stdlib only; no YAML parser needed.
"""

import json
import re
import sys
from pathlib import Path

KINDS = {"ci", "deploy", "dispatch", "nightly"}
DEPLOY_EVENTS = {"push", "schedule", "workflow_dispatch"}
DEPLOY_GROUP = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]*")
LOCAL_CALL = re.compile(r"\s*uses:\s+\./\.github/workflows/([A-Za-z0-9._-]+\.ya?ml)\s*")
DISPATCH_EVENTS = {"workflow_dispatch", "workflow_call", "repository_dispatch"}
KEY = re.compile(r"""^\s*(?:-\s*)?(['"]?)([A-Za-z_]+)\1\s*(?::.*)?$""")
RUNS_ON = re.compile(r"""^(\s*)(['"]?)runs-on\2\s*:\s*(.*)$""")
BLOCK_HEADER = re.compile(r"[|>][0-9+-]*(?:[ \t]+#.*|[ \t]*)$")
NODE_PROPERTY = re.compile(r"[&!][^ \t]*")
QUOTED = re.compile(r""""(?:[^"\\]|\\.)*"|'(?:[^']|'')*'""")
JOB_PROPERTY = re.compile(r"^\s*(?:([A-Za-z_][A-Za-z0-9_-]*)|'([^']+)'|\"([^\"]+)\")\s*:")
# The one runs-on expression a ci job may use instead of a literal pool list: hosted
# only for a public repository, the pool for every private run.
SWITCHABLE_RUNS_ON = (
    """${{ github.event.repository.visibility == 'public' && fromJSON('["ubuntu-24.04-arm"]') """
    """|| fromJSON('["self-hosted","ephemeral","linux-arm64"]') }}"""
)
# The retired owner switch that could move private CI to billed hosted runners.
RUNNER_VARIABLE = re.compile(r"CI_LINUX_RUNNER", re.I)
# The pool's light class serves only a workflow's final `ci` fan-in job: seconds of
# work and no checkout, so it never waits behind full lanes (runner-pool `light`).
GATE_LABEL = "linux-arm64-gate"
# The runner pool's classes (scripts/runner-pool/pool.json): a CI job asks for exactly one.
POOL_LABELS = {"linux-arm64", "linux-arm64-android", "xcode-27", GATE_LABEL}
# Labels of hosts that no longer run CI. A job that asks for one queues forever,
# since no registered runner carries it (the Mac mini was retired in the Mac
# Studio cutover, wiki workflows/mac-studio-cutover.md).
RETIRED_RUNNER_LABELS = {"mac-mini", "mini"}
SWITCHABLE_GATE_RUNS_ON = SWITCHABLE_RUNS_ON.replace('"linux-arm64"', f'"{GATE_LABEL}"')
WORKFLOW_KEY = re.compile(r"^\s*(?:([A-Za-z_][A-Za-z0-9_-]*)|'([^']+)'|\"([^\"]+)\")\s*:\s*(.*)$")
# A ci job may use SWITCHABLE_RUNS_ON only when everything below holds. It is an
# allowlist: what the scan cannot classify refuses the switch.
#  1. Lexical safety, whole file: no anchors, aliases, merge keys or tags; no
#     backslash in a double-quoted scalar; no multi-line quoted scalars; no tabs,
#     document markers or directives (lexically_unsafe).
#  2. An explicit read-only token: the job declares permissions: as a block of
#     READ_SCOPES entries set to read or none, and a workflow-level permissions:
#     is absent or the same (read_only_permissions).
#  3. No credentials anywhere in the workflow: no secrets context or secrets:
#     inherit, no environment:, no id-token, and no github.token.
#  4. The guard first, and nothing escapes it: the first step is exactly
#     SWITCHABLE_GUARD; no continue-on-error; no if: using a status function
#     (rule 9: success(), always(), failure() or cancelled()), except a job-level
#     if: always() on an aggregate job (runs_past_a_failed_guard).
#  5. Keys are matched case-sensitively, as GitHub reads them; expression contexts
#     case-insensitively.
#  6. (A copy with a real YAML parser also runs these rules on the parsed mapping;
#     this stdlib copy has none.)
#  7. Nothing runs before, or changes how, the guard runs: no services:,
#     container:, defaults: or env: on the switchable job, no defaults: or env: at
#     the workflow's top level (a default shell, BASH_ENV, LD_PRELOAD or a runner
#     hook would run first), and no shell: or working-directory: on the guard step
#     (SWITCHABLE_GUARD has neither). Env a later step needs goes on that step.
#  8. Block style only: no flow collection ({...} or [...]) as any value or list
#     item, and every line outside quoted strings, comments and block scalar bodies
#     is a key or a list item's scalar (scan); anything else refuses.
#  9. Every root-level key counts wherever it sits, before or after jobs:
#     (switchable_refusals reads them from a whole-file scan).

# The first step every switchable job must run, before any checkout: it fails a
# runner that is neither a pool VM nor, in a public repository, GitHub-hosted, and a
# fork head. Lines are compared stripped; the step's name is free. RUNNER_* cannot be
# overridden by a workflow, an unset RUNNER_ENVIRONMENT counts as self-hosted, and
# VISIBILITY comes from the event, so a private run on a hosted runner fails. It names no
# shell or working-directory (rule 7): the runner's default bash -e runs it, and a
# runner without bash fails the [[ test, so the guard still fails closed.
SWITCHABLE_GUARD = (
    "env:",
    "EVENT: ${{ github.event_name }}",
    "HEAD_REPO: ${{ github.event.pull_request.head.repo.full_name }}",
    "VISIBILITY: ${{ github.event.repository.visibility }}",
    "run: |",
    'case "${RUNNER_ENVIRONMENT:-self-hosted}:$VISIBILITY:$RUNNER_NAME" in self-hosted:*:pool-*|github-hosted:public:*) ;; '
    '*) echo "::error::$RUNNER_NAME is neither a disposable pool VM nor, for a public repository, '
    'a GitHub-hosted runner."; exit 1 ;; esac',
    'if [[ "$EVENT" == pull_request* && "$HEAD_REPO" != "$GITHUB_REPOSITORY" ]]; then',
    'echo "::error::Fork pull requests are held: push the branch to $GITHUB_REPOSITORY to run CI."',
    "exit 1",
    "fi",
)
# GITHUB_TOKEN scopes a switchable job may name, each only as read or none.
# id-token is absent on purpose: an OIDC token is a credential.
READ_SCOPES = frozenset({
    "actions", "attestations", "checks", "contents", "deployments", "discussions", "issues", "models",
    "packages", "pages", "pull-requests", "repository-projects", "security-events", "statuses",
})
READ_ENTRY = re.compile(r"""(['"]?)([a-z-]+)\1\s*:\s*(['"]?)(read|none)\3""")
# Credentials, in any case and spacing: the secrets context (secrets.X, secrets[...],
# secrets: inherit), an OIDC token, and GITHUB_TOKEN.
CREDENTIALS = re.compile(
    r"\bsecrets\b|\bid-token\b|\bgithub\s*(?:\.\s*token\b|\[\s*['\"]token['\"]\s*\])", re.I)
# Any status function replaces GitHub's implicit success() gate, so even
# ${{ !success() }} or success() || x runs after the guard fails (rule 9).
STATUS_FUNCTIONS = ("success(", "always(", "failure(", "cancelled(")
BLOCK_SCALAR = re.compile(r"[|>][1-9+-]{0,2}$")
# A mapping key after any "- " prefixes; keys are case-sensitive.
KEY_LINE = re.compile(r"""^(['"]?)([A-Za-z_][A-Za-z0-9_-]*)\1\s*:(?:\s+(.*))?$""")


def width_of(line):
    return len(line) - len(line.lstrip(" "))


def block_end(lines, start):
    """Index after the block of the mapping key on lines[start]."""
    width = width_of(lines[start])
    return next((j for j in range(start + 1, len(lines)) if lines[j].strip() and width_of(lines[j]) <= width),
                len(lines))


def quoted_end(text, start):
    """Index after the quoted scalar opening at text[start], or None if it does not close."""
    quote = text[start]
    index = start + 1
    while index < len(text):
        if quote == '"' and text[index] == "\\":
            index += 2
            continue
        if text[index] == quote:
            if quote == "'" and text[index + 1:index + 2] == "'":
                index += 2
                continue
            return index + 1
        index += 1
    return None


def quoted_unsafe(text, start):
    """End of the quoted scalar at text[start], or None when it does not close on the
    line or is double-quoted with a backslash (an escape could spell anything)."""
    end = quoted_end(text, start)
    if end is None or (text[start] == '"' and "\\" in text[start:end]):
        return None
    return end


def node_kind(text):
    """Classify the node starting at text, following mapping values on the same line:
    "bad" for an anchor, alias, tag, merge key or a form this cannot read, "plain" for
    a plain scalar, "block" for a block scalar header, else "other"."""
    while True:
        text = text.lstrip()
        if text in ("-", "?") or text[:2] in ("- ", "? "):
            text = text[1:]
            continue
        break
    if not text:
        return "other"
    if text[0] in "&*!" or text.startswith("<<"):
        return "bad"  # Anchor, alias, tag or merge key.
    if text[0] in "[{":
        return "bad"  # Rule 8: block style only, no flow collections.
    if text[0] in "|>":
        return "block" if BLOCK_SCALAR.fullmatch(text) else "bad"
    if text[0] in "'\"":
        end = quoted_unsafe(text, 0)
        if end is None:
            return "bad"  # Multi-line or escaped: refuse rather than guess.
        rest = text[end:].lstrip()
        if rest.startswith(":"):
            return node_kind(rest[1:])
        return "other" if not rest else "bad"
    match = re.search(r":(?:\s|$)", text)
    return node_kind(text[match.end():]) if match else "plain"


def list_item_scalar(text):
    """True when text (a list item without its dash) is one scalar, not a mapping."""
    if text[:1] in ("'", '"'):
        end = quoted_unsafe(text, 0)
        return end is not None and not text[end:].strip()
    return not re.search(r":(?:\s|$)", text)


def scan(lines):
    """The YAML lines that carry structure: (index, width, column, text), where column
    is where the innermost node starts and text has no comment. Block scalar bodies
    (lines at or deeper than the body's first line) and plain-scalar continuations
    are skipped. Returns None for anything rule 1 refuses."""
    tokens = []
    plain_column = None  # Lines deeper than this continue a plain scalar.
    block_column = None  # A block scalar header's node column, until its body starts.
    body_indent = None   # A block scalar body's indent: its first non-empty line's.
    for index, raw in enumerate(lines):
        if not raw.strip():
            continue
        width = width_of(raw)
        if block_column is not None:
            body_indent = width if width > block_column else None
            block_column = None
        if body_indent is not None:
            if width >= body_indent:
                continue  # Block scalar text: no YAML tokens inside.
            body_indent = None
        if plain_column is not None:
            if width > plain_column:
                continue  # A plain scalar's continuation: a scalar has no children.
            plain_column = None
        if "\t" in raw or raw.startswith(("---", "...", "%")):
            return None  # Tabs, document markers, directives.
        if re.match(r"\s*(?:- +)*[?:](?:\s|$)", raw):
            return None  # Explicit "? key" / ": value" entries.
        text = without_inline_comment(raw).strip()
        if not text:
            continue
        kind = node_kind(text)
        if kind == "bad":
            return None
        # The node belongs to the innermost entry on the line: after "- " a sibling
        # key sits deeper than the dash, so measure from that node.
        column, rest = width, text
        while rest[:2] in ("- ", "? "):
            after = rest[2:]
            column += 2 + width_of(after)
            rest = after.lstrip(" ")
        if not KEY_LINE.match(rest) and not (text.startswith("- ") and list_item_scalar(rest)):
            return None  # Rule 8: a line that is neither a key nor a list item's scalar.
        tokens.append((index, width, column, rest))
        if kind == "plain":
            plain_column = column
        elif kind == "block":
            block_column = column
    return tokens


def lexically_unsafe(lines):
    """Rule 1, whole file."""
    return scan(lines) is None


def keys(lines):
    """(index, width, column, key, value) for every mapping key line; key is None only
    for a list item's scalar, which belongs to the key above it. scan() refuses any
    other line, so nothing here is unattributed."""
    found = []
    for index, width, column, rest in scan(lines) or ():
        match = KEY_LINE.match(rest)
        found.append((index, width, column, match.group(2) if match else None,
                      (match.group(3) or "").strip() if match else rest))
    return found


def read_only_permissions(lines, index, value):
    """Rule 2: the permissions key on lines[index] is a block of read/none entries."""
    children = [line for line in lines[index + 1:block_end(lines, index)] if line.strip()]
    if value:
        return False  # read-all, write-all, a flow mapping or anything else inline.
    if not children or len({width_of(line) for line in children}) != 1:
        return False
    for line in children:
        match = READ_ENTRY.fullmatch(without_inline_comment(line).strip())
        if not match or match.group(2) not in READ_SCOPES:
            return False
    return True


def job_steps(job):
    """The job's steps as lists of lines, or None when it has no readable steps block."""
    body = [line for line in job[1:] if line.strip()]
    if not body or width_of(body[0]) <= width_of(job[0]):
        return None
    property_width = width_of(body[0])
    start = next((i for i, line in enumerate(job) if i and line.strip() and width_of(line) == property_width
                  and re.fullmatch(r"""(['"]?)steps\1\s*:""", without_inline_comment(line).strip())), None)
    if start is None:
        return None
    items = [line for line in job[start + 1:block_end(job, start)] if line.strip()]
    if not items or not items[0].lstrip().startswith("- "):
        return None
    dash = width_of(items[0])
    steps = []
    for line in items:
        if width_of(line) == dash:
            if not line.lstrip().startswith("- "):
                return None
            steps.append([line])
        elif width_of(line) > dash:
            steps[-1].append(line)
        else:
            return None
    return steps


def first_step_is_guard(job):
    """True when the job's steps start with exactly SWITCHABLE_GUARD."""
    steps = job_steps(job)
    if not steps:
        return False
    step = steps[0]
    if not re.fullmatch(r"name: \S.*", step[0].strip()[2:].strip()):
        return False
    return tuple(line.strip() for line in step[1:]) == SWITCHABLE_GUARD


def runs_past_a_failed_guard(job):
    """Rule 4: something in the job could run after its guard step fails.

    Refused anywhere in the job: continue-on-error; an if: using any status function
    (success(), always(), failure() or cancelled()) in any spelling or case; an if: that is empty, a block scalar or
    spans lines. The one exception is a job-level if: of exactly always() on an
    aggregate job: it has needs:, no uses:, container: or services:, and no step
    besides the guard but one run step that reads needs. Its steps still default to
    success(), so a failed guard skips them."""
    found = keys(job)
    if not found:
        return True
    property_width = found[1][1] if len(found) > 1 else None
    steps = job_steps(job) or []
    aggregate = (any(key == "needs" and width == property_width for _, width, _, key, _ in found)
                 and not any(key in ("uses", "container", "services") for _, _, _, key, _ in found)
                 and len(steps) <= 2
                 and all(re.search(r"^\s*(?:- )?run\s*:", "\n".join(step), re.M)
                         and re.search(r"\bneeds\s*\.", "\n".join(step), re.I) for step in steps[1:]))
    nonblank = [i for i, line in enumerate(job) if line.strip()]
    for index, width, column, key, value in found:
        if key == "continue-on-error":
            return True
        if key != "if":
            continue
        later = [i for i in nonblank if i > index]
        if (not value or value[0] in "|>"
                or (later and width_of(job[later[0]]) > column)):
            return True  # Not readable on one line: refuse rather than guess.
        if value[0] in "'\"":
            end = quoted_unsafe(value, 0)
            if end is None or value[end:].strip():
                return True
            value = value[1:end - 1].replace("''", "'")
        condition = re.sub(r"\s+", "", value).lower()
        if not any(function in condition for function in STATUS_FUNCTIONS):
            continue
        job_level = width == property_width and column == width
        if not (job_level and aggregate and condition in ("always()", "${{always()}}")):
            return True
    return False


def switchable_refusals(lines, jobs_line, job_start):
    """The rules a switchable job at lines[job_start] breaks; empty when it may switch."""
    if lexically_unsafe(lines):
        return ["yaml"]
    refusals = []
    if CREDENTIALS.search("\n".join(lines)):
        refusals.append("credentials")
    found = keys(lines)
    if any(key == "environment" for _, _, _, key, _ in found):
        refusals.append("environment")
    for index, width, _, key, value in found:
        if key == "permissions" and width == 0 and not read_only_permissions(lines, index, value):
            refusals.append("workflow permissions")
        if key in ("defaults", "env") and width == 0:
            refusals.append(f"workflow {key}")
    job = lines[job_start:block_end(lines, job_start)]
    job_keys = keys(job)
    property_width = job_keys[1][1] if len(job_keys) > 1 else None
    declared = [(index, value) for index, width, _, key, value in job_keys
                if key == "permissions" and width == property_width]
    if len(declared) != 1 or not read_only_permissions(job, *declared[0]):
        refusals.append("job permissions")
    refusals.extend(f"job {key}" for _, width, _, key, _ in job_keys
                    if width == property_width and key in ("services", "container", "defaults", "env"))
    if not first_step_is_guard(job):
        refusals.append("guard")
    if runs_past_a_failed_guard(job):
        refusals.append("runs past the guard")
    return refusals


def uncommented(text):
    """Return the text without comment lines."""
    lines = text.splitlines()
    return "\n".join(line for line in lines if not line.lstrip().startswith("#"))


def without_inline_comment(value):
    """Strip a YAML comment outside quoted scalars, if one is present."""
    quote = None
    index = 0
    while index < len(value):
        char = value[index]
        if quote == '"' and char == "\\":
            index += 2
            continue
        if quote == "'" and value[index:index + 2] == "''":
            index += 2
            continue
        if quote:
            if char == quote:
                quote = None
        elif char in "'\"":
            quote = char
        elif char == "#" and (index == 0 or value[index - 1].isspace()):
            return value[:index].rstrip()
        index += 1
    return value.strip()


def flow_items(value):
    """Return the items of a one-line flow list `[a, 'b']` (None if not one).

    An anchored, aliased or tagged item is not the text it shows, so the list is refused.
    """
    if not (value.startswith("[") and value.endswith("]")):
        return None
    if any(re.match(r"\s*[&*!]", item) for item in value[1:-1].split(",")):
        return None
    items = [t.strip().strip("'\"") for t in value[1:-1].split(",")]
    return [t for t in items if t]



def block_items(lines, start, indent):
    """Return a block sequence at or below the mapping-key indentation."""
    items = []
    list_indent = None
    for nxt in lines[start:]:
        if nxt.strip() == "":
            continue
        width = len(nxt) - len(nxt.lstrip(" "))
        if list_indent is None:
            if width < indent:
                return None
            list_indent = width
        if width < list_indent:
            break
        if width > list_indent:
            return None
        m = re.match(r"^\s*-(?!\s*[&*!])\s*(['\"]?)([^#'\"]*?)\1\s*(#.*)?$", nxt)
        if not m:
            # A mapping key ends the list; an item it cannot read must not vanish.
            if items and not nxt.lstrip().startswith("-"):
                break
            return None
        items.append(m.group(2).strip())
    return items


def triggers(text):
    """Return the event names under the top-level `on:` key (None if unparseable)."""
    lines = uncommented(text).splitlines()
    for i, line in enumerate(lines):
        m = re.match(r"""^(?:on|'on'|"on"):\s*(.*)$""", line)
        if not m:
            continue
        inline = m.group(1).split("#", 1)[0].strip()
        if inline:
            names = flow_items(inline) if inline.startswith("[") else [inline]
            if names is None or not names:
                return None
            if all(re.fullmatch(r"[A-Za-z_]+", n) for n in names):
                return set(names)
            return None
        found = set()
        indent = None
        mode = None
        last_event_empty = False
        for nxt in lines[i + 1 :]:
            if nxt.strip() == "":
                continue
            width = len(nxt) - len(nxt.lstrip(" "))
            if width == 0 and not nxt.startswith("-"):
                break
            if indent is None:
                indent = width
                mode = "list" if nxt.lstrip().startswith("-") else "mapping"
            if mode == "list":
                if width < indent:
                    return None
                if width > indent:
                    return None
                if not nxt.lstrip().startswith("-"):
                    return None
                k = KEY.match(nxt)
                if not k or ":" in k.group(0):
                    return None
                found.add(k.group(2))
                continue
            if width > indent:
                continue
            if width == indent and nxt.lstrip().startswith("-"):
                if last_event_empty:
                    continue
                return None
            k = KEY.match(nxt)
            if width < indent or not k:
                return None
            if ":" not in k.group(0):
                return None
            found.add(k.group(2))
            last_event_empty = not k.group(0).partition(":")[2].split("#", 1)[0].strip()
        return found or None
    return None


def ci_push_branches(text):
    """Return the sole supported push branch list, or None for an unsafe shape."""
    lines = uncommented(text).splitlines()
    for i, line in enumerate(lines):
        on = re.match(r"^(?:on|'on'|\"on\"):\s*(.*)$", line)
        if not on:
            continue
        if on.group(1).split("#", 1)[0].strip():
            return None
        event_indent = None
        push_line = None
        for j in range(i + 1, len(lines)):
            current = lines[j]
            if not current.strip():
                continue
            leading = re.match(r"^[ \t]*", current).group(0)
            if "\t" in leading:
                return None
            width = len(leading)
            if width == 0:
                break
            if event_indent is None:
                event_indent = width
            if width < event_indent:
                break
            if width != event_indent:
                continue
            key = KEY.match(current)
            if not key:
                return None
            if key.group(2) == "push":
                if push_line is not None:
                    return None
                push_line = j
                if ":" not in key.group(0) or key.group(0).partition(":")[2].split("#", 1)[0].strip():
                    return None
        if push_line is None:
            return None

        push_indent = len(lines[push_line]) - len(lines[push_line].lstrip(" "))
        child_indent = None
        branch_line = None
        branches = None
        for j in range(push_line + 1, len(lines)):
            current = lines[j]
            if not current.strip():
                continue
            leading = re.match(r"^[ \t]*", current).group(0)
            if "\t" in leading:
                return None
            width = len(leading)
            if width <= push_indent:
                break
            if child_indent is None:
                child_indent = width
            if width == child_indent and current.lstrip().startswith("-"):
                if branch_line is not None and branches is None:
                    continue
                return None
            if width != child_indent:
                if branches is not None and width > child_indent:
                    return None
                continue
            key = KEY.match(current)
            if not key:
                return None
            if key.group(2) != "branches" or branch_line is not None:
                return None
            branch_line = j
            if ":" not in key.group(0):
                return None
            value = key.group(0).partition(":")[2].split("#", 1)[0].strip()
            if value:
                if not re.fullmatch(r'''\[\s*(?:main|'main'|"main")\s*,?\s*\]''', value):
                    return None
                branches = ["main"]
        if branch_line is None:
            return None
        if branches is None:
            branch_indent = len(lines[branch_line]) - len(lines[branch_line].lstrip(" "))
            branches = block_items(lines, branch_line + 1, branch_indent)
        return branches if branches == ["main"] else None
    return None


# str.splitlines ends a line at each of these; YAML parsers differ or do not.
ODD_LINE_BREAKS = re.compile("[\x0b\x0c\x1c-\x1e\x85\u2028\u2029]")


def unreadable_keys(text):
    """Return the lines whose keys the line checks below cannot read as YAML would.

    Those checks look for keys such as runs-on as they are written. YAML can also spell
    one as a double-quoted key holding an escape ("runs-\\x6fn":), an explicit key (? KEY)
    or an alias (*name :), and a quoted value left open at the end of a line can make the
    following lines look like something they are not. All four are refused, wherever they
    are, with other spellings that parsers read differently: a tag or anchor on a key or
    run into other text, a quote straight after a colon in a flow collection, a # straight
    after a value, a block scalar header on its own line and an unusual line break. So is a
    flow collection continued left of the line it opened on or level with it, except by its
    closing bracket, which would look like the end of its job or a new key. Block scalar bodies (run: |) are text and are skipped.
    """
    bad = [line.strip() for line in text.split("\n") if ODD_LINE_BREAKS.search(line)]
    depth = 0  # Open flow collections, which may span lines.
    opened = 0  # The indent of the line that opened the outermost one.
    body_indent = None  # The indent a block scalar's body lines must exceed.
    for line in text.splitlines():
        indent = len(line) - len(line.lstrip(" "))
        if body_indent is not None:
            if not line.strip() or indent > body_indent:
                continue
            body_indent = None
        # Level with the opening line, only a closing bracket is not read as a new key.
        if depth and not re.match(r"\s*(?:#|$)", line) and (
                indent < opened or indent == opened and line[indent] not in "]}"):
            bad.append(line.strip())
        parent = node = indent
        at = indent
        starts = True  # A new YAML node may start here.
        closed = False  # A quoted scalar or flow collection just ended.
        marked = False  # The current node has a tag or anchor.
        while at < len(line):
            char = line[at]
            if char in " \t":  # YAML's only separators; str.isspace() accepts more.
                at += 1
                continue
            if char == "#" and (at == 0 or line[at - 1] in " \t"):
                break
            if char == "#" and (closed or depth and line[at - 1] in "[{,"):
                bad.append(line.strip())
                break
            after = line[at + 1:at + 2]
            spaced = after in ("", " ", "\t")
            if starts:
                node = at
                prop = NODE_PROPERTY.match(line, at)
                if prop:  # Skipped, so what follows still counts as the start of a node.
                    if re.search(r'[",\[\]{}]' if depth else '"', prop.group()):
                        bad.append(line.strip())
                        break
                    marked = True
                    at = prop.end()
                    continue
                if char == "-" and spaced:
                    parent = at
                    at += 1
                    continue
                if char == "?" and spaced:
                    bad.append(line.strip())
                    break
                if not depth and BLOCK_HEADER.match(line, at):
                    if re.fullmatch(r"\s*(?:[&!]\S*\s+)*", line[:at]):
                        bad.append(line.strip())
                    body_indent = parent
                    break
                starts = False
                if char in "\"'":
                    token = QUOTED.match(line, at)
                    if not token:
                        bad.append(line.strip())
                        break
                    at = token.end()
                    # In a flow collection the colon may follow on a later line.
                    ends = r"[ \t]*(?::|#|$)" if depth else r"[ \t]*:"
                    if char == '"' and "\\" in token.group() and re.match(ends, line[at:]):
                        bad.append(line.strip())
                        break
                    closed = True
                    continue
                if char == "*" and re.match(r"\*[^\s,\[\]{}]+\s*:(?:\s|$)", line[at:]):
                    bad.append(line.strip())
                    break
                if char in "[{":
                    opened = opened if depth else indent
                    depth += 1
                    starts = True
                    marked = False
                    at += 1
                    continue
            if char == ":" and (spaced or depth and (closed or after in ",[]{}")):
                if marked:
                    bad.append(line.strip())
                    break
                parent = node
                starts = True
            elif depth and char == ":" and after in "\"'":
                bad.append(line.strip())
                break
            elif depth and char in "[{,":
                depth += char != ","
                starts = True
                marked = False
            closed = bool(depth) and char in "]}"
            depth -= closed
            at += 1
    return bad


def inline_jobs(text):
    """Return the lines that write the jobs mapping, or a job in it, as a flow mapping or
    an alias. The job checks read one property per line, so they would miss its runs-on."""
    lines = [line for line in uncommented(text).splitlines() if line.strip()]
    start = next((i for i, line in enumerate(lines) if re.match(r"""(['"]?)jobs\1\s*:""", line)), None)
    if start is None:
        return []
    bad = []
    value = without_inline_comment(lines[start].partition(":")[2]).strip()
    if value not in ("", "{}"):
        bad.append(lines[start].strip())
    job_indent = None
    opened = False  # The line before named a job, so this one is its first property.
    for line in lines[start + 1:]:
        width = len(line) - len(line.lstrip(" "))
        if not width:
            break
        job_indent = width if job_indent is None else job_indent
        if width == job_indent:
            key = JOB_PROPERTY.match(line)
            if not key or without_inline_comment(line[key.end():]).strip():
                bad.append(line.strip())
        elif opened and not JOB_PROPERTY.match(line):
            bad.append(line.strip())
        opened = width == job_indent
    return bad


def runs_on_violations(text, ci_runner=False, switchable=False, gate_job=False, gate_only=False,
                       retired_only=False):
    """Return runs-on lines whose value is not a list containing self-hosted.

    With switchable, a value of exactly SWITCHABLE_RUNS_ON passes too when the job
    breaks none of the allowlist rules (switchable_refusals). With gate_job, which
    only a ci-kind workflow passes (its final fan-in job is checked separately), the
    job named ci may also ask for the light GATE_LABEL class; every other workflow
    kind and job is refused it, since that class sits outside the pool's budgets.
    With gate_only (for hosted repositories, which skip the self-hosted rules), only
    a use of GATE_LABEL outside that job is returned; an unreadable line counts when
    it names the label. With retired_only, only runs-on values naming a
    RETIRED_RUNNER_LABELS entry are returned, whatever the repository's hosting.
    """
    lines = uncommented(text).splitlines()
    jobs_line = next((i for i, line in enumerate(lines) if re.match(r"^(?:jobs|'jobs'|\"jobs\")\s*:", line)), None)
    if jobs_line is None:
        return []
    jobs_indent = len(lines[jobs_line]) - len(lines[jobs_line].lstrip(" "))
    job_indent = None
    property_indent = None
    current_property = None
    bad = []

    def flag(item):
        if retired_only:
            if any(re.search(rf"(?<![\w-]){re.escape(label)}(?![\w-])", item) for label in RETIRED_RUNNER_LABELS):
                bad.append(item)
            return
        if not gate_only or GATE_LABEL in item:
            bad.append(item)
    jobs_value = re.match(r"^(?:jobs|'jobs'|\"jobs\")\s*:\s*(.*)$", lines[jobs_line]).group(1)
    if re.search(r"\bruns-on\s*:", jobs_value.split("#", 1)[0]):
        flag(lines[jobs_line].strip())
    job_start = None
    for i in range(jobs_line + 1, len(lines)):
        line = lines[i]
        if not line.strip():
            continue
        width = len(line) - len(line.lstrip(" "))
        if width <= jobs_indent:
            break
        if job_indent is None:
            job_indent = width
        if width == job_indent:
            property_indent = None
            current_property = None
            job_start = i
            if re.search(r"\bruns-on\s*:", line.partition(":")[2].split("#", 1)[0]):
                flag(line.strip())  # Inline job mappings are unsupported.
            continue
        if property_indent is None:
            property_indent = width
        if width != property_indent:
            continue
        if line.lstrip().startswith("-") and current_property is not None:
            continue
        key = JOB_PROPERTY.match(line)
        if not key:
            if "runs-on" in line:
                flag(line.strip())
            continue
        current_property = next(value for value in key.groups() if value is not None)
        if current_property != "runs-on":
            continue
        m = RUNS_ON.match(line)
        if not m:
            flag(line.strip())
            continue
        value = without_inline_comment(m.group(3)).strip()
        gate = JOB_PROPERTY.match(lines[job_start]) if job_start is not None else None
        gate = gate_job and bool(gate) and next(v for v in gate.groups() if v is not None) == "ci"
        if retired_only or gate_only:
            # Any runs-on form (scalar, expression, flow list, block list, group mapping)
            # names a label as a whole word somewhere in its value lines.
            names = RETIRED_RUNNER_LABELS if retired_only else () if gate else {GATE_LABEL}
            key_width = len(m.group(1))
            body = [value]
            for nxt in lines[i + 1:]:
                width = len(nxt) - len(nxt.lstrip(" "))
                if nxt.strip() and (width < key_width or (width == key_width and not nxt.lstrip().startswith("-"))):
                    break
                body.append(without_inline_comment(nxt))
            if any(re.search(rf"(?<![\w-]){re.escape(label)}(?![\w-])", "\n".join(body))
                   for label in names):
                bad.append(value or "<block>")
            continue
        if switchable and (value == SWITCHABLE_RUNS_ON or (gate and value == SWITCHABLE_GATE_RUNS_ON)):
            if switchable_refusals(lines, jobs_line, job_start):
                bad.append(value)
            continue
        items = flow_items(value) if value else block_items(lines, i + 1, len(m.group(1)))
        invalid = not items or "self-hosted" not in items or (GATE_LABEL in items and not gate)
        if ci_runner and items:
            pool_labels = POOL_LABELS.intersection(items)
            invalid = invalid or "ephemeral" not in items or len(pool_labels) != 1
        if invalid:
            bad.append(value or "<block>")
    return bad


def ci_jobs_violations(text):
    """Parse bounded CI job topology and require a final fan-in job named ci."""
    lines = uncommented(text).splitlines()
    jobs_line = next(
        (i for i, line in enumerate(lines)
         if re.match(r"^(?:jobs|'jobs'|\"jobs\")\s*:", line)),
        None,
    )
    if jobs_line is None:
        return ["jobs mapping is missing or unsupported"]
    root = WORKFLOW_KEY.match(lines[jobs_line])
    if not root or without_inline_comment(root.group(4)).strip() not in {"", "{}"}:
        return ["jobs mapping shape is unsupported"]
    if without_inline_comment(root.group(4)).strip() == "{}":
        return ["jobs mapping shape is unsupported"]
    jobs_indent = len(lines[jobs_line]) - len(lines[jobs_line].lstrip(" "))
    job_indent = None
    jobs = {}
    current = None
    property_indent = None
    index = jobs_line + 1
    bad = False
    while index < len(lines):
        line = lines[index]
        index += 1
        if not line.strip():
            continue
        leading = re.match(r"^[ \t]*", line).group(0)
        if "\t" in leading:
            bad = True
            continue
        width = len(leading)
        if width <= jobs_indent:
            break
        if job_indent is None:
            job_indent = width
        if width == job_indent:
            key = WORKFLOW_KEY.match(line)
            if not key or without_inline_comment(key.group(4)).strip():
                bad = True
                current = None
                continue
            current = next(value for value in key.groups()[:3] if value is not None)
            if current in jobs:
                bad = True
            jobs[current] = {"needs": []}
            property_indent = None
            continue
        if current is None:
            bad = True
            continue
        if property_indent is None:
            property_indent = width
        if width == property_indent and line.lstrip().startswith("-"):
            continue
        if width != property_indent:
            continue
        key = WORKFLOW_KEY.match(line)
        if not key:
            bad = True
            continue
        name = next(value for value in key.groups()[:3] if value is not None)
        value = key.group(4)
        if name == "needs":
            value = without_inline_comment(value).strip()
            if value:
                needs = flow_items(value)
                if needs is None:
                    scalar = value.strip("'\"")
                    needs = [scalar] if re.fullmatch(r"[A-Za-z_][A-Za-z0-9_-]*", scalar) else None
            else:
                needs = []
                while index < len(lines):
                    candidate = lines[index]
                    if not candidate.strip():
                        index += 1
                        continue
                    candidate_leading = re.match(r"^[ \t]*", candidate).group(0)
                    candidate_width = len(candidate_leading)
                    if "\t" in candidate_leading or candidate_width < property_indent:
                        break
                    if candidate_width == property_indent and not candidate.lstrip().startswith("-"):
                        break
                    if candidate.lstrip().startswith("-") and candidate_width >= property_indent:
                        item = re.match(r"^\s*-\s*(['\"]?)([A-Za-z_][A-Za-z0-9_-]*)\1\s*(?:#.*)?$", candidate)
                        if not item:
                            needs = None
                            break
                        needs.append(item.group(2))
                        index += 1
                        continue
                    break
            if needs is None:
                bad = True
            else:
                jobs[current]["needs"] = needs
        elif name == "name":
            jobs[current]["name"] = without_inline_comment(value).strip().strip("'\"")
        elif name == "if":
            jobs[current]["if"] = without_inline_comment(value).strip().strip("'\"")
    if bad or not jobs:
        return ["jobs mapping shape is unsupported"]
    if "ci" not in jobs:
        return ["CI needs a final job id ci"]
    final = jobs["ci"]
    if final.get("name", "ci").casefold() != "ci":
        return ["CI final job name must be ci"]
    required = set(jobs) - {"ci"}
    if set(final["needs"]) != required:
        return ["CI final job must need every other job"]
    if required and not re.fullmatch(
        r"(?:always\(\)|\$\{\{\s*always\(\)\s*\}\})", final.get("if", "")
    ):
        return ["CI final job must use if: always()"]
    return []


def job_level_uses_violations(text, proven=()):
    """Find reusable-workflow jobs; step-level action uses are not job keys.

    A job may call a file named in `proven`: this check reads that file's runners itself.
    """
    lines = uncommented(text).splitlines()
    jobs_line = next((i for i, line in enumerate(lines) if re.match(r"^(?:jobs|'jobs'|\"jobs\")\s*:", line)), None)
    if jobs_line is None:
        return ["jobs mapping is missing or unsupported"]
    jobs_value = re.match(r"^(?:jobs|'jobs'|\"jobs\")\s*:\s*(.*)$", lines[jobs_line]).group(1).split("#", 1)[0].strip()
    if jobs_value and jobs_value != "{}":
        return [lines[jobs_line].strip()]  # Unsupported inline jobs mapping.
    jobs_indent = len(lines[jobs_line]) - len(lines[jobs_line].lstrip(" "))
    job_indent = None
    property_indent = None
    current_property = None
    bad = []
    for line in lines[jobs_line + 1 :]:
        if not line.strip():
            continue
        width = len(line) - len(line.lstrip(" "))
        if width <= jobs_indent:
            break
        if job_indent is None:
            job_indent = width
        if width == job_indent:
            property_indent = None
            current_property = None
            if line.partition(":")[2].split("#", 1)[0].strip():
                bad.append(line.strip())
            continue
        if property_indent is None:
            property_indent = width
        if width == property_indent:
            if line.lstrip().startswith("-") and current_property is not None:
                continue
            key = JOB_PROPERTY.match(line)
            if not key:
                bad.append(line.strip())
                continue
            current_property = next(value for value in key.groups() if value is not None)
            if "\\" in current_property:
                bad.append(line.strip())
            if current_property == "uses":
                called = LOCAL_CALL.fullmatch(line)
                if not called or called.group(1) not in proven:
                    bad.append(line.strip())
    return bad


def ci_job_concurrency_violations(text):
    """Disallow job-scoped concurrency; the CI group belongs at workflow scope."""
    lines = uncommented(text).splitlines()
    jobs_line = next(
        (i for i, line in enumerate(lines) if re.match(r"^(?:jobs|'jobs'|\"jobs\")\s*:", line)),
        None,
    )
    if jobs_line is None:
        return []
    jobs_indent = len(lines[jobs_line]) - len(lines[jobs_line].lstrip(" "))
    job_indent = None
    property_indent = None
    bad = []
    jobs_value = lines[jobs_line].partition(":")[2].split("#", 1)[0]
    if re.search(r"\bconcurrency\s*:", jobs_value):
        bad.append(lines[jobs_line].strip())
    for line in lines[jobs_line + 1 :]:
        if not line.strip():
            continue
        width = len(line) - len(line.lstrip(" "))
        if width <= jobs_indent:
            break
        if job_indent is None:
            job_indent = width
        if width == job_indent:
            property_indent = None
            if re.search(r"\bconcurrency\s*:", line.partition(":")[2].split("#", 1)[0]):
                bad.append(line.strip())
            continue
        if property_indent is None:
            property_indent = width
        if width != property_indent:
            continue
        if line.lstrip().startswith("-"):
            continue
        key = JOB_PROPERTY.match(line)
        property_name = next(value for value in key.groups() if value is not None) if key else None
        if property_name == "concurrency" or (property_name and "\\" in property_name) or (
            not key and "concurrency" in line
        ):
            bad.append(line.strip())
    return bad



def deploy_concurrency_violations(text):
    """Return (errors, group): a deploy queues behind a running one, never cancels it."""
    lines = uncommented(text).splitlines()
    start = next(
        (
            i
            for i, line in enumerate(lines)
            if re.match(r"^(?:concurrency|'concurrency'|\"concurrency\")\s*:", line)
        ),
        None,
    )
    if start is None:
        return ["deploy needs top-level concurrency"], None
    root = re.match(r"^(?:concurrency|'concurrency'|\"concurrency\")\s*:\s*(.*)$", lines[start])
    if root.group(1).split("#", 1)[0].strip():
        return ["deploy concurrency shape is unsupported"], None
    child_indent = None
    fields = {}
    for line in lines[start + 1 :]:
        if not line.strip():
            continue
        leading = re.match(r"^[ \t]*", line).group(0)
        if "\t" in leading:
            return ["deploy concurrency shape is unsupported"], None
        width = len(leading)
        if width == 0:
            break
        if child_indent is None:
            child_indent = width
        if width < child_indent:
            break
        if width > child_indent:
            continue
        field = WORKFLOW_KEY.match(line)
        if not field:
            return ["deploy concurrency shape is unsupported"], None
        name = next(value for value in field.groups()[:3] if value is not None)
        if name in fields:
            return ["deploy concurrency shape is unsupported"], None
        fields[name] = without_inline_comment(field.group(4)).strip().strip("'\"").strip()
    errors = []
    group = fields.get("group")
    if not DEPLOY_GROUP.fullmatch(fields.get("group", "")) or fields["group"].lower() in {"null", "true", "false"}:
        errors.append("deploy concurrency group must be a fixed name, so every run shares one queue")
    if fields.get("cancel-in-progress") != "false":
        errors.append("deploy concurrency must set cancel-in-progress: false")
    return errors, (group if not errors else None)

def ci_concurrency_violations(text):
    """Require a nonempty group and cancellation restricted to pull requests."""
    lines = uncommented(text).splitlines()
    start = next(
        (
            i
            for i, line in enumerate(lines)
            if re.match(r"^(?:concurrency|'concurrency'|\"concurrency\")\s*:", line)
        ),
        None,
    )
    if start is None:
        return ["ci needs top-level concurrency"]
    root = re.match(
        r"^(?:concurrency|'concurrency'|\"concurrency\")\s*:\s*(.*)$",
        lines[start],
    )
    if root.group(1).split("#", 1)[0].strip():
        return ["ci concurrency shape is unsupported"]

    child_indent = None
    fields = {}
    errors = []
    for line in lines[start + 1 :]:
        if not line.strip():
            continue
        leading = re.match(r"^[ \t]*", line).group(0)
        if "\t" in leading:
            errors.append("ci concurrency shape is unsupported")
            break
        width = len(leading)
        if width == 0:
            break
        if child_indent is None:
            child_indent = width
        if width < child_indent:
            break
        if width > child_indent:
            continue
        field = WORKFLOW_KEY.match(line)
        if not field:
            errors.append("ci concurrency shape is unsupported")
            break
        name = next(value for value in field.groups()[:3] if value is not None)
        value = without_inline_comment(field.group(4)).strip()
        if name in fields:
            errors.append("ci concurrency shape is unsupported")
            break
        fields[name] = value

    group = fields.get("group")
    if group is None:
        errors.append("ci concurrency needs a nonempty group")
    else:
        group = group.strip()
        if len(group) >= 2 and group[0] == group[-1] and group[0] in "'\"":
            group = group[1:-1].strip()
        if not group or group.lower() in {"null", "~"} or group in {"|", ">", "|-", ">-", "|+", ">+"}:
            errors.append("ci concurrency needs a nonempty group")
        elif not re.search(r"\$\{\{\s*github\.ref\s*\}\}", group):
            errors.append("ci concurrency group must include github.ref")

    cancel = fields.get("cancel-in-progress")
    if cancel is not None and len(cancel) >= 2 and cancel[0] == cancel[-1] and cancel[0] in "'\"":
        cancel = cancel[1:-1].strip()
    expected = re.compile(r"\$\{\{\s*github\.event_name\s*==\s*(['\"])pull_request\1\s*\}\}")
    if cancel is None or not expected.fullmatch(cancel):
        errors.append("ci concurrency must cancel pull requests only")
    return errors


def dependabot_update_entries(text):
    """Return supported update-list entries with their direct properties."""
    lines = uncommented(text).splitlines()
    updates = next(
        (
            i
            for i, line in enumerate(lines)
            if len(line) == len(line.lstrip(" "))
            and (match := WORKFLOW_KEY.match(line))
            and next(value for value in match.groups()[:3] if value is not None) == "updates"
        ),
        None,
    )
    if updates is None:
        return []
    updates_indent = len(lines[updates]) - len(lines[updates].lstrip(" "))
    update_end = len(lines)
    first_item = None
    for i in range(updates + 1, len(lines)):
        line = lines[i]
        if not line.strip():
            continue
        width = len(line) - len(line.lstrip(" "))
        if width < updates_indent or (width == updates_indent and not line.lstrip().startswith("-")):
            update_end = i
            break
        if first_item is None and re.match(r"^\s*-", line):
            first_item = i
    if first_item is None:
        return []
    bullet_indent = len(lines[first_item]) - len(lines[first_item].lstrip(" "))
    starts = [
        i
        for i in range(first_item, update_end)
        if len(lines[i]) - len(lines[i].lstrip(" ")) == bullet_indent
        and re.match(r"^\s*-", lines[i])
    ]
    entries = []
    property_indent = bullet_indent + 2
    for index, start in enumerate(starts):
        end = starts[index + 1] if index + 1 < len(starts) else update_end
        properties = []
        valid = True
        first = re.match(r"^\s*-\s*(.*)$", lines[start]).group(1)
        if first:
            match = WORKFLOW_KEY.match(first)
            if not match:
                valid = False
            else:
                properties.append(
                    (next(value for value in match.groups()[:3] if value is not None), match.group(4))
                )
        for line in lines[start + 1 : end]:
            if not line.strip():
                continue
            width = len(line) - len(line.lstrip(" "))
            if width < property_indent:
                valid = False
                continue
            if width != property_indent:
                continue
            match = WORKFLOW_KEY.match(line)
            if not match:
                valid = False
                continue
            key = next(value for value in match.groups()[:3] if value is not None)
            if "\\" in key:
                valid = False
            properties.append((key, match.group(4)))
        entries.append(("\n".join(lines[start:end]), properties, valid))
    return entries


def check(root):
    root = Path(root)
    gh = root / ".github"
    errors = []
    try:
        contract = json.loads((gh / "delivery-contract.json").read_text())
    except (OSError, ValueError) as exc:
        return [f".github/delivery-contract.json unreadable: {exc}"]
    hosted = contract.get("hosted", False)
    if type(hosted) is not bool:
        errors.append(".github/delivery-contract.json: hosted must be a boolean")
        hosted = False
    generated = None
    if "evidence" in contract or (gh / "scripts/evidence.py").exists():
        import runpy
        validator = Path(__file__).with_name("evidence.py")
        if not validator.exists():
            return [*errors, ".github/scripts/evidence.py: missing, but the contract sets evidence"]
        module = runpy.run_path(str(validator))
        errors.extend(module["validate_contract"](root, contract))
        if not errors:
            generated = module["gate"](contract["evidence"])
    allowed = contract.get("workflows", {})
    for name, kind in allowed.items():
        if kind not in KINDS:
            errors.append(f"{name}: unknown kind {kind!r}")
    workflows = gh / "workflows"
    found = workflows.glob("*.y*ml") if workflows.is_dir() else ()
    present = sorted(p.name for p in found)
    unlisted = [n for n in present if n not in allowed]
    errors.extend(f"{n}: not in delivery-contract.json" for n in unlisted)
    missing = [n for n in allowed if n not in present]
    errors.extend(f"{n}: listed but missing" for n in missing)
    # A dispatch workflow may split its jobs into a file only it can start.
    callable_files = {
        name for name in present
        if allowed.get(name) == "dispatch"
        and triggers((gh / "workflows" / name).read_text()) == {"workflow_call"}
    }
    nightly = 0
    deploy_groups = {}
    for name in present:
        kind = allowed.get(name)
        if kind is None:
            continue
        text = (gh / "workflows" / name).read_text()
        # The validated aggregate reporter is a run-only step with no condition.
        # Check the original guard and aggregate pair without relaxing their rules.
        if kind == "ci" and generated and text.count(generated) == 1:
            before, after = text.split(generated)
            original_ci = ["  ci:"] + uncommented(module["job_blocks"](text)["ci"]).splitlines()
            if first_step_is_guard(original_ci) and after.startswith("      - "):
                text = before + after
        on = triggers(text)
        if on is None:
            errors.append(f"{name}: cannot parse triggers")
            on = set()
        if "pull_request_target" in on or "pull_request_target" in text:
            errors.append(f"{name}: pull_request_target is forbidden")
        if RUNNER_VARIABLE.search(text):
            errors.append(f"{name}: CI_LINUX_RUNNER is retired; no repository variable may choose a runner")
        hidden = unreadable_keys(text)
        if hidden:
            errors.append(f"{name}: write keys plainly and close quotes on the same line ({', '.join(hidden)})")
        inline = inline_jobs(text)
        if inline:
            errors.append(f"{name}: write each job and its properties on their own lines ({', '.join(inline)})")
        retired = runs_on_violations(text, retired_only=True)
        if retired:
            errors.append(f"{name}: runs-on names a retired runner host ({', '.join(retired)}); "
                          "target a pool class or a runner registered today")
        if kind == "ci" and not hosted and runs_on_violations(text, ci_runner=True, switchable=True, gate_job=True):
            errors.append(f"{name}: runs-on must be a list containing self-hosted, ephemeral, and one supported pool label")
            if runs_on_violations(text, switchable=True, gate_job=True):
                errors.append(f"{name}: runs-on must be a list containing self-hosted")
        elif not hosted and runs_on_violations(text, switchable=kind == "ci", gate_job=kind == "ci"):
            errors.append(f"{name}: runs-on must be a list containing self-hosted")
        if hosted and runs_on_violations(text, gate_job=kind == "ci", gate_only=True):
            errors.append(f"{name}: only the job named ci of a ci workflow may use {GATE_LABEL}")
        if not hosted and job_level_uses_violations(text, callable_files if kind == "dispatch" else ()):
            errors.append(f"{name}: job-level uses cannot prove a self-hosted runner")
        if kind == "ci":
            errors.extend(f"{name}: {message}" for message in ci_jobs_violations(text))
            if on != {"pull_request", "push"}:
                errors.append(f"{name}: ci triggers must be exactly pull_request and push")
            if ci_push_branches(text) != ["main"]:
                errors.append(f"{name}: ci push must specify branches: [main] only")
            errors.extend(
                f"{name}: {message}" for message in ci_concurrency_violations(text)
            )
            if ci_job_concurrency_violations(text):
                errors.append(f"{name}: ci concurrency must be top-level")
            if "schedule" in on:
                errors.append(f"{name}: ci must not be scheduled")
        elif kind == "deploy":
            if not on <= DEPLOY_EVENTS or not on & {"push", "schedule"}:
                errors.append(f"{name}: deploy runs only on push to main and/or a schedule, plus workflow_dispatch")
            if "push" in on and ci_push_branches(text) != ["main"]:
                errors.append(f"{name}: deploy push must specify branches: [main] only")
            if runs_on_violations(text, ci_runner=True):
                errors.append(f"{name}: deploy runs-on must be a list containing self-hosted, ephemeral, and one supported pool label")
            if hosted and job_level_uses_violations(text):
                errors.append(f"{name}: job-level uses cannot prove a self-hosted runner")
            problems, group = deploy_concurrency_violations(text)
            errors.extend(f"{name}: {message}" for message in problems)
            if group:
                deploy_groups.setdefault(group, []).append(name)
        elif kind == "dispatch":
            extra = on - DISPATCH_EVENTS
            if extra:
                errors.append(f"{name}: dispatch workflow also runs on {sorted(extra)}")
        elif kind == "nightly":
            nightly += 1
            if "schedule" not in on:
                errors.append(f"{name}: nightly needs a schedule")
            if not {"schedule", "workflow_dispatch"} >= on:
                errors.append(f"{name}: nightly runs beyond schedule/workflow_dispatch")
    if nightly > 1:
        errors.append("more than one nightly workflow")
    if len(deploy_groups) > 1:
        names = ", ".join(f"{g} ({', '.join(n)})" for g, n in sorted(deploy_groups.items()))
        errors.append(f"deploy workflows must share one concurrency group, found {names}")
    deps = [d for d in (gh / "dependabot.yml", gh / "dependabot.yaml") if d.exists()]
    if contract.get("dependabot", True) and not deps:
        errors.append("dependabot.yml: missing")
    for dep in deps if contract.get("dependabot", True) else ():
        text = uncommented(dep.read_text())
        entries = dependabot_update_entries(text)
        if not entries or any(
            not valid or sum(key == "package-ecosystem" for key, _ in properties) != 1
            for _, properties, valid in entries
        ):
            errors.append(f"{dep.name}: every update entry needs a package-ecosystem key")
        interval_bad = False
        for block, _, _ in entries:
            block_lines = block.splitlines()
            bullet_indent = len(block_lines[0]) - len(block_lines[0].lstrip(" "))
            property_indent = bullet_indent + 2
            first = re.match(r"^\s*-\s*(.*)$", block_lines[0]).group(1)
            mappings = []
            first_mapping = WORKFLOW_KEY.match(first)
            if first_mapping:
                key = next(value for value in first_mapping.groups()[:3] if value is not None)
                mappings.append((property_indent, key, first_mapping.group(4)))
            for line in block_lines[1:]:
                match = re.match(r"^(\s*)(.*?)\s*:\s*(.*)$", line)
                if not match:
                    continue
                indent = len(match.group(1))
                key_match = WORKFLOW_KEY.match(match.group(2) + ": " + match.group(3))
                if key_match:
                    key = next(value for value in key_match.groups()[:3] if value is not None)
                    mappings.append((indent, key, key_match.group(4)))
            stack = []
            schedule_count = 0
            schedules_valid = []
            intervals = []
            for indent, key, value in mappings:
                while stack and stack[-1][0] >= indent:
                    stack.pop()
                parent = stack[-1][1] if stack else None
                if indent == property_indent and key == "schedule":
                    schedule_count += 1
                    schedules_valid.append(not without_inline_comment(value).strip())
                if key == "interval" and parent == "schedule":
                    intervals.append(without_inline_comment(value).strip().strip("'\""))
                if not without_inline_comment(value).strip():
                    stack.append((indent, key))
            if schedule_count != 1 or schedules_valid != [True] or len(intervals) != 1 or intervals[0] != "monthly":
                interval_bad = True
        if interval_bad:
            errors.append(f"{dep.name}: every interval must be monthly")
        if any(
            sum(key == "groups" for key, _ in properties) != 1
            for _, properties, _ in entries
        ):
            errors.append(f"{dep.name}: every ecosystem needs a groups: entry")
        limits_ok = True
        for _, properties, _ in entries:
            limits = [without_inline_comment(value).strip() for key, value in properties if key == "open-pull-requests-limit"]
            if len(limits) != 1 or not re.fullmatch(r"\d+", limits[0]) or int(limits[0]) > 2:
                limits_ok = False
        if not limits_ok:
            limit_msg = "every ecosystem needs open-pull-requests-limit <= 2"
            errors.append(f"{dep.name}: {limit_msg}")
    return errors


def main():
    root = sys.argv[1] if len(sys.argv) > 1 else "."
    errors = check(root)
    for e in errors:
        print(f"delivery-contract: {e}", file=sys.stderr)
    summary = f"{len(errors)} violation(s)" if errors else "ok"
    print(f"delivery-contract: {summary}")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
