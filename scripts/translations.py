"""Write Home Assistant's translation files from the ones people edit.

`translations/es.json` and `translations/fr.json` map each English text to its
translation. Where one English text needs two, the translation is an object:
the keys of `strings.json` that differ, and `*` for the rest.

Home Assistant wants a file per language with the keys of `strings.json`, so
this writes those. A text whose English changes loses its translation until
someone writes a new one, and Home Assistant shows the English meanwhile.

    uv run scripts/translations.py            # write the files
    uv run scripts/translations.py --missing  # list the texts to translate
"""

from __future__ import annotations

import argparse
import json
import re
from collections import Counter
from collections.abc import Iterator, Mapping
from pathlib import Path
from typing import Any

ROOT = Path(__file__).parents[1]
SOURCES = Path("translations")
INTEGRATION = Path("custom_components/matic_robot")
#: The files each source is written to. Home Assistant reads only the file with
#: the user's exact language, and lists Spanish twice.
LANGUAGES = {"es": ("es", "es-419"), "fr": ("fr",)}

#: What a translation keeps as it is: placeholders, code and link targets.
_FIXED = re.compile(r"\{[^{}]*\}|`[^`]*`|\]\([^)]*\)")
#: An apostrophe before a brace hides the placeholder from the message format.
_ESCAPE = re.compile(r"'[{}]")

type Strings = dict[str, Any]
type Translations = Mapping[str, str | dict[str, str]]


def _read(path: Path) -> Strings:
    content: Strings = json.loads(path.read_text(encoding="utf-8"))
    return content


def _text(content: Mapping[str, Any]) -> str:
    return json.dumps(content, ensure_ascii=False, indent=2) + "\n"


def texts(strings: Mapping[str, Any]) -> Iterator[str]:
    """Yield every English text."""
    for value in strings.values():
        if isinstance(value, dict):
            yield from texts(value)
        else:
            yield value


def translate(
    strings: Mapping[str, Any], translations: Translations, prefix: str = ""
) -> Strings:
    """Return `strings` in another language, without the texts it lacks."""
    result: Strings = {}
    for key, value in strings.items():
        path = f"{prefix}{key}"
        if isinstance(value, dict):
            if inner := translate(value, translations, f"{path}."):
                result[key] = inner
        elif value in translations:
            text = translations[value]
            result[key] = text if isinstance(text, str) else text.get(path, text["*"])
    return result


def problems(english: str, translation: str) -> list[str]:
    """Return what stops Home Assistant from showing a translation."""
    found = []
    if Counter(_FIXED.findall(english)) != Counter(_FIXED.findall(translation)):
        found.append("placeholders, code or links differ")
    if _ESCAPE.search(translation):
        found.append("use a curly apostrophe before a placeholder")
    if translation != translation.strip():
        found.append("space at an end")
    return found


def files(root: Path = ROOT) -> dict[Path, str]:
    """Return every file this script writes, with its content.

    A source keeps the order of `strings.json` and only texts it still has.
    """
    strings = _read(root / INTEGRATION / "strings.json")
    order = dict.fromkeys(texts(strings))
    result = {}
    for source, languages in LANGUAGES.items():
        path = SOURCES / f"{source}.json"
        translations = _read(root / path)
        result[path] = _text({t: translations[t] for t in order if t in translations})
        content = _text(translate(strings, translations))
        for language in languages:
            result[INTEGRATION / "translations" / f"{language}.json"] = content
    return result


def missing(root: Path = ROOT) -> dict[str, list[str]]:
    """Return the English texts each language lacks."""
    strings = _read(root / INTEGRATION / "strings.json")
    order = dict.fromkeys(texts(strings))
    return {
        source: [text for text in order if text not in translations]
        for source in LANGUAGES
        for translations in [_read(root / SOURCES / f"{source}.json")]
    }


def main(arguments: list[str] | None = None, root: Path = ROOT) -> int:
    """Write the files, or list what is left to translate."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--missing", action="store_true", help="list the texts to translate"
    )
    options = parser.parse_args(arguments)
    if options.missing:
        print(_text(missing(root)), end="")
        return 0
    for path, content in files(root).items():
        before = _read(root / path) if path.parent == SOURCES else {}
        (root / path).write_text(content, encoding="utf-8")
        for english in before.keys() - json.loads(content).keys():
            print(f"{path}: no longer used: {english!r}: {before[english]!r}")
    for source, left in missing(root).items():
        print(f"{source}: {len(left)} texts to translate")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
