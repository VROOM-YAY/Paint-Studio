"""Font library for Paint Studio.

Three kinds of fonts:
* Free thumbnail fonts (Google Fonts, SIL Open Font License). Downloaded once on
  first use into ``.app_data/fonts`` — after that they work fully offline.
* Every font installed on this PC (read from the Windows font registry).
* Font files the user adds (.ttf / .otf / .woff / .woff2), copied into the app.
"""

from __future__ import annotations

import json
import re
import threading
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

# Popular, free fonts that look great on Roblox thumbnails & icons
CATALOG: list[dict[str, str]] = [
    {"family": "Luckiest Guy", "style": "Cartoon"},
    {"family": "Bangers", "style": "Comic"},
    {"family": "Lilita One", "style": "Bold & round"},
    {"family": "Titan One", "style": "Bold & round"},
    {"family": "Fredoka", "style": "Round"},
    {"family": "Chewy", "style": "Cartoon"},
    {"family": "Bungee", "style": "Blocky"},
    {"family": "Russo One", "style": "Gaming"},
    {"family": "Black Ops One", "style": "Military"},
    {"family": "Bebas Neue", "style": "Tall headline"},
    {"family": "Anton", "style": "Tall headline"},
    {"family": "Passion One", "style": "Heavy"},
    {"family": "Changa One", "style": "Heavy"},
    {"family": "Righteous", "style": "Retro"},
    {"family": "Audiowide", "style": "Sci-fi"},
    {"family": "Orbitron", "style": "Sci-fi"},
    {"family": "Press Start 2P", "style": "Pixel"},
    {"family": "Silkscreen", "style": "Pixel"},
    {"family": "Rubik Mono One", "style": "Wide"},
    {"family": "Creepster", "style": "Horror"},
    {"family": "Nosifer", "style": "Horror"},
    {"family": "Permanent Marker", "style": "Hand-drawn"},
    {"family": "Comic Neue", "style": "Hand-drawn"},
    {"family": "Baloo 2", "style": "Friendly"},
    {"family": "Montserrat", "style": "Clean"},
    {"family": "Poppins", "style": "Clean"},
    {"family": "Nunito", "style": "Clean"},
]
_CATALOG_NAMES = {c["family"].lower(): c["family"] for c in CATALOG}
_FONT_EXTS = {".ttf", ".otf", ".woff", ".woff2"}
_lock = threading.Lock()
_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"


def _app_data_dir() -> Path:
    from paint_studio import APP_DATA_DIR

    return Path(APP_DATA_DIR)


def fonts_dir() -> Path:
    d = _app_data_dir() / "fonts"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _index_path() -> Path:
    return fonts_dir() / "fonts.json"


def _load_index() -> dict[str, Any]:
    try:
        data = json.loads(_index_path().read_text(encoding="utf-8"))
        if isinstance(data, dict) and isinstance(data.get("fonts"), list):
            return data
    except Exception:
        pass
    return {"fonts": []}


def _save_index(idx: dict[str, Any]) -> None:
    tmp = _index_path().with_suffix(".tmp")
    tmp.write_text(json.dumps(idx, indent=2), encoding="utf-8")
    tmp.replace(_index_path())


def _safe_file_stem(name: str) -> str:
    return re.sub(r"[^A-Za-z0-9_-]+", "_", name).strip("_")[:60] or "font"


def installed_fonts() -> list[dict[str, str]]:
    idx = _load_index()
    out = []
    for f in idx["fonts"]:
        if (fonts_dir() / f.get("file", "")).is_file():
            out.append({"family": f["family"], "file": f["file"], "source": f.get("source", "user")})
    return out


# ---------------------------------------------------------------------------
# Fonts installed on the PC
# ---------------------------------------------------------------------------
_STYLE_WORDS = {
    "bold", "italic", "oblique", "regular", "light", "semibold", "semilight", "medium", "thin",
    "extralight", "ultralight", "demibold", "extrabold", "ultrabold", "condensed", "cond", "book",
    "normal", "roman", "bd", "it", "bi", "ital",
}
_system_cache: list[str] | None = None


def _clean_family(name: str) -> list[str]:
    name = re.sub(r"\s*\((TrueType|OpenType|All res|VGA res|[^)]*)\)\s*$", "", name, flags=re.I).strip()
    fams = []
    for part in name.split(" & "):
        words = part.strip().split()
        while len(words) > 1 and words[-1].lower().strip(",") in _STYLE_WORDS:
            words.pop()
        fam = " ".join(words).strip(" ,")
        if fam and not fam.startswith("@"):
            fams.append(fam)
    return fams


def system_fonts() -> list[str]:
    global _system_cache
    if _system_cache is not None:
        return _system_cache
    names: set[str] = set()
    try:
        import winreg  # Windows only

        for root in (winreg.HKEY_LOCAL_MACHINE, winreg.HKEY_CURRENT_USER):
            try:
                key = winreg.OpenKey(root, r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Fonts")
            except OSError:
                continue
            i = 0
            while True:
                try:
                    value_name, _, _ = winreg.EnumValue(key, i)
                except OSError:
                    break
                i += 1
                for fam in _clean_family(value_name):
                    names.add(fam)
            winreg.CloseKey(key)
    except Exception:
        # macOS / Linux (no registry): look at the usual font folders
        home = Path.home()
        for folder in (
            Path("C:/Windows/Fonts"),
            Path("/System/Library/Fonts"), Path("/Library/Fonts"), home / "Library" / "Fonts",  # macOS
            Path("/usr/share/fonts"), Path("/usr/local/share/fonts"), home / ".local" / "share" / "fonts", home / ".fonts",  # Linux
        ):
            if folder.is_dir():
                for fp in list(folder.rglob("*"))[:3000]:
                    if fp.suffix.lower() in (".ttf", ".otf", ".ttc"):
                        for fam in _clean_family(fp.stem.replace("-", " ").replace("_", " ")):
                            names.add(fam)
    skip = {"marlett", "symbol"}
    _system_cache = sorted((n for n in names if n.lower() not in skip), key=str.lower)
    return _system_cache


def list_fonts() -> dict[str, Any]:
    inst = installed_fonts()
    have = {f["family"].lower() for f in inst}
    catalog = [{**c, "installed": c["family"].lower() in have} for c in CATALOG]
    return {"catalog": catalog, "installed": inst, "system": system_fonts()}


# ---------------------------------------------------------------------------
# Download free fonts (Google Fonts, OFL)
# ---------------------------------------------------------------------------
def _http_get(url: str, timeout: float = 20.0) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": _UA})
    with urllib.request.urlopen(req, timeout=timeout) as resp:  # noqa: S310 - fixed https hosts
        return resp.read()


def download_font(family: str) -> dict[str, str]:
    fam = _CATALOG_NAMES.get(str(family).strip().lower())
    if not fam:
        raise ValueError("That font is not in the free font list.")
    for f in installed_fonts():
        if f["family"].lower() == fam.lower():
            return f
    css_url = "https://fonts.googleapis.com/css2?" + urllib.parse.urlencode({"family": fam, "display": "swap"})
    try:
        css = _http_get(css_url).decode("utf-8", "replace")
    except Exception as exc:
        raise ConnectionError("Couldn't download the font. Connect to the internet once — after that it works offline.") from exc
    # Prefer the "latin" block (covers English + most symbols)
    blocks = re.findall(r"/\*\s*([\w-]+)\s*\*/\s*@font-face\s*{([^}]*)}", css)
    body = next((b for name, b in blocks if name == "latin"), None)
    if body is None:
        m = re.search(r"@font-face\s*{([^}]*)}", css)
        body = m.group(1) if m else ""
    m = re.search(r"url\((https://fonts\.gstatic\.com/[^)]+)\)", body)
    if not m:
        raise ValueError("Font file not found on Google Fonts.")
    data = _http_get(m.group(1))
    ext = ".woff2" if m.group(1).endswith(".woff2") else (".woff" if m.group(1).endswith(".woff") else ".ttf")
    file_name = _safe_file_stem(fam) + ext
    with _lock:
        (fonts_dir() / file_name).write_bytes(data)
        idx = _load_index()
        idx["fonts"] = [f for f in idx["fonts"] if f.get("family", "").lower() != fam.lower()]
        idx["fonts"].append({"family": fam, "file": file_name, "source": "free"})
        _save_index(idx)
    return {"family": fam, "file": file_name, "source": "free"}


# ---------------------------------------------------------------------------
# User font files
# ---------------------------------------------------------------------------
def _family_from_file(path: Path, fallback: str) -> str:
    try:
        from PIL import ImageFont

        fam, _style = ImageFont.truetype(str(path), 12).getname()
        if fam:
            return str(fam).strip()
    except Exception:
        pass
    return re.sub(r"[-_]+", " ", fallback).strip() or "My Font"


def add_user_font(filename: str, data: bytes) -> dict[str, str]:
    ext = Path(filename).suffix.lower()
    if ext not in _FONT_EXTS:
        raise ValueError("Please choose a .ttf, .otf, .woff or .woff2 font file.")
    if not data or len(data) > 30 * 1024 * 1024:
        raise ValueError("That font file is empty or too big.")
    stem = _safe_file_stem(Path(filename).stem)
    with _lock:
        target = fonts_dir() / (stem + ext)
        n = 2
        while target.exists():
            target = fonts_dir() / f"{stem}_{n}{ext}"
            n += 1
        target.write_bytes(data)
        fam = _family_from_file(target, Path(filename).stem)
        idx = _load_index()
        # same family added again: replace the old file
        for f in [f for f in idx["fonts"] if f.get("family", "").lower() == fam.lower()]:
            try:
                (fonts_dir() / f["file"]).unlink(missing_ok=True)
            except Exception:
                pass
        idx["fonts"] = [f for f in idx["fonts"] if f.get("family", "").lower() != fam.lower()]
        idx["fonts"].append({"family": fam, "file": target.name, "source": "user"})
        _save_index(idx)
    return {"family": fam, "file": target.name, "source": "user"}


def remove_user_font(family: str) -> bool:
    with _lock:
        idx = _load_index()
        keep, removed = [], False
        for f in idx["fonts"]:
            if f.get("family", "").lower() == str(family).lower():
                try:
                    (fonts_dir() / f["file"]).unlink(missing_ok=True)
                except Exception:
                    pass
                removed = True
            else:
                keep.append(f)
        idx["fonts"] = keep
        _save_index(idx)
    return removed


def font_file_path(file_name: str) -> Path | None:
    name = Path(str(file_name)).name  # no folders allowed
    if Path(name).suffix.lower() not in _FONT_EXTS:
        return None
    p = fonts_dir() / name
    return p if p.is_file() else None
