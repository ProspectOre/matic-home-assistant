#!/usr/bin/env python3
import importlib.util
import json
import io
import os
import subprocess
import tempfile
from contextlib import redirect_stdout
import unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
# A CI runner's own event must not leak into these fixtures.
os.environ.pop("GITHUB_EVENT_PATH", None)
_spec = importlib.util.spec_from_file_location("agent_text_check", HERE / "agent-text-check.py")
atc = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(atc)


def git(root, *args):
    subprocess.run(["git", "-C", str(root), *args], check=True, capture_output=True)


class Repo:
    def __init__(self, files, message="Add files"):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        git(self.root, "init", "-q")
        git(self.root, "config", "user.email", "ci@example.invalid")
        git(self.root, "config", "user.name", "ci")
        for name, text in files.items():
            path = self.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text)
        git(self.root, "add", "-A")
        git(self.root, "commit", "-q", "--allow-empty", "-m", message)

    def commit(self, files, message, author="ci <ci@example.invalid>"):
        for name, text in files.items():
            (self.root / name).parent.mkdir(parents=True, exist_ok=True)
            (self.root / name).write_text(text)
        git(self.root, "add", "-A")
        git(self.root, "commit", "-q", "--allow-empty", "--author", author, "-m", message)
        return subprocess.run(["git", "-C", str(self.root), "rev-parse", "HEAD"], capture_output=True,
                              text=True, check=True).stdout.strip()

    def check(self, event=None):
        path = None
        if event is not None:
            path = self.root.parent / (self.root.name + "-event.json")
            path.write_text(json.dumps(event))
        self.warnings = []
        return atc.check(self.root, str(path) if path else None, self.warnings)

    def warned(self, event=None):
        """The warnings of a check that must not fail."""
        errors = self.check(event)
        if errors:
            raise AssertionError(f"expected warnings only, got {errors}")
        return self.warnings


BASE = {"AGENTS.md": "# Repo\n\nRun `scripts/test.sh`.\n", "CLAUDE.md": "@AGENTS.md\n", "scripts/test.sh": "true\n"}


class AgentTextCheckTests(unittest.TestCase):
    def errors(self, files, **kw):
        repo = Repo({**BASE, **files}, **{k: v for k, v in kw.items() if k == "message"})
        self.addCleanup(repo.temp.cleanup)
        return repo.check(kw.get("event"))

    def warned(self, files=None, message="Add files", event=None):
        repo = Repo({**BASE, **(files or {})}, message=message)
        self.addCleanup(repo.temp.cleanup)
        return repo.warned(event)

    def assertFinding(self, errors, kind, fragment=""):
        self.assertTrue(any(e.startswith(kind + ":") and fragment in e for e in errors), errors)

    def test_clean_repository_passes(self):
        self.assertEqual(self.errors({}), [])

    def test_claude_md_must_only_import_agents(self):
        self.assertFinding(self.errors({"CLAUDE.md": "Read AGENTS.md\n"}), "claude-import", "must contain only")

    def test_agents_md_in_a_dot_directory_needs_the_claude_md_beside_it(self):
        self.assertEqual(self.errors({".github/AGENTS.md": "# CI\n", ".github/CLAUDE.md": "@AGENTS.md\n"}), [])
        self.assertFinding(self.errors({".claude/AGENTS.md": "# x\n"}), "claude-import", ".claude/CLAUDE.md missing")

    def test_dot_directory_reference_resolves_by_name(self):
        self.assertEqual(self.errors({"AGENTS.md": "See `./.github/ci.yml`.\n", "x/.github/ci.yml": "on: push\n"}), [])

    def test_agents_md_without_claude_md_fails_in_subdirectories_too(self):
        self.assertFinding(self.errors({"app/AGENTS.md": "# App\n"}), "claude-import", "app/CLAUDE.md missing")

    def test_dangling_link_and_backticked_path_fail(self):
        errors = self.errors({"AGENTS.md": "See [the plan](docs/plan.md) and `scripts/gone.sh`.\n"})
        self.assertFinding(errors, "reference", "docs/plan.md")
        self.assertFinding(errors, "reference", "scripts/gone.sh")

    def test_a_link_resolves_beside_its_document_not_at_the_root(self):
        nested = {"app/CLAUDE.md": "@AGENTS.md\n", "guide.md": "# root\n"}
        errors = self.errors({**nested, "app/AGENTS.md": "See [the guide](guide.md).\n"})
        self.assertFinding(errors, "reference", "guide.md")
        self.assertEqual(self.errors({**nested, "app/AGENTS.md": "See [the guide](guide.md).\n",
                                      "app/guide.md": "# app\n"}), [])
        self.assertEqual(self.errors({**nested, "app/AGENTS.md": "See [the guide](../guide.md) and `guide.md`.\n"}), [])

    def test_reference_style_link_definitions_are_checked_beside_their_document(self):
        nested = {"app/CLAUDE.md": "@AGENTS.md\n", "guide.md": "# root\n"}
        text = "See [the rules][rules].\n\n[rules]: guide.md \"Rules\"\n"
        self.assertFinding(self.errors({**nested, "app/AGENTS.md": text}), "reference", "guide.md")
        self.assertFinding(self.errors({"AGENTS.md": "[a][b]\n\n  [b]: <docs/gone.md>\n"}), "reference", "docs/gone.md")
        self.assertFinding(self.errors({"AGENTS.md": "[a][b]\n\n[b]:\n  docs/next-line.md \"T\"\n"}), "reference",
                           "docs/next-line.md")
        self.assertEqual(self.errors({**nested, "app/AGENTS.md": text, "app/guide.md": "# app\n"}), [])
        self.assertEqual(self.errors({"AGENTS.md": "[a][w] and a note[^1].\n\n[w]: https://example.com\n"
                                                   "[^1]: see docs/none.md later\n"}), [])

    def test_dangling_sql_and_web_asset_paths_fail(self):
        errors = self.errors({"AGENTS.md": "Apply `worker/migrations/0007_gone.sql` and `dev/public/gone.html`.\n"})
        self.assertFinding(errors, "reference", "worker/migrations/0007_gone.sql")
        self.assertFinding(errors, "reference", "dev/public/gone.html")
        self.assertEqual(self.errors({"AGENTS.md": "Schema in `worker/schema.sql`.\n", "worker/schema.sql": "\n"}), [])

    def test_references_that_resolve_or_are_not_paths_pass(self):
        text = ("Links: [x](scripts/test.sh#L1), [web](https://example.com), `/Users/me/Dev/x.md`, `~/a.md`,\n"
                "`$HOME/b.md`, `*.md`, `<name>.md`, `.mjs`, `npm run build`, `--flag`, `@AGENTS.md`, `test.sh`,\n"
                "`contract/test.sh`, `test/`.\n")
        self.assertEqual(self.errors({"AGENTS.md": text, "scripts/contract/test.sh": "true\n",
                                      "app/test/x.py": "\n"}), [])

    def test_fenced_code_is_not_scanned(self):
        self.assertEqual(self.errors({"AGENTS.md": "```sh\ncat `docs/none.md`\n```\n"}), [])

    def test_git_ignored_paths_are_build_outputs_not_dangling(self):
        self.assertEqual(self.errors({"AGENTS.md": "Build into `dev/dist/` then `out/app.js`.\n",
                                      ".gitignore": "dev/dist/\nout/\n"}), [])

    def test_reference_skip_covers_paths_outside_the_repository(self):
        cfg = json.dumps({"reference_skip": ["projects/*.md"]})
        self.assertEqual(self.errors({"AGENTS.md": "Wiki card `projects/home.md`.\n",
                                      ".github/agent-text.json": cfg}), [])

    def test_skill_files_are_agent_docs(self):
        self.assertFinding(self.errors({".claude/skills/x/SKILL.md": "Run `tools/none.py`.\n"}), "reference",
                           ".claude/skills/x/SKILL.md")

    def test_line_limit_and_override(self):
        long = "line\n" * 151
        self.assertFinding(self.errors({".claude/skills/x/SKILL.md": long}), "size", "151 lines (limit 150)")
        cfg = json.dumps({"line_limits": {".claude/skills/x/SKILL.md": 200}})
        self.assertEqual(self.errors({".claude/skills/x/SKILL.md": long, ".github/agent-text.json": cfg}), [])

    def test_unregistered_hook_fails_and_registered_passes(self):
        hook = {".claude/hooks/lint.sh": "true\n"}
        self.assertFinding(self.errors(hook), "hook", "lint.sh")
        settings = json.dumps({"hooks": {"PostToolUse": [{"hooks": [{"command": ".claude/hooks/lint.sh"}]}]}})
        self.assertEqual(self.errors({**hook, ".claude/settings.json": settings}), [])

    def test_hook_named_outside_a_hook_command_is_unregistered(self):
        hook = {".claude/hooks/lint.sh": "true\n"}
        for settings in ({"note": "lint.sh is retired"},
                         {"hooks": {"PostToolUse": [{"matcher": "lint.sh", "hooks": []}]}},
                         {"hooks": {"PostToolUse": [{"hooks": [{"command": ".claude/hooks/lint.sh.old"}]}]}},
                         {"hooks": {"PostToolUse": [{"hooks": [{"command": ".claude/hooks/prelint.sh"}]}]}}):
            self.assertFinding(self.errors({**hook, ".claude/settings.json": json.dumps(settings)}), "hook", "lint.sh")
        self.assertFinding(self.errors({**hook, ".claude/settings.json": "{"}), "hook", "not valid JSON")
        quoted = {"hooks": {"Stop": [{"hooks": [{"type": "command", "command": "bash \"$CLAUDE_PROJECT_DIR/.claude/hooks/lint.sh\" --fast"}]}]}}
        self.assertEqual(self.errors({**hook, ".claude/settings.json": json.dumps(quoted)}), [])

    def test_exec_form_hook_registers_its_script_argument(self):
        hook = {".claude/hooks/lint.sh": "true\n"}
        for args in (["${CLAUDE_PROJECT_DIR}/.claude/hooks/lint.sh"], ["-e", ".claude/hooks/lint.sh", "--fast"]):
            settings = {"hooks": {"Stop": [{"hooks": [{"type": "command", "command": "bash", "args": args}]}]}}
            self.assertEqual(self.errors({**hook, ".claude/settings.json": json.dumps(settings)}), [])
        # An argument that is only data, or args that are not strings, do not run the script.
        for entry in ({"command": "echo", "args": [".claude/hooks/lint.sh"]},
                      {"command": "bash", "args": [{"path": ".claude/hooks/lint.sh"}]}):
            settings = {"hooks": {"Stop": [{"hooks": [entry]}]}}
            self.assertFinding(self.errors({**hook, ".claude/settings.json": json.dumps(settings)}), "hook", "lint.sh")

    def test_hook_only_mentioned_by_a_command_or_another_hook_is_unregistered(self):
        hooks = {".claude/hooks/lint.sh": "# see foo.sh\necho foo.sh\nprintf '%s' \"bash foo.sh\"\n",
                 ".claude/hooks/foo.sh": "true\n"}
        mention = json.dumps({"hooks": {"Stop": [{"hooks": [
            {"command": ".claude/hooks/lint.sh"}, {"command": "echo foo.sh"}, {"command": "cat .claude/hooks/foo.sh"}]}]}})
        self.assertFinding(self.errors({**hooks, ".claude/settings.json": mention}), "hook", ".claude/hooks/foo.sh")
        for command in ('"$CLAUDE_PROJECT_DIR"/.claude/hooks/foo.sh', "cd x && FAST=1 sh .claude/hooks/foo.sh -v",
                        "python3 -u .claude/hooks/foo.sh"):
            runs = json.dumps({"hooks": {"Stop": [{"hooks": [
                {"command": ".claude/hooks/lint.sh"}, {"command": command}]}]}})
            self.assertEqual(self.errors({**hooks, ".claude/settings.json": runs}), [], command)

    def test_hooks_that_only_source_each_other_are_unregistered(self):
        hooks = {".claude/hooks/a.sh": ". .claude/hooks/b.sh\n", ".claude/hooks/b.sh": ". .claude/hooks/a.sh\n"}
        errors = self.errors(hooks)
        self.assertFinding(errors, "hook", ".claude/hooks/a.sh")
        self.assertFinding(errors, "hook", ".claude/hooks/b.sh")
        chain = {".claude/hooks/a.sh": ". .claude/hooks/b.sh\n", ".claude/hooks/b.sh": "bash .claude/hooks/c.sh\n",
                 ".claude/hooks/c.sh": "true\n"}
        settings = json.dumps({"hooks": {"Stop": [{"hooks": [{"command": ".claude/hooks/a.sh"}]}]}})
        self.assertEqual(self.errors({**chain, ".claude/settings.json": settings}), [])

    def test_hook_docs_and_sourced_helpers_are_not_hooks(self):
        settings = json.dumps({"hooks": {"PostToolUse": [{"hooks": [{"command": ".claude/hooks/lint.sh"}]}]}})
        self.assertEqual(self.errors({".claude/hooks/lint.sh": ". \"$(dirname \"$0\")/common.sh\"\n",
                                      ".claude/hooks/common.sh": "say() { :; }\n",
                                      ".claude/hooks/README.md": "# Hooks\n",
                                      ".claude/hooks/lib/util.py": "\n",
                                      ".claude/settings.json": settings}), [])

    def test_attribution_in_head_commit_warns(self):
        for message in ("Fix\n\nCo-Authored-By: Claude Opus <noreply@anthropic.com>",
                        "Fix\n\nCo-Authored-By: Claude <noreply@anthropic.com>",
                        "Fix\n\nCo-authored-by: Claude Code <claude@example.com>",
                        "Fix\n\nco-authored-by: Copilot <x@github.com>",
                        "Fix\n\nGenerated with [Claude Code](https://claude.com/claude-code)",
                        "Fix\n\nCo-authored-by: Cursor Agent <cursoragent@cursor.com>",
                        "Fix\n\nCo-authored-by: Bot <1+Copilot@users.noreply.github.com>",
                        "Fix\n\nCo-authored-by: claude[bot] <209825114+claude[bot]@users.noreply.github.com>",
                        "Fix\n\nCo-authored-by: chatgpt-codex-connector[bot] "
                        "<199175422+chatgpt-codex-connector[bot]@users.noreply.github.com>",
                        "Fix\n\nCo-authored-by: Bot <198982749+copilot-swe-agent[bot]@users.noreply.github.com>",
                        "Fix\n\nCo-authored-by: Bot <123+github-copilot[bot]@users.noreply.github.com>",
                        "Fix\n\nCo-authored-by: Bot <123+openai-codex[bot]@users.noreply.github.com>",
                        "Fix\n\n\U0001f916 Generated by Codex",
                        "Fix\n\n_Generated by [Claude Code](https://claude.ai/code)_",
                        "Fix\n\nNotes | generated with Cursor agent",
                        "Fix\n\nGenerated with GitHub Copilot",
                        "Fix\n\nGenerated by [Google Gemini](https://gemini.google.com)",
                        "Fix\n\nNotes (generated with OpenAI Codex)",
                        "Fix\n\nCo-authored-by: GitHub Copilot <dev@example.com>",
                        "Fix\n\nCo-authored-by: OpenAI Codex <codex@example.com>",
                        "Fix\n\nCo-authored-by: Anthropic Claude <ai@example.com>",
                        "Generated with GitHub Copilot: add map support",
                        "Generated by Claude Code \u2014 fix the dock",
                        "Generated with Codex - add rooms"):
            with self.subTest(message=message):
                self.assertFinding(self.warned(message=message), "attribution", "head commit")

    def test_human_coauthor_and_plain_mentions_pass(self):
        for message in ("Fix the Claude hook\n\nCo-authored-by: Sam <sam@example.com>",
                        "Fix\n\nCo-authored-by: Claude Martin <claude@example.fr>",
                        "Fix\n\nCo-authored-by: Claude <claude@example.com>",
                        "Fix\n\nCo-authored-by: Sam <1+sam-claude[bot]@users.noreply.github.com>",
                        "Fix\n\nCo-authored-by: Bot <1+github-actions[bot]@users.noreply.github.com>",
                        "Fix\n\nCo-authored-by: Dependabot <49699333+dependabot[bot]@users.noreply.github.com>",
                        "Mark findings generated by Codex as untrusted",
                        "Ignore files generated by Copilot",
                        "Skip files auto-generated by Codex",
                        "Fix the re-generated by Copilot fixtures",
                        "Ignore files generated by GitHub Copilot",
                        "Fix\n\nCo-authored-by: Sam Google <sam@example.com>",
                        "Mark findings\ngenerated by Codex as untrusted",
                        "Generated by Codex reviews stay advisory"):
            with self.subTest(message=message):
                self.assertEqual(self.warned(message=message), [])

    def pr_repo(self, messages):
        repo = Repo(BASE, message="Base")
        self.addCleanup(repo.temp.cleanup)
        base = repo.commit({}, "Base")
        git(repo.root, "checkout", "-q", "-b", "topic")
        head = None
        for i, message in enumerate(messages):
            head = repo.commit({f"f{i}.txt": "x\n"}, message)
        git(repo.root, "checkout", "-q", "--detach", base)
        git(repo.root, "merge", "-q", "--no-ff", "-m", f"Merge {head} into {base}", "topic")
        return repo, {"pull_request": {"title": "Tidy", "number": 7, "commits": len(messages),
                                       "head": {"sha": head}, "base": {"sha": base}}}

    def test_an_ai_commit_author_warns_on_a_pull_request_and_a_push(self):
        for author in ("Claude <noreply@anthropic.com>", "claude[bot] <209825114+claude[bot]@users.noreply.github.com>",
                       "Codex <codex@openai.com>", "Cursor Agent <cursoragent@cursor.com>"):
            with self.subTest(author=author):
                repo = Repo(BASE)
                self.addCleanup(repo.temp.cleanup)
                base = repo.commit({}, "Base")
                repo.commit({"a.txt": "1\n"}, "Tidy", author=author)
                self.assertFinding(repo.warned(), "attribution", "head commit is authored by " + author)
                head = repo.commit({"b.txt": "1\n"}, "Tidy more")
                self.assertEqual(repo.warned(), [])
                errors = repo.warned({"pull_request": {"title": "Tidy", "commits": 2, "head": {"sha": head},
                                                      "base": {"sha": base}}})
                self.assertFinding(errors, "attribution", "is authored by " + author)
                self.assertEqual(len(errors), 2)
                self.assertFinding(errors, "attribution", "squash merge with your own --subject and --body")

    def test_a_person_or_ordinary_bot_author_passes(self):
        for author in ("Claude Dupont <claude@example.com>", "Claude <claude@example.com>",
                       "dependabot[bot] <49699333+dependabot[bot]@users.noreply.github.com>"):
            with self.subTest(author=author):
                repo = Repo(BASE)
                self.addCleanup(repo.temp.cleanup)
                repo.commit({"a.txt": "1\n"}, "Tidy", author=author)
                self.assertEqual(repo.warned(), [])

    def test_pull_request_reads_its_own_commits_not_the_merge_commit(self):
        repo, event = self.pr_repo(["Tidy\n\nCo-Authored-By: Claude <noreply@anthropic.com>", "Tidy more"])
        self.assertFinding(repo.warned(event), "attribution", "commit ")
        clean, event = self.pr_repo(["Tidy", "Tidy more"])
        self.assertEqual(clean.warned(event), [])

    def test_shallow_pull_request_checkout_fetches_the_head(self):
        origin, event = self.pr_repo(["Tidy\n\nCo-Authored-By: Claude <noreply@anthropic.com>"])
        git(origin.root, "update-ref", "refs/pull/7/head", event["pull_request"]["head"]["sha"])
        clone = tempfile.TemporaryDirectory()
        self.addCleanup(clone.cleanup)
        subprocess.run(["git", "clone", "-q", "--depth", "1", "--no-local", "file://" + str(origin.root),
                        clone.name], check=True, capture_output=True)
        shallow = Repo.__new__(Repo)
        shallow.root = Path(clone.name)
        self.assertFinding(shallow.warned(event), "attribution", "commit ")

    def test_a_shallow_clone_with_the_head_reads_every_pr_commit(self):
        origin, event = self.pr_repo(["Tidy\n\nCo-Authored-By: Claude <noreply@anthropic.com>", "Tidy more"])
        head = event["pull_request"]["head"]["sha"]
        git(origin.root, "update-ref", "refs/pull/7/head", head)
        git(origin.root, "branch", "-f", "topic", head)
        clone = tempfile.TemporaryDirectory()
        self.addCleanup(clone.cleanup)
        subprocess.run(["git", "clone", "-q", "--depth", "1", "--branch", "topic", "--no-local",
                        "file://" + str(origin.root), clone.name], check=True, capture_output=True)
        shallow = Repo.__new__(Repo)
        shallow.root = Path(clone.name)
        self.assertFinding(shallow.warned(event), "attribution", "commit ")

    def test_fewer_commits_than_the_pull_request_has_warns(self):
        repo, event = self.pr_repo(["Tidy"])
        event["pull_request"]["commits"] = 2
        self.assertFinding(repo.warned(event), "attribution", "could not read")

    def test_an_option_shaped_link_is_a_path(self):
        self.assertFinding(self.errors({"AGENTS.md": "[x](--stdin)\n", "CLAUDE.md": "@AGENTS.md\n"}),
                           "reference", "--stdin")

    def test_unreadable_pull_request_commits_warn(self):
        event = {"pull_request": {"title": "Tidy", "number": 7, "commits": 1, "head": {"sha": "f" * 40}}}
        self.assertFinding(self.warned(event=event), "attribution", "could not read")

    def test_a_missing_base_warns(self):
        repo, event = self.pr_repo(["Tidy"])
        event["pull_request"]["base"]["sha"] = "e" * 40
        self.assertFinding(repo.warned(event), "attribution", "could not read")
        del event["pull_request"]["base"]
        self.assertFinding(repo.warned(event), "attribution", "could not read")

    def test_a_merge_from_the_base_hides_no_pr_commit(self):
        repo, event = self.pr_repo(["Tidy\n\nCo-Authored-By: Claude <noreply@anthropic.com>"])
        base = event["pull_request"]["base"]["sha"]
        git(repo.root, "checkout", "-q", "topic")
        for i in range(3):
            git(repo.root, "checkout", "-q", "--detach", base)
            base = repo.commit({f"b{i}.txt": "x\n"}, f"Base {i}")
        git(repo.root, "checkout", "-q", "topic")
        git(repo.root, "merge", "-q", "--no-ff", "-m", "Merge main", base)
        head = subprocess.run(["git", "-C", str(repo.root), "rev-parse", "HEAD"], capture_output=True,
                              text=True, check=True).stdout.strip()
        event["pull_request"].update(commits=2, head={"sha": head}, base={"sha": base})
        self.assertFinding(repo.warned(event), "attribution", "commit ")

    def release_merge(self, own_message):
        """A pull request into a release branch that merges the default branch, which holds an
        attributed commit from before the check existed, then adds one commit of its own."""
        repo = Repo(BASE, message="Base")
        self.addCleanup(repo.temp.cleanup)
        root = repo.commit({}, "Root")
        landed = repo.commit({"m.txt": "x\n"}, "Old fix\n\nCo-Authored-By: Claude <noreply@anthropic.com>")
        git(repo.root, "update-ref", "refs/remotes/origin/main", landed)
        git(repo.root, "checkout", "-q", "-b", "release", root)
        base = repo.commit({"r.txt": "x\n"}, "Release work")
        git(repo.root, "merge", "-q", "--no-ff", "-m", "Merge main into release", landed)
        head = repo.commit({"o.txt": "x\n"}, own_message)
        return repo, {"pull_request": {"title": "Merge main", "number": 7, "commits": 3,
                                       "head": {"sha": head},
                                       "base": {"sha": base, "ref": "release",
                                                "repo": {"default_branch": "main"}}}}

    def test_a_release_pull_request_skips_commits_already_on_the_default_branch(self):
        repo, event = self.release_merge("Port a fix")
        self.assertEqual(repo.warned(event), [])
        own, event = self.release_merge("Port a fix\n\nCo-Authored-By: Claude <noreply@anthropic.com>")
        self.assertFinding(own.warned(event), "attribution", "commit ")

    def test_default_branch_commits_are_read_when_the_pull_request_targets_it(self):
        # Into the default branch itself (its tip is present), with no repository details, and
        # into a release branch when the default branch cannot be found.
        for base in ({"ref": "main", "repo": {"default_branch": "main"}}, {"repo": {}},
                     {"repo": {"default_branch": "main"}, "ref": "release"}):
            with self.subTest(base=base):
                repo, event = self.release_merge("Port a fix")
                event["pull_request"]["base"] = {"sha": event["pull_request"]["base"]["sha"], **base}
                if base.get("ref") == "release":
                    git(repo.root, "update-ref", "-d", "refs/remotes/origin/main")
                self.assertFinding(repo.warned(event), "attribution", "commit ")

    def test_attribution_can_be_handed_to_the_repository_s_own_job(self):
        cfg = json.dumps({"attribution": False})
        self.assertEqual(self.warned({".github/agent-text.json": cfg},
                                     message="Fix\n\nCo-Authored-By: Claude <noreply@anthropic.com>"), [])

    def test_attribution_in_pull_request_title_fails(self):
        repo, event = self.pr_repo(["Fix it"])
        event["pull_request"]["title"] = "Fix it (Generated by Claude Code)"
        self.assertFinding(repo.check(event), "attribution", "pull request title")

    def test_live_format_secrets_fail(self):
        key = "-----BEGIN PRIVATE KEY-----\n" + "A" * 64 + "\n-----END PRIVATE KEY-----\n"
        token = "ghp_" + "a1" * 18
        errors = self.errors({"config/key.pem": key, "app/env.js": f"const t = '{token}'\n"})
        self.assertFinding(errors, "secret", "config/key.pem")
        self.assertFinding(errors, "secret", "app/env.js")
        self.assertNotIn(token, "\n".join(errors))

    def test_json_escaped_private_key_fails(self):
        account = '{"private_key": "-----BEGIN PRIVATE KEY-----\\n' + "A" * 64 + '\\n-----END PRIVATE KEY-----\\n"}'
        self.assertFinding(self.errors({"play/service-account.json": account}), "secret", "service-account.json")

    def test_legacy_encrypted_pem_key_fails(self):
        body = "A" * 64
        legacy = ("-----BEGIN RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,0123456789ABCDEF\n\n"
                  + body + "\n-----END RSA PRIVATE KEY-----\n")
        escaped = ('{"key": "-----BEGIN RSA PRIVATE KEY-----\\nProc-Type: 4,ENCRYPTED\\nDEK-Info: DES-EDE3-CBC,AB\\n\\n'
                   + body + '\\n"}')
        errors = self.errors({"config/legacy.pem": legacy, "play/legacy.json": escaped})
        self.assertFinding(errors, "secret", "config/legacy.pem")
        self.assertFinding(errors, "secret", "play/legacy.json")

    def test_armored_pgp_private_key_fails(self):
        body = "lQOYBF" + "A" * 58
        armored = "-----BEGIN PGP PRIVATE KEY BLOCK-----\n\n" + body + "\n-----END PGP PRIVATE KEY BLOCK-----\n"
        headed = ("-----BEGIN PGP PRIVATE KEY BLOCK-----\r\nVersion: GnuPG v2\r\nComment: release signing\r\n\r\n"
                  + body + "\r\n")
        errors = self.errors({"keys/release.asc": armored, "keys/headed.asc": headed,
                              "keys/public.asc": armored.replace("PRIVATE", "PUBLIC")})
        self.assertFinding(errors, "secret", "keys/release.asc")
        self.assertFinding(errors, "secret", "keys/headed.asc")
        self.assertFalse([e for e in errors if "public.asc" in e])

    def test_pem_parsing_code_tests_and_firebase_configs_pass(self):
        key = "-----BEGIN PRIVATE KEY-----\n" + "A" * 64 + "\n"
        firebase = "<string>AIza" + "B" * 35 + "</string>\n"
        self.assertEqual(self.errors({
            "src/pem.mjs": "const P = /^-----BEGIN PRIVATE KEY-----\\s*([A-Za-z0-9+/=\\s]+?)/;\n",
            "tests/fixture.pem": key, "App/GoogleService-Info-Dev.plist": firebase,
            "app/google-services.json": firebase}), [])

    def test_secret_allow_config(self):
        cfg = json.dumps({"secret_allow": ["certs/*"]})
        key = "-----BEGIN RSA PRIVATE KEY-----\n" + "A" * 64 + "\n"
        self.assertEqual(self.errors({"certs/dev.pem": key, ".github/agent-text.json": cfg}), [])

    def test_main_prints_ok_and_exit_codes(self):
        repo = Repo(BASE)
        self.addCleanup(repo.temp.cleanup)
        out = io.StringIO()
        with redirect_stdout(out):
            self.assertEqual(atc.main(["agent-text-check.py", str(repo.root)]), 0)
            (repo.root / "CLAUDE.md").write_text("nope\n")
            self.assertEqual(atc.main(["agent-text-check.py", str(repo.root)]), 1)
        self.assertIn("agent-text: ok", out.getvalue())
        self.assertNotIn("warning:", out.getvalue())
        self.assertIn("claude-import: CLAUDE.md must contain only @AGENTS.md", out.getvalue())

    def test_a_commit_warning_is_printed_and_does_not_fail_the_check(self):
        repo = Repo(BASE)
        self.addCleanup(repo.temp.cleanup)
        repo.commit({"a.txt": "1\n"}, "Tidy", author="Claude <noreply@anthropic.com>")
        for actions, prefix in (("", "warning: "), ("true", "::warning::")):
            out = io.StringIO()
            with self.subTest(prefix), mock.patch.dict(os.environ, GITHUB_ACTIONS=actions), redirect_stdout(out):
                self.assertEqual(atc.main(["agent-text-check.py", str(repo.root)]), 0)
                self.assertIn("\n" + prefix + "attribution: head commit is authored by Claude", "\n" + out.getvalue())
                self.assertIn("agent-text: ok", out.getvalue())


if __name__ == "__main__":
    unittest.main()
