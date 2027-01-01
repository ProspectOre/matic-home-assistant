"""Offline contracts for the registered Map Studio frontend assets."""

from __future__ import annotations

import gzip
import importlib.util
import json
import re
import shutil
import subprocess
from hashlib import sha256
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from homeassistant.components import frontend as ha_frontend
from homeassistant.core import HomeAssistant
from homeassistant.helpers import issue_registry as ir

from custom_components.matic_robot import frontend
from custom_components.matic_robot.const import DOMAIN, MATIC_MAP_URL_PATH
from tests import conftest
from tests.frontend_sources import shipped_modules, without_comments

_MS_CUSTOM_PROPERTY_USE = re.compile(r"var\(\s*(--ms-[a-z0-9-]+)")
_MS_CUSTOM_PROPERTY_DEFINED = re.compile(r"(--ms-[a-z0-9-]+)\s*:")
_MS_CUSTOM_PROPERTY_SET = re.compile(r"""setProperty\(\s*["'`](--ms-[a-z0-9-]+)["'`]""")

_REPOSITORY = Path(__file__).parents[1]
_STUDIO_V4_DIRECTORY = frontend.MATIC_MAP_STUDIO_V4_DIRECTORY
_SCENE_PARSER_SOURCE = (
    _REPOSITORY / "frontend" / "map-studio-v4" / "scene-parser.ts"
).read_text(encoding="utf-8")
_CARD_GUIDE = "https://github.com/ProspectOre/matic-home-assistant/blob/main/docs/dashboard-card.md"
_STUDIO_V4_CHUNK_DIRECTORY = _STUDIO_V4_DIRECTORY / "chunks"
# One lazy chunk per space, and robot settings, each named by its element.
_STUDIO_V4_SPACE_CHUNKS = {
    "home-space": "MaticHomeSpaceV4",
    "plans-space": "MaticPlansSpaceV4",
    "activity-space": "MaticActivitySpaceV4",
    "robot-settings": "MaticRobotSettingsV4",
}
# Plans' and Activity's effects, each a lazy chunk named by its class.
_STUDIO_V4_EFFECTS_CHUNKS = {
    "plans-effects": "PlansEffects",
    "activity-effects": "ActivityEffects",
}


def _space_chunk(name: str) -> Path:
    (path,) = _STUDIO_V4_CHUNK_DIRECTORY.glob(f"{name}-*.js")
    return path


_STUDIO_V4_DIAGNOSTICS_CHUNK_PATHS = tuple(
    sorted(_STUDIO_V4_CHUNK_DIRECTORY.glob("diagnostics-panel-*.js"))
)
_STUDIO_V4_JS = "\n".join(
    path.read_text(encoding="utf-8")
    for path in sorted(_STUDIO_V4_DIRECTORY.rglob("*.js"))
)


def _studio_v4_tree_hash() -> str:
    digest = sha256()
    for path in sorted(_STUDIO_V4_DIRECTORY.rglob("*")):
        if not path.is_file():
            continue
        digest.update(path.relative_to(_STUDIO_V4_DIRECTORY).as_posix().encode())
        digest.update(b"\0")
        digest.update(path.read_bytes())
        digest.update(b"\0")
    return digest.hexdigest()[:12]


def test_v4_cache_key_tracks_packaged_module_tree() -> None:
    expected = _studio_v4_tree_hash()
    assert frontend.MATIC_MAP_STUDIO_V4_VERSION == expected
    assert expected in frontend.MATIC_MAP_STUDIO_V4_PATH
    assert "import.meta.url.match" in _STUDIO_V4_JS
    assert "matic-map-panel-v0-4-0" in _STUDIO_V4_JS
    assert "matic-map-studio-gallery-v0-4-0" not in _STUDIO_V4_JS
    assert not hasattr(frontend, "ROOM_PLAN_EDITOR_PATH")


def test_a_copy_without_the_built_panel_still_imports(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A source checkout or archive has no panel; the integration must load."""
    is_file = Path.is_file
    built = {frontend.MATIC_ICONS_FILE, frontend.MATIC_MAP_STUDIO_V4_DIRECTORY}
    monkeypatch.setattr(
        Path,
        "is_file",
        lambda path: built.isdisjoint((path, path.parent)) and is_file(path),
    )
    spec = importlib.util.spec_from_file_location(
        f"{frontend.__package__}.frontend_without_panel", frontend.__file__
    )
    assert spec is not None and spec.loader is not None
    copy = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(copy)

    assert frontend.PANEL_BUILT is True
    assert copy.PANEL_BUILT is False
    assert copy.MATIC_ICONS_VERSION == sha256(b"").hexdigest()[:12]


async def test_a_copy_without_the_built_panel_raises_a_repair(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Say why Matic Map is absent instead of registering a blank page."""
    monkeypatch.setattr(frontend, "PANEL_BUILT", False)
    monkeypatch.setattr(hass, "http", MagicMock())
    hass.data[ha_frontend.DATA_EXTRA_MODULE_URL] = set()
    hass.data[DOMAIN] = {"workspace_socket": True}

    await frontend.async_register_frontend(hass)

    issue = ir.async_get(hass).async_get_issue(DOMAIN, "panel_missing")
    assert issue is not None
    assert issue.severity is ir.IssueSeverity.ERROR
    assert issue.translation_key == "panel_missing"
    assert issue.learn_more_url == frontend.RELEASES_URL
    strings = json.loads(
        frontend.MATIC_ICONS_FILE.with_name("strings.json").read_text(encoding="utf-8")
    )
    assert "matic_robot.zip" in strings["issues"]["panel_missing"]["description"]
    assert "matic_robot.zip" in caplog.text
    hass.http.async_register_static_paths.assert_not_called()
    assert hass.data[ha_frontend.DATA_EXTRA_MODULE_URL] == set()
    assert ha_frontend.DATA_PANELS not in hass.data


async def test_matic_map_is_registered_once_at_its_path(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A second robot, or a reload, keeps the panel Home Assistant has."""
    monkeypatch.setattr(
        hass, "http", MagicMock(async_register_static_paths=AsyncMock())
    )
    hass.data[ha_frontend.DATA_EXTRA_MODULE_URL] = set()
    register = AsyncMock()
    with patch("homeassistant.components.panel_custom.async_register_panel", register):
        await frontend.async_register_frontend(hass)
        hass.data[ha_frontend.DATA_PANELS] = {MATIC_MAP_URL_PATH: object()}
        await frontend.async_register_frontend(hass)

    register.assert_awaited_once()
    assert register.await_args.kwargs["frontend_url_path"] == "matic-map"


def test_the_suite_stops_at_once_without_the_built_panel(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """One message, not a failure in every test that reads the bundle."""
    conftest.pytest_sessionstart()
    monkeypatch.setattr(frontend, "PANEL_BUILT", False)
    with pytest.raises(pytest.exit.Exception, match="npm run build:map-studio-v4"):
        conftest.pytest_sessionstart()


def _startup_graph() -> tuple[int, dict[str, int]]:
    """Read the startup graph and budget from their one definition."""
    node = shutil.which("node")
    assert node is not None, "node measures the startup graph"
    result = subprocess.run(
        [node, str(_REPOSITORY / "scripts" / "startup_graph.mjs")],
        capture_output=True,
        text=True,
        check=True,
    )
    graph = json.loads(result.stdout)
    return graph["budget"], graph["assets"]


def test_v4_foundation_is_local_licensed_and_within_initial_budget() -> None:
    """Keep the startup graph and each space's lazy chunk within their budgets."""
    budget, startup = _startup_graph()
    assert sum(startup.values()) <= budget, startup
    assert not tuple(_STUDIO_V4_CHUNK_DIRECTORY.glob("workflow-panel-*.js"))
    assert len(_STUDIO_V4_DIAGNOSTICS_CHUNK_PATHS) == 1
    startup_bytes = [
        (_STUDIO_V4_DIRECTORY.parent / path).read_bytes() for path in startup
    ]
    diagnostics_bytes = _STUDIO_V4_DIAGNOSTICS_CHUNK_PATHS[0].read_bytes()
    assert len(gzip.compress(diagnostics_bytes, mtime=0)) <= 30 * 1024
    assert b"MaticMapDiagnosticsV4" in diagnostics_bytes
    assert all(b"MaticMapDiagnosticsV4" not in contents for contents in startup_bytes)
    # Each space's element class and registration stay in its own lazy chunk;
    # the shell holds only the tag constants.
    for name, element in _STUDIO_V4_SPACE_CHUNKS.items():
        chunk = _space_chunk(name).read_bytes()
        assert len(gzip.compress(chunk, mtime=0)) <= 30 * 1024, name
        assert element.encode() in chunk, name
        assert b"MaticMapDiagnosticsV4" not in chunk, name
        assert re.search(
            rb"customElements\.get\(([\w$]+)\)\|\|customElements\.define\(\1,", chunk
        ), name
        assert all(element.encode() not in contents for contents in startup_bytes)
        others = set(_STUDIO_V4_SPACE_CHUNKS.values()) - {element}
        assert all(other.encode() not in chunk for other in others), name
    # Each space's effects are one lazy chunk too; Plans' reads its plans
    # without a further chunk.
    for name, effects in _STUDIO_V4_EFFECTS_CHUNKS.items():
        chunk = _space_chunk(name).read_bytes()
        assert len(gzip.compress(chunk, mtime=0)) <= 30 * 1024, name
        # Only the chunk defines and exports it; startup constructs it.
        exported = re.compile(rb"export\{[\w$]+ as " + effects.encode() + rb"\}")
        assert exported.search(chunk), name
        assert all(not exported.search(contents) for contents in startup_bytes)
    assert not tuple(_STUDIO_V4_CHUNK_DIRECTORY.glob("plan-catalog-resources-*.js"))
    notices = tuple(_STUDIO_V4_DIRECTORY.rglob("*.js.LEGAL.txt"))
    assert notices
    assert "SPDX-License-Identifier: BSD-3-Clause" in "\n".join(
        path.read_text(encoding="utf-8") for path in notices
    )
    for notice in notices:
        owner = notice.with_name(notice.name.removesuffix(".LEGAL.txt"))
        assert owner.is_file()
        assert notice.name in owner.read_text(encoding="utf-8")
    assert 'from"lit"' not in _STUDIO_V4_JS
    assert "https://" not in _STUDIO_V4_JS.replace(_CARD_GUIDE, "")
    assert frontend.MATIC_MAP_PANEL_ELEMENT == (
        f"matic-map-panel-v0-4-0-{frontend.MATIC_MAP_STUDIO_V4_VERSION}"
    )


def test_the_card_loader_is_small_and_loads_the_card_only_when_shown() -> None:
    """Home Assistant loads it on every page, so it reaches nothing at once."""
    loader = _STUDIO_V4_DIRECTORY / "card-loader.js"
    source = loader.read_text(encoding="utf-8")
    assert frontend.MATIC_MAP_CARD_PATH.endswith("/map-studio-v4/card-loader.js")
    assert len(gzip.compress(loader.read_bytes(), mtime=0)) <= 1536
    assert re.findall(r'import\b\W*"[^"]*"\)?', source) == ['import("./card.js")']
    assert len(re.findall(r"\bimport\b", source)) == 1
    assert (_STUDIO_V4_DIRECTORY / "card.js").is_file()
    # The guide its Help button opens is in this repository.
    assert source.count(_CARD_GUIDE) == 1
    assert (_REPOSITORY / _CARD_GUIDE.partition("/blob/main/")[2]).is_file()
    # Matic Map opens without the card.
    assert "matic-map-card" not in _startup_source()


def _startup_source() -> str:
    _, assets = _startup_graph()
    return "".join(
        (_STUDIO_V4_DIRECTORY.parent / path).read_text(encoding="utf-8")
        for path in assets
    )


def _space_static_source(name: str) -> str:
    """Read a space's chunk and its shared static dependencies, excluding imports()."""
    imports = re.compile(
        r"(?:^|[;}\n])\s*(?:import|export)\s*"
        r'(?:[\w$\s,{}*]*?from\s*)?"(\.[^"]+)"'
    )
    pending = [_space_chunk(name)]
    sources: dict[Path, str] = {}
    while pending:
        path = pending.pop().resolve()
        if path in sources:
            continue
        source = path.read_text(encoding="utf-8")
        sources[path] = source
        pending.extend(path.parent / name for name in imports.findall(source))
    return "\n".join(sources.values())


def test_dialog_copy_ships_in_the_lazy_space_chunks() -> None:
    """Only workflow controls open delete and reset dialogs, so their copy is lazy."""
    startup = _startup_source()
    assert "Reset mop count?" not in startup
    assert "Delete plan?" not in startup


def test_catalog_writes_ship_in_their_own_lazy_chunk() -> None:
    """Plan and area writes run only from a workflow, so they load on first use."""
    startup = _startup_source()
    chunks = sorted(_STUDIO_V4_CHUNK_DIRECTORY.glob("catalog-writes-*.js"))
    assert len(chunks) == 1
    writes = chunks[0].read_text(encoding="utf-8")
    assert len(gzip.compress(chunks[0].read_bytes(), mtime=0)) <= 30 * 1024
    markers = ('"save_plan"', '"delete_plan"', '"reset_room_cadence"', "Area saved")
    for marker in markers:
        assert marker not in startup
        assert marker in writes


def test_robot_model_ships_in_its_own_lazy_chunk() -> None:
    """The robot's mesh loads with the first heading, in under 30 KB."""
    chunks = sorted(_STUDIO_V4_CHUNK_DIRECTORY.glob("robot-model-*.js"))
    assert len(chunks) == 1
    assert chunks[0].stat().st_size < 30 * 1024
    assert "robot-program-failed" in chunks[0].read_text(encoding="utf-8")
    assert "robot-program-failed" not in _startup_source()


def test_drawing_controls_load_only_when_the_editor_opens() -> None:
    """Browsing plans and schedules needs neither brush controls nor draw hints."""
    plans = _space_static_source("plans-space")
    # A single lazy import supplies the editor and the brush controls.
    draw = _space_chunk("outline-editor").read_text(encoding="utf-8")
    for marker in (
        "v4_brush_width_slider",
        "v4_points_hint_touch",
        "v4_keyboard_draw_pan_help",
    ):
        assert marker in draw
        assert marker not in plans


def test_outline_fill_ships_in_the_lazy_outline_chunk() -> None:
    """Only the outline editor turns an outline into circles, so it loads with Draw."""
    startup = _startup_source()
    chunks = sorted(_STUDIO_V4_CHUNK_DIRECTORY.glob("outline-editor-*.js"))
    assert len(chunks) == 1
    # outlineCircles' radius cap, which minification keeps.
    assert "Math.min(2.5," not in startup
    assert "Math.min(2.5," in chunks[0].read_text(encoding="utf-8")
    # The strict coordinate bounds in validOutline must also stay outside
    # startup. Check the shipped graph so a transitive eager import fails too.
    bounds = re.compile(r"Math\.abs\(\w+\.x\)>1e4\|\|Math\.abs\(\w+\.y\)>1e4")
    assert not bounds.search(startup)
    assert bounds.search(_space_static_source("outline-editor"))


def test_plan_focus_after_leaving_a_view_ships_in_the_plans_chunk() -> None:
    """Only the plan views render the controls focus returns to."""
    startup = _startup_source()
    plans = _space_static_source("plans-space")
    # The shell also scrolls when a sticky bar wraps. Track the selectors
    # planFocusTarget uses to find the exact row after leaving its editor.
    for selector in ("[data-plan-row=", "[data-area-row="):
        assert selector in plans
        assert selector not in startup
        for other in ("activity-space", "robot-settings"):
            assert selector not in _space_static_source(other)
    assert 'scrollIntoView({block:"nearest"})' in plans


def test_the_stepper_ships_with_the_plan_views() -> None:
    """Only room schedules use ``ms-stepper``."""
    plans = _space_static_source("plans-space")
    assert ".ms-stepper" not in _startup_source()
    assert ".ms-stepper" in plans
    assert ".ms-stepper" not in _space_static_source("activity-space")


def test_workflow_dialog_launch_and_confirm_ship_with_their_copy() -> None:
    """Delete and reset dialogs open only from the views, which confirm them too."""
    modules = shipped_modules()
    # dialogReturnTarget: a schedule Reset returns focus to its room.
    for marker in ("cadenceResetRequest", "isWorkspaceIntent", "data-room-disclosure"):
        assert marker not in modules["shell.ts"]
        assert marker in modules["dialog-copy.ts"]


def test_one_modal_primitive() -> None:
    """Every modal is a native dialog: no hand-made trap, backdrop or aria-modal."""
    modules = shipped_modules()
    assert "aria-modal" not in modules["shell.ts"]
    assert "#dialogKeyboard" not in modules["shell.ts"]
    assert "data-dialog-initial-focus" not in modules["shell.ts"]
    assert ".ms-modal {" in modules["dialog-styles.ts"]
    for name, source in modules.items():
        assert ".dialog-backdrop" not in source, name


def test_the_chip_ships_once_as_a_shared_control() -> None:
    """The shell's plan heading holds the chip, so it is shared."""
    modules = shipped_modules()
    assert ".ms-chip {" in modules["controls.ts"]
    for space in (
        "home-space.ts",
        "plans-space.ts",
        "activity-space.ts",
        "robot-settings.ts",
        "space-view.ts",
    ):
        assert ".ms-chip" not in modules[space]
    for name, source in modules.items():
        for retired in (
            "chip-default",
            "chip-attention",
            "pos-badge",
            "map-chip",
            "selection-chip",
        ):
            assert retired not in source, (name, retired)
    assert 'class="badge"' not in modules["photo-gallery.ts"]
    # The chip renders with lazy plan views; keep its rules in that view's stylesheet.
    assert 'from "./plan-view-styles"' in modules["plan-views.ts"]
    assert ".ms-chip--attention" in modules["plan-view-styles.ts"]
    assert ".ms-chip--attention" not in modules["controls.ts"]


def test_plan_views_use_the_shared_row_and_group() -> None:
    """The plan lists are inset groups of one row; each local copy is gone."""
    modules = shipped_modules()
    sources = {name: without_comments(source) for name, source in modules.items()}
    for name in ("plan-views.ts", "plan-cadence.ts"):
        for retired in (
            ".plan-row",
            ".run-row",
            ".edit-row",
            ".sched-row",
            ".row-lines",
            ".row-expanded",
            ".empty-card",
            ".edit-check",
            ".sr-only {",
            ".split {",
        ):
            assert retired not in sources[name], (name, retired)
    defined = [name for name, source in sources.items() if ".ms-group {" in source]
    assert defined in (["controls.ts"], ["list-styles.ts"]), defined
    # The group, its rows' slots and the empty state ship with the lazy lists,
    # which only the plan and workflow views render.
    assert "list-styles.ts" in sources
    assert ".ms-row__title" not in sources["controls.ts"]
    assert ".ms-check {" in sources["form-controls.ts"]


def test_one_screen_reader_only_class_ships_in_base() -> None:
    """The shell and the map render .ms-sr-only, so base defines it once."""
    modules = shipped_modules()
    sources = {name: without_comments(source) for name, source in modules.items()}
    assert ".ms-sr-only" in sources["tokens.ts"]
    for name in (
        "shell-styles.ts",
        "shell.ts",
        "map-canvas.ts",
        "draw-tools.ts",
        "draw-recipes.ts",
        "outline-editor.ts",
        "map-comparison-element.ts",
        "plan-views.ts",
        "plan-cadence.ts",
        "stepper.ts",
    ):
        assert 'class="sr-only' not in sources[name], name
        assert ".sr-only" not in sources[name], name
    # No startup module re-declares the hidden-text block base already holds.
    for name in (
        "controls.ts",
        "shell-styles.ts",
        "shell.ts",
        "panel.ts",
        "map-canvas.ts",
        "icons.ts",
        "home-root.ts",
        "shared-primitives.ts",
    ):
        assert "clip-path: inset(50%)" not in sources[name], name
    assert ".skip-link:not(:focus)" in sources["tokens.ts"]
    assert ".skip-link:not(:focus)" not in sources["shell-styles.ts"]


def test_one_row_one_group_one_meta() -> None:
    """Rooms, workflow lists and the Wi-Fi readout share one row, group and meta."""
    modules = shipped_modules()
    sources = {name: without_comments(source) for name, source in modules.items()}
    retired = (
        "room-row",
        "settings-row",
        "area-row",
        "wifi-row",
        "wifi-quiet",
        "checkbox",
        "row-lines",
        "row-expanded",
        "empty-card",
        "sr-only",
        "split",
        "subtle",
        "hint",
        "quiet",
    )
    # A selector (not a property access such as palette.quiet or ?.split) or a
    # class token.
    selector = re.compile(
        r"(?<![\w)\]?-])\." + "(?:" + "|".join(retired) + r")(?![\w-])"
    )
    token = re.compile(r'class="[^"]*(?<![\w-])(?:' + "|".join(retired) + r")(?![\w-])")
    for name, source in sources.items():
        assert not selector.search(source), (name, selector.search(source))
        assert not token.search(source), (name, token.search(source))
    meta = [
        name
        for name, source in sources.items()
        if re.search(r"^\s*\.ms-meta \{", source, re.M)
    ]
    assert meta == ["controls.ts"], meta
    # No rule restates .ms-meta (quiet colour, meta font, optional zero margin)
    # under another name.
    restated = re.compile(
        r"([^{}\n]+)\{\s*(?:margin: 0;\s*)?"
        r"color: var\(--ms-text-quiet\);\s*font: var\(--ms-t-meta\);?\s*\}"
    )
    for name, source in sources.items():
        for match in restated.finditer(source):
            selector_text = match.group(1).strip()
            # A modal's body text is paragraph text with its own spacing. The shell's
            # status rule is the only way to style the shared lazy-chunk template in the
            # shell without adding startup bytes.
            assert selector_text in (
                ".ms-meta",
                ".ms-modal__body p",
                ".loading",
            ), (name, selector_text)
    # Grouped rows are square; only the first and last item round the group's
    # corners.
    group = sources["list-styles.ts"]
    assert (
        ".ms-group > .ms-row, .ms-group > li > .ms-row { border-radius: 0; }" in group
    )
    assert (
        ".ms-group > :first-child, .ms-group > :first-child > .ms-row "
        "{ border-start-start-radius" in group
    )
    assert (
        ".ms-group > :last-child, .ms-group > :last-child > .ms-row "
        "{ border-end-start-radius" in group
    )
    # Startup renders secondary text (the Wi-Fi readout, the status strip and the
    # full-map HUD).
    assert ".ms-meta" not in sources["switch-styles.ts"]
    for name in ("shell-styles.ts", "list-styles.ts"):
        assert ".ms-meta {" not in sources[name], name


def test_one_switch_row_one_select_one_segmented() -> None:
    """A switch row, a select and a segmented control are each skinned once."""
    modules = shipped_modules()
    sources = {name: without_comments(source) for name, source in modules.items()}
    for retired in (
        ".switch-row",
        ".switch-copy",
        ".mop-setting",
        ".scope-row",
        ".context-switcher",
        ".floor-switcher",
        ".robot-switcher",
        ".ms-segment {",
        ".ms-segment ",
    ):
        assert not [n for n, source in sources.items() if retired in source], retired
    joined = "\n".join(sources.values())
    assert joined.count(".ms-switch-row {") == 1
    assert "\n.ms-switch-row {" in sources["switch-styles.ts"]
    assert joined.count(".ms-segmented {") == 1
    assert ".ms-segmented {" in sources["controls.ts"]
    # One chevron: a single select skin, no gradient pair per component. The
    # only other bare .ms-select rule hands the arrow back to the browser in
    # forced colours, which drop the gradient.
    skins = re.findall(r"^\s*(?:select)?\.ms-select \{[^}]*\}", joined, re.M)
    assert len(skins) == 2, skins
    assert "appearance: none;" in skins[0] and "conic-gradient(" in skins[0]
    forced = re.search(
        r"@media \(forced-colors: active\) \{(.*?)\n\}",
        sources["select-controls.ts"],
        re.S,
    )
    forced_select = (
        ".ms-select { border-color: ButtonBorder; appearance: auto; "
        "background-image: none; }"
    )
    assert forced and forced_select in forced.group(1).splitlines()
    assert skins[1].strip() == forced_select
    assert " linear-gradient(45deg, transparent 50%, currentColor 50%)" not in joined
    assert joined.count("conic-gradient(") == 1
    assert (
        len(
            re.findall(
                r"^\s*(?:select)?\.ms-select:dir\(rtl\) \{",
                sources["select-controls.ts"],
                re.M,
            )
        )
        == 1
    )
    # The switch row is lazy: the startup modules do not carry it.
    for startup in ("shell.ts", "shell-styles.ts", "map-canvas.ts", "controls.ts"):
        assert ".ms-switch-row" not in sources[startup], startup
        assert ".ms-select {" not in sources[startup], startup
        assert 'from "./select-controls"' not in sources[startup], startup


def test_tabular_numbers_are_one_shared_control_style() -> None:
    """The Now bar renders .ms-num at startup, so the shared controls carry it once."""
    sources = _studio_sources()
    assert ".ms-num {" in sources["controls.ts"]
    for other in ("tokens.ts", "shell-styles.ts", "plan-views.ts"):
        assert ".ms-num {" not in sources[other], other


def test_the_shell_root_renders_one_dialog() -> None:
    """The shell, viewers and link recovery each own one modal per shadow root."""
    sources = _studio_sources()
    isolated = {"panel.ts", "photo-gallery.ts", "rooms-view.ts", "cleaning-coverage.ts"}
    sites = {
        name: len(re.findall(r"<dialog\b", text))
        for name, text in sources.items()
        if "<dialog" in text
    }
    assert sites == dict.fromkeys({"dialog-view.ts", *isolated}, 1)
    assert "renderDialog(" in sources["shell.ts"]
    # The panel can receive a device link while a viewer already owns focus.
    # Keep recovery inside its own modal when HA reattaches the panel.
    assert 'this.renderRoot.querySelector("dialog")' in sources["panel.ts"]
    assert 'dialog.matches(":modal")' in sources["panel.ts"]
    assert "dialog.showModal()" in sources["panel.ts"]
    for name in isolated:
        assert "extends LitElement" in sources[name]
        assert "createRenderRoot(" not in sources[name]
    assert 'this.renderRoot.querySelector("dialog")' in sources["shell.ts"]


def test_toast_has_one_placement_rule() -> None:
    """The toast places itself from one offset: a base rule and [hidden]."""
    styles = shipped_modules()["shell-styles.ts"]
    heads = re.findall(r"([^{}\n]*\.notice-toast[^{}]*)\{", styles)
    assert len(heads) <= 2, heads
    assert "var(--ms-toast-offset)" in styles
    assert "--map-sheet-offset" not in "".join(
        re.findall(r"\.notice-toast[^}]*\}", styles)
    )


def test_style_comments_stay_in_the_sources_and_out_of_the_bundle() -> None:
    """Developer notes sit beside their CSS rules; the build drops them."""
    notes = [
        " ".join(comment.split())
        for path in (_REPOSITORY / "frontend" / "map-studio-v4").glob("*.ts")
        for template in re.findall(r"\bcss`([^`]*)`", path.read_text(encoding="utf-8"))
        for comment in re.findall(
            r"^[ \t]*/\*(.*?)\*/[ \t]*$", template, re.MULTILINE | re.DOTALL
        )
    ]
    assert len(notes) >= 16
    shipped_comments = {
        " ".join(comment.split())
        for comment in re.findall(r"/\*(.*?)\*/", _STUDIO_V4_JS, re.DOTALL)
    }
    assert not set(notes).intersection(shipped_comments)


def test_v4_bundle_is_ascii_safe_for_home_assistant_file_editor() -> None:
    """Prevent File Editor uploads from corrupting UTF-8 UI glyphs."""
    for path in _STUDIO_V4_DIRECTORY.rglob("*.js"):
        assert path.read_bytes().isascii(), path


def test_node_syntax_check() -> None:
    """Gate the module through ``node --check`` when node is available."""
    node = shutil.which("node")
    if node is None:
        pytest.skip("node is not available on PATH")
    for path in _STUDIO_V4_DIRECTORY.rglob("*.js"):
        result = subprocess.run(
            [node, "--check", str(path)],
            capture_output=True,
            text=True,
            check=False,
        )
        assert result.returncode == 0, result.stderr


def test_scene_parser_worker_stays_bounded_and_disposable() -> None:
    """Keep local worker execution, fallback, and teardown contracts visible."""
    assert "new Blob([workerSource()]" in _SCENE_PARSER_SOURCE
    assert "URL.createObjectURL" in _SCENE_PARSER_SOURCE
    assert "new Worker(this.#workerUrl)" in _SCENE_PARSER_SOURCE
    assert "worker.postMessage(data, transfer)" in _SCENE_PARSER_SOURCE
    assert "request.fallback(fallbackController.signal)" in _SCENE_PARSER_SOURCE
    assert "this.#worker?.terminate()" in _SCENE_PARSER_SOURCE
    assert "#queued: CodecRun | null = null" in _SCENE_PARSER_SOURCE
    assert 'new ContractError("scene-parser-busy")' in _SCENE_PARSER_SOURCE
    assert "URL.revokeObjectURL(this.#workerUrl)" in _SCENE_PARSER_SOURCE


def _ms_custom_properties(source: str) -> tuple[set[str], set[str]]:
    """The ``--ms-*`` names a source uses and defines, ignoring comments."""
    code = without_comments(source)
    used = set(_MS_CUSTOM_PROPERTY_USE.findall(code))
    defined = {
        name
        for pattern in (_MS_CUSTOM_PROPERTY_DEFINED, _MS_CUSTOM_PROPERTY_SET)
        for name in pattern.findall(code)
    }
    return used, defined


_MS_SOURCES = {
    "declaration": ("css`a{--ms-x:1} b{c:var(--ms-x)}`", {"--ms-x"}, {"--ms-x"}),
    "double-quoted setProperty": ('s.setProperty("--ms-x", v)', set(), {"--ms-x"}),
    "single-quoted setProperty": ("s.setProperty('--ms-x', v)", set(), {"--ms-x"}),
    "backtick setProperty": ("s.setProperty(`--ms-x`, v)", set(), {"--ms-x"}),
    "unquoted setProperty is not a name": ("s.setProperty(name, v)", set(), set()),
    "definition in a style comment": (
        "css`/* --ms-x: 1; */ b{c:var(--ms-x)}`",
        {"--ms-x"},
        set(),
    ),
    "use in a style comment": ("css`/* var(--ms-x) */ a{--ms-y:1}`", set(), {"--ms-y"}),
    "definition in a script block comment": (
        '/* s.setProperty("--ms-x", v) */ var_(css`c{c:var(--ms-x)}`)',
        {"--ms-x"},
        set(),
    ),
    "definition in a script line comment": (
        '// s.setProperty("--ms-x", v)\ncss`c{c:var(--ms-x)}`',
        {"--ms-x"},
        set(),
    ),
    "url slashes are not a comment": (
        "css`u(https://x) a{--ms-x:1}`",
        set(),
        {"--ms-x"},
    ),
}


@pytest.mark.parametrize(
    ("source", "used", "defined"), _MS_SOURCES.values(), ids=_MS_SOURCES.keys()
)
def test_ms_custom_property_reader(
    source: str, used: set[str], defined: set[str]
) -> None:
    assert _ms_custom_properties(source) == (used, defined)


def test_every_ms_custom_property_is_defined() -> None:
    """A ``var(--ms-*)`` without a definition silently falls back to inheritance."""
    found = [_ms_custom_properties(text) for text in shipped_modules().values()]
    used = set().union(*(names for names, _ in found))
    defined = set().union(*(names for _, names in found))
    assert used - defined == set(), f"--ms-* used but never defined: {used - defined}"


def _studio_sources() -> dict[str, str]:
    root = _REPOSITORY / "frontend" / "map-studio-v4"
    return {path.name: path.read_text(encoding="utf-8") for path in root.glob("*.ts")}


def _css_blocks(text: str) -> list[str]:
    return re.findall(r"\bcss`([^`]*)`", text)


def test_type_tokens_are_the_four_roles() -> None:
    """Text is one of four roles, each set through ``font: var(--ms-t-...)``."""
    sources = _studio_sources()
    defined = set(re.findall(r"--(ms-t-\w+):", sources["tokens.ts"]))
    assert defined == {"ms-t-title", "ms-t-head", "ms-t-body", "ms-t-meta"}
    retired = re.compile(r"--ms-t-(xs|sm|md|lg|xl)\b|--ms-lh-|--ms-track-tight")
    assert {name for name, text in sources.items() if retired.search(text)} == set()


def test_motion_uses_two_durations() -> None:
    """Motion has two durations and one ease, all reduced at the token level."""
    sources = _studio_sources()
    for name in ("--ms-d1", "--ms-d2", "--ms-ease-out"):
        assert f"{name}:" in sources["tokens.ts"]
    reduced = re.search(
        r"@media \(prefers-reduced-motion: reduce\) \{\s*:host \{([^}]*)\}",
        sources["tokens.ts"],
    )
    assert reduced is not None
    assert set(re.findall(r"(--ms-(?:d\d|ease-\w+)): ([^;]+);", reduced.group(1))) == {
        ("--ms-d1", "0s"),
        ("--ms-d2", "0s"),
        ("--ms-ease-out", "linear"),
    }
    old = re.compile(r"--ms-(fast|base|ease)(?![-\w])")
    assert {name for name, text in sources.items() if old.search(text)} == set()
    literal = re.compile(r"\d+ms\b")
    assert {
        name
        for name, text in sources.items()
        if name != "tokens.ts" and any(literal.search(b) for b in _css_blocks(text))
    } == set()


def test_bold_is_for_titles_and_the_now_bar() -> None:
    """Weight 600 and up comes only from the title and head type roles."""
    bold = re.compile(
        r"font-weight:\s*(600|700|800|900|bold)|var\(--ms-w-bold\)"
        r"|font:\s*(?:(?:italic|oblique)\s+)?(?:600|700|800|900|bold)\b"
    )
    base = re.search(
        r"export const base = css`([^`]*)`", _studio_sources()["tokens.ts"]
    )
    assert base
    # The user-agent's bold on headings and strong is reset once, for every root.
    assert re.search(r"h1[^{]*\{[^}]*font-weight:\s*inherit", base.group(1))
    assert re.search(
        r"strong[^{]*\{[^}]*font-weight:\s*var\(--ms-w-medium\)", base.group(1)
    )
    sources = _studio_sources()
    # Every shadow root adopts the base, so none keeps the user agent's bold.
    assert {
        n for n, t in sources.items() if "static override styles = css`" in t
    } == set()
    assert {
        name
        for name, text in sources.items()
        if name != "tokens.ts" and any(bold.search(b) for b in _css_blocks(text))
    } == set()


def test_plan_row_lines_ship_without_schedule_lines() -> None:
    """Home plan shortcuts share the picker's line helpers, in the lazy views.

    The home plan card is in the Home chunk as pinned shortcuts, so neither
    the row lines nor the schedules ship at startup.
    """
    startup = _startup_source()
    home = _space_static_source("home-space")
    assert "v4_plan_row_rotation" not in startup
    assert "v4_plan_row_rotation" in home
    assert "v4_room_schedules_mop" not in startup
    assert "v4_room_schedules_mop" in home


def test_rooms_view_ships_in_the_home_chunk() -> None:
    """The Rooms view and its copy load with the Home space."""
    startup = _startup_source()
    home = _space_static_source("home-space")
    # The tag itself is in element-tags.ts, which startup already holds; the
    # view's copy only ships with the Home space.
    assert "matic-map-rooms-v4" in startup
    for marker in ("v4_room_cleaning_system_named", "v4_include_due_schedule"):
        assert marker not in startup
        assert marker in home
        assert marker not in _space_static_source("activity-space")


def test_map_help_ships_in_a_separate_lazy_chunk() -> None:
    """Keep navigation recipes in their own reachable chunk outside startup."""
    startup = _startup_source()
    help_chunks = list(_STUDIO_V4_CHUNK_DIRECTORY.glob("map-help-*.js"))
    assert len(help_chunks) == 1
    assert help_chunks[0].name in startup
    help_source = help_chunks[0].read_text(encoding="utf-8")
    for marker in ("twist two fingers", "Space-drag to move"):
        assert marker not in startup
        assert marker in help_source
    # Help is the shell's, so opening it never loads a space.
    for space in _STUDIO_V4_SPACE_CHUNKS:
        assert help_chunks[0].name not in _space_chunk(space).read_text(
            encoding="utf-8"
        )
        assert "twist two fingers" not in _space_static_source(space)
