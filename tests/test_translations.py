"""Hold the translated files to the English ones they come from."""

from __future__ import annotations

import json
import shutil
from pathlib import Path
from typing import Any

import pytest
from homeassistant.core import HomeAssistant
from homeassistant.helpers.translation import async_get_translations

from custom_components.matic_robot.const import DOMAIN
from scripts import translations
from scripts.translations import INTEGRATION, LANGUAGES, ROOT, SOURCES


def _source(name: str) -> dict[str, str | dict[str, str]]:
    content: dict[str, str | dict[str, str]] = json.loads(
        (ROOT / SOURCES / f"{name}.json").read_text(encoding="utf-8")
    )
    return content


def test_the_files_match_their_sources() -> None:
    stale = [
        str(path)
        for path, content in translations.files().items()
        if (ROOT / path).read_text(encoding="utf-8") != content
    ]
    assert stale == [], "run `uv run scripts/translations.py`"


@pytest.mark.parametrize("name", sorted(LANGUAGES))
def test_translations_keep_what_home_assistant_fills_in(name: str) -> None:
    wrong = {
        text: found
        for english, translation in _source(name).items()
        for text in (
            [translation] if isinstance(translation, str) else translation.values()
        )
        if (found := translations.problems(english, text))
    }
    assert wrong == {}


@pytest.mark.parametrize("name", sorted(LANGUAGES))
def test_a_text_with_two_translations_names_keys_that_use_it(name: str) -> None:
    strings = json.loads((ROOT / INTEGRATION / "strings.json").read_text("utf-8"))
    for english, translation in _source(name).items():
        if isinstance(translation, str):
            continue
        for path in translation.keys() - {"*"}:
            value: Any = strings
            for key in path.split("."):
                value = value[key]
            assert value == english, path


def test_one_english_text_can_have_two_translations() -> None:
    strings = {"common": {"state": "Cleaning", "heading": "Cleaning"}}
    source = {"Cleaning": {"*": "Limpiando", "common.heading": "Limpieza"}}
    assert translations.translate(strings, source) == {
        "common": {"state": "Limpiando", "heading": "Limpieza"}
    }


@pytest.mark.parametrize(
    ("translation", "found"),
    [
        ("Limpiar {room}", []),
        ("Limpiar {rooms}", ["placeholders, code or links differ"]),
        ("L'{room}", ["use a curly apostrophe before a placeholder"]),
        ("Limpiar {room} ", ["space at an end"]),
    ],
    ids=["right", "placeholder", "apostrophe", "space"],
)
def test_a_translation_home_assistant_cannot_show_is_named(
    translation: str, found: list[str]
) -> None:
    assert translations.problems("Clean {room}", translation) == found


@pytest.fixture
def copy(tmp_path: Path) -> Path:
    for path in (INTEGRATION / "strings.json", *translations.files()):
        (tmp_path / path).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(ROOT / path, tmp_path / path)
    return tmp_path


def test_changed_english_loses_its_translation_until_it_has_a_new_one(
    copy: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    path = copy / INTEGRATION / "strings.json"
    strings: dict[str, Any] = json.loads(path.read_text(encoding="utf-8"))
    before = strings["common"]["card_show_map"]
    strings["common"]["card_show_map"] = "Show the live map"
    path.write_text(json.dumps(strings), encoding="utf-8")
    left = {name: len(texts) for name, texts in translations.missing(ROOT).items()}

    assert translations.main([], copy) == 0

    for language in ("es", "es-419", "fr"):
        written = json.loads(
            (copy / INTEGRATION / "translations" / f"{language}.json").read_text(
                encoding="utf-8"
            )
        )["common"]
        assert "card_show_map" not in written
        assert written["card_show_plans"]
    output = capsys.readouterr().out
    assert f"es.json: no longer used: {before!r}: 'Mostrar el mapa'" in output
    assert f"fr: {left['fr'] + 1} texts to translate" in output

    assert translations.main(["--missing"], copy) == 0
    assert "Show the live map" in json.loads(capsys.readouterr().out)["es"]


@pytest.mark.parametrize(
    ("language", "expected"),
    [("es", "Limpiar todo"), ("es-419", "Limpiar todo"), ("fr", "Tout nettoyer")],
)
@pytest.mark.usefixtures("enable_custom_integrations")
async def test_home_assistant_serves_the_language(
    hass: HomeAssistant, language: str, expected: str
) -> None:
    served = await async_get_translations(hass, language, "common", {DOMAIN})
    assert expected in served.values()
