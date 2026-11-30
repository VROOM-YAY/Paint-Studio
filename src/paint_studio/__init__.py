"""Paint Studio — easy drawing & image editor (desktop app for Windows, macOS and Linux).

The editor is a local HTML page shown in a native window (pywebview: WebView2 on Windows, WKWebView on macOS, WebKitGTK on Linux).
There is no web server, no account and nothing to sign in to: the page is opened
straight from disk, and the few things that need Python (saving files, fonts and
the background remover) are called through pywebview's native bridge
(``window.pywebview.api``).
"""

from __future__ import annotations

import base64
import ctypes
import json
import os
import sys
import threading
import time
from pathlib import Path
from typing import Any


def _resolve_paths() -> tuple[Path, Path]:
    """Return (web folder, app data folder)."""
    # The macOS and Linux launchers install the app read-only and point this at the user's folder.
    override = os.environ.get("PAINT_STUDIO_DATA", "").strip()
    if override and not getattr(sys, "frozen", False):
        return Path(__file__).resolve().parent / "web", Path(override)
    if getattr(sys, "frozen", False):
        exe_dir = Path(sys.executable).parent
        base = Path(getattr(sys, "_MEIPASS", exe_dir))
        web = base / "paint_studio" / "web"
        app_data = exe_dir / ".app_data"
        try:
            app_data.mkdir(parents=True, exist_ok=True)
        except Exception:
            app_data = Path(os.environ.get("LOCALAPPDATA", str(exe_dir))) / "PaintStudio"
        return web, app_data
    pkg = Path(__file__).resolve().parent
    return pkg / "web", pkg.parent.parent / ".app_data"


WEB_DIR, APP_DATA_DIR = _resolve_paths()
SETTINGS_FILE = APP_DATA_DIR / "settings.json"
RECENT_FILE = APP_DATA_DIR / "recent.json"
OPEN_INBOX = APP_DATA_DIR / "open_requests"
PROJECT_EXT = ".ctspaint"
ICON_FILE = WEB_DIR / "icon.ico"

# The start-up window (launcher/Splash.cs, like PowerPoint's) waits for this file and closes when it appears.
# Taken out of the environment right away so nothing the app starts later inherits it.
_SPLASH_SIGNAL = {"path": os.environ.pop("PAINT_STUDIO_SPLASH", "")}


def signal_splash(state: str) -> None:
    """Tell the start-up window Paint Studio is on screen ('ready'), gave the file to the window that
    was already open ('handed') or failed ('error'), so it can close. Only the first call counts."""
    path, _SPLASH_SIGNAL["path"] = _SPLASH_SIGNAL["path"], ""
    if path:
        try:
            Path(path).write_text(state, encoding="utf-8")
        except Exception:
            pass


# ---------------------------------------------------------------------------
# Settings (window size / fullscreen)
# ---------------------------------------------------------------------------
_DEFAULT_SETTINGS: dict[str, Any] = {"width": 1360, "height": 860, "fullscreen": False, "maximized": False}


MIN_WIDTH, MIN_HEIGHT = 960, 640


def load_settings() -> dict[str, Any]:
    merged = dict(_DEFAULT_SETTINGS)
    try:
        data = json.loads(SETTINGS_FILE.read_text(encoding="utf-8"))
        if isinstance(data, dict):
            merged.update(data)
    except Exception:
        pass
    # A window closed while minimized used to be saved as ~160 x 28 — never start that small
    try:
        if int(merged.get("width", 0)) < MIN_WIDTH or int(merged.get("height", 0)) < MIN_HEIGHT:
            merged["width"], merged["height"] = _DEFAULT_SETTINGS["width"], _DEFAULT_SETTINGS["height"]
    except Exception:
        merged["width"], merged["height"] = _DEFAULT_SETTINGS["width"], _DEFAULT_SETTINGS["height"]
    merged["fullscreen"] = bool(merged.get("fullscreen", False))
    return merged


_settings_lock = threading.Lock()


def save_settings(values: dict[str, Any]) -> None:
    with _settings_lock:
        current = load_settings()
        current.update(values)
        try:
            APP_DATA_DIR.mkdir(parents=True, exist_ok=True)
            tmp = SETTINGS_FILE.with_suffix(".tmp")
            tmp.write_text(json.dumps(current, indent=2), encoding="utf-8")
            tmp.replace(SETTINGS_FILE)
        except Exception:
            pass


# ---------------------------------------------------------------------------
# Window helpers (fullscreen, icon)
# ---------------------------------------------------------------------------
_fs_state = {"on": False}
_fs_lock = threading.Lock()


def _native(win: Any) -> Any:
    try:
        from webview.platforms.winforms import BrowserView

        return BrowserView.instances.get(win.uid)
    except Exception:
        return None


def is_fullscreen(win: Any) -> bool:
    inst = _native(win)
    if inst is not None and hasattr(inst, "is_fullscreen"):
        try:
            return bool(inst.is_fullscreen)
        except Exception:
            pass
    return _fs_state["on"]


def set_fullscreen(win: Any, on: bool) -> bool:
    """Switch the window in or out of fullscreen and remember it for the next start."""
    with _fs_lock:
        on = bool(on)
        if is_fullscreen(win) != on:
            win.toggle_fullscreen()
            _fs_state["on"] = on
            # winforms flips is_fullscreen on the UI thread; give it a moment
            for _ in range(20):
                if is_fullscreen(win) == on:
                    break
                time.sleep(0.025)
        save_settings({"fullscreen": on})
        return on


def apply_window_icon(win: Any) -> None:
    """pywebview only uses start(icon=...) on GTK / Qt, so set the Windows title-bar + taskbar icon here."""
    if sys.platform != "win32" or not ICON_FILE.is_file():
        return
    inst = _native(win)
    if inst is None:
        return

    def _set() -> None:
        try:
            from System.Drawing import Icon  # type: ignore[import-not-found]

            inst.Icon = Icon(str(ICON_FILE))
        except Exception:
            pass

    try:
        from .ui_scale import _run_on_ui_thread

        _run_on_ui_thread(inst, _set)
    except Exception:
        _set()


def _with_timeout(fn: Any, timeout: float, default: Any = None) -> Any:
    """Run ``fn`` but never wait longer than ``timeout`` seconds (closing must not hang)."""
    box: dict[str, Any] = {"v": default}

    def _run() -> None:
        try:
            box["v"] = fn()
        except Exception:
            pass

    t = threading.Thread(target=_run, daemon=True)
    t.start()
    t.join(timeout)
    return box["v"]


# ---------------------------------------------------------------------------
# Recent projects (the start screen's "Recent" / "Favorites" list, like PowerPoint)
# ---------------------------------------------------------------------------
_recent_lock = threading.Lock()
RECENT_MAX = 60


def _norm(path: str) -> str:
    return os.path.normcase(os.path.abspath(path))


def _recent_load() -> list[dict[str, Any]]:
    try:
        data = json.loads(RECENT_FILE.read_text(encoding="utf-8"))
        if isinstance(data, list):
            return [e for e in data if isinstance(e, dict) and isinstance(e.get("path"), str)]
    except Exception:
        pass
    return []


def _recent_store(items: list[dict[str, Any]]) -> None:
    try:
        APP_DATA_DIR.mkdir(parents=True, exist_ok=True)
        tmp = RECENT_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(items[:RECENT_MAX], indent=1), encoding="utf-8")
        tmp.replace(RECENT_FILE)
    except Exception:
        pass


def recent_add(path: str, thumb: str | None = None) -> None:
    """Put a project at the top of the Recent list (keeps its star and, if no new one is given, its picture)."""
    if not path:
        return
    path = os.path.abspath(path)
    key = _norm(path)
    with _recent_lock:
        items = _recent_load()
        old = next((e for e in items if _norm(e["path"]) == key), None)
        items = [e for e in items if _norm(e["path"]) != key]
        entry = {"path": path, "opened": time.time(), "favorite": bool(old and old.get("favorite"))}
        keep_thumb = thumb if thumb else (old or {}).get("thumb")
        if isinstance(keep_thumb, str) and keep_thumb.startswith("data:image/") and len(keep_thumb) < 200_000:
            entry["thumb"] = keep_thumb
        items.insert(0, entry)
        # never drop a starred project just because the list is long
        if len(items) > RECENT_MAX:
            favs = [e for e in items if e.get("favorite")]
            rest = [e for e in items if not e.get("favorite")]
            items = [e for e in items if e in favs or e in rest[: max(0, RECENT_MAX - len(favs))]]
        _recent_store(items)


def _folder_display(folder: Path) -> str:
    """'Downloads » paint-studio' style breadcrumb (relative to the user folder when possible)."""
    try:
        home = Path.home()
        rel = folder.relative_to(home)
        parts = list(rel.parts) or [home.name]
    except Exception:
        parts = [p for p in folder.parts if p not in ("\\", "/")]
        if parts and parts[0].endswith(("\\", ":")):
            parts[0] = parts[0].rstrip("\\")
    return " \u00bb ".join(parts)


def recent_entries() -> list[dict[str, Any]]:
    out = []
    for e in _recent_load():
        p = Path(e["path"])
        item = {
            "path": str(p),
            "name": p.stem,
            "file": p.name,
            "folder": str(p.parent),
            "where": _folder_display(p.parent),
            "opened": float(e.get("opened") or 0) * 1000,
            "favorite": bool(e.get("favorite")),
            "thumb": e.get("thumb") or "",
            "exists": False,
            "modified": 0,
            "size": 0,
        }
        try:
            st = p.stat()
            item.update(exists=p.is_file(), modified=st.st_mtime * 1000, size=st.st_size)
        except Exception:
            pass
        out.append(item)
    return out


def recent_update(path: str, **changes: Any) -> bool:
    key = _norm(path)
    with _recent_lock:
        items = _recent_load()
        hit = False
        for e in items:
            if _norm(e["path"]) == key:
                e.update(changes)
                hit = True
        if hit:
            _recent_store(items)
        return hit


def recent_remove(path: str) -> bool:
    key = _norm(path)
    with _recent_lock:
        items = _recent_load()
        keep = [e for e in items if _norm(e["path"]) != key]
        if len(keep) != len(items):
            _recent_store(keep)
            return True
        return False


# ---------------------------------------------------------------------------
# Double-clicking a .ctspaint file in Explorer opens it in Paint Studio
# ---------------------------------------------------------------------------
def _open_command() -> str:
    if getattr(sys, "frozen", False):
        return f'"{sys.executable}" "%1"'
    root = Path(__file__).resolve().parent.parent.parent
    # The start-up window as a real program: Windows then shows Paint Studio (not wscript) in
    # "Open with" and for the .ctspaint file type. Installed copies have it as "Paint Studio.exe".
    for exe in (root / "Paint Studio.exe", root / "launcher" / "PaintStudioLauncher.exe"):
        if exe.is_file():
            return f'"{exe}" "%1"'
    vbs = root / "Paint Studio.vbs"
    if vbs.is_file():
        wscript = Path(os.environ.get("WINDIR", r"C:\Windows")) / "System32" / "wscript.exe"
        return f'"{wscript}" "{vbs}" "%1"'
    exe = Path(sys.executable)
    pyw = exe.with_name("pythonw.exe")
    return f'"{pyw if pyw.is_file() else exe}" -m paint_studio "%1"'


def register_file_type() -> None:
    """Tell Windows (for this user only, no admin needed) that .ctspaint files open with Paint Studio."""
    if sys.platform != "win32":
        return
    try:
        import winreg

        prog = "PaintStudio.Project"
        want = {
            rf"Software\Classes\{PROJECT_EXT}": {"": prog, "Content Type": "application/x-ctspaint"},
            rf"Software\Classes\{PROJECT_EXT}\OpenWithProgids": {prog: ""},
            rf"Software\Classes\{prog}": {"": "Paint Studio project", "FriendlyTypeName": "Paint Studio project"},
            rf"Software\Classes\{prog}\DefaultIcon": {"": f'"{ICON_FILE}",0'},
            rf"Software\Classes\{prog}\shell": {"": "open"},
            rf"Software\Classes\{prog}\shell\open": {"": "Open with Paint Studio"},
            rf"Software\Classes\{prog}\shell\open\command": {"": _open_command()},
        }
        changed = False
        for key_path, values in want.items():
            with winreg.CreateKeyEx(winreg.HKEY_CURRENT_USER, key_path, 0, winreg.KEY_READ | winreg.KEY_WRITE) as k:
                for name, val in values.items():
                    try:
                        cur, _ = winreg.QueryValueEx(k, name)
                    except OSError:
                        cur = None
                    if cur != val:
                        winreg.SetValueEx(k, name, 0, winreg.REG_SZ, val)
                        changed = True
        if changed:
            ctypes.windll.shell32.SHChangeNotify(0x08000000, 0, None, None)  # SHCNE_ASSOCCHANGED: refresh icons
    except Exception as exc:  # never stop the app over this
        print(f"Could not register .ctspaint files: {exc}")


def _launch_file() -> str:
    """The project Windows asked us to open (double-click / Open with), if any."""
    for arg in sys.argv[1:]:
        if arg.startswith("-"):
            continue
        try:
            if os.path.isfile(arg):
                return os.path.abspath(arg)
        except Exception:
            pass
    return ""


_instance: dict[str, Any] = {"mutex": None, "launch": ""}


def _hand_to_running_app(path: str) -> bool:
    """If Paint Studio is already open, give it the file (like PowerPoint) and return True."""
    if sys.platform != "win32":
        return False
    try:
        k32 = ctypes.WinDLL("kernel32", use_last_error=True)
        k32.CreateMutexW.restype = ctypes.c_void_p
        handle = k32.CreateMutexW(None, False, "Local\\PaintStudio.DesktopApp.1")
        already = ctypes.get_last_error() == 183  # ERROR_ALREADY_EXISTS
        _instance["mutex"] = handle  # keep it alive for as long as this app runs
        if not already or not path:
            return False
        OPEN_INBOX.mkdir(parents=True, exist_ok=True)
        (OPEN_INBOX / f"{time.time_ns()}.txt").write_text(path, encoding="utf-8")
        user32 = ctypes.windll.user32
        hwnd = user32.FindWindowW(None, "Paint Studio")
        if hwnd:
            if user32.IsIconic(hwnd):
                user32.ShowWindow(hwnd, 9)  # SW_RESTORE
            user32.SetForegroundWindow(hwnd)
        return True
    except Exception:
        return False


def take_open_requests() -> list[str]:
    paths: list[str] = []
    if _instance["launch"]:
        paths.append(_instance["launch"])
        _instance["launch"] = ""
    try:
        if OPEN_INBOX.is_dir():
            for f in sorted(OPEN_INBOX.glob("*.txt")):
                try:
                    p = f.read_text(encoding="utf-8").strip()
                    fresh = time.time() - f.stat().st_mtime < 120
                    f.unlink()
                    if p and fresh and os.path.isfile(p):
                        paths.append(p)
                except Exception:
                    pass
    except Exception:
        pass
    return paths


# ---------------------------------------------------------------------------
# Native bridge (window.pywebview.api)
# ---------------------------------------------------------------------------
class PaintAPI:
    """Everything the page asks Python to do. Every method returns plain JSON-able data."""

    # ---- app settings ----
    def get_app_settings(self) -> dict[str, Any]:
        import webview

        settings = load_settings()
        on = is_fullscreen(webview.windows[0]) if webview.windows else bool(settings.get("fullscreen"))
        return {"fullscreen": on, "language": settings.get("language") or ""}

    def set_language(self, code: str) -> dict[str, Any]:
        """The language picked in Settings (the page does the translating; this just remembers it)."""
        code = str(code or "en").strip()[:16]
        save_settings({"language": code})
        return {"language": code}

    def set_fullscreen(self, on: bool) -> dict[str, Any]:
        import webview

        if not webview.windows:
            return {"error": "No window available"}
        try:
            return {"fullscreen": set_fullscreen(webview.windows[0], bool(on))}
        except Exception as exc:
            return {"error": str(exc)}

    def toggle_fullscreen(self) -> dict[str, Any]:
        import webview

        if not webview.windows:
            return {"error": "No window available"}
        win = webview.windows[0]
        try:
            return {"fullscreen": set_fullscreen(win, not is_fullscreen(win))}
        except Exception as exc:
            return {"error": str(exc)}

    def close_app(self) -> dict[str, Any]:
        """Close button for fullscreen (there is no title bar then). Goes through the normal close."""
        import webview

        if webview.windows:
            win = webview.windows[0]
            threading.Thread(target=lambda: _with_timeout(win.destroy, 5.0), daemon=True).start()
        return {"closing": True}

    # ---- saving pictures & projects ----
    def save_file(self, data: str, default_filename: str = "drawing.png", is_base64: bool = True) -> dict[str, Any]:
        """Native Save dialog. ``data`` is a data URL / base64 (pictures) or text (projects)."""
        try:
            import webview

            if not webview.windows:
                return {"saved": False, "error": "No window available"}
            win = webview.windows[0]
            ext = os.path.splitext(default_filename)[1]
            if ext:
                file_types = (f"{ext.lstrip('.').upper()} file (*{ext})", "All files (*.*)")
            else:
                file_types = ("All files (*.*)",)
            result = win.create_file_dialog(webview.FileDialog.SAVE, save_filename=default_filename, file_types=file_types)
            if not result:
                return {"saved": False, "cancelled": True}
            save_path = result[0] if isinstance(result, (list, tuple)) else str(result)
            if not save_path:
                return {"saved": False, "cancelled": True}
            # Windows can hand back "name." (trailing dot/space) which would become "name..ext"
            folder, name = os.path.split(save_path)
            save_path = os.path.join(folder, name.rstrip(". ") or "drawing")
            if ext and not save_path.lower().endswith(ext.lower()):
                save_path += ext
            if is_base64:
                header, _, payload = data.partition(",")
                raw = base64.b64decode(payload if payload else header)
            else:
                raw = data.encode("utf-8")
            Path(save_path).write_bytes(raw)
            return {"saved": True, "path": save_path, "filename": os.path.basename(save_path), "size": len(raw)}
        except Exception as exc:
            return {"saved": False, "error": str(exc)}

    # ---- projects: Open, Save (to the same file) and the Recent list ----
    def open_project_dialog(self, start_folder: str = "") -> dict[str, Any]:
        """Native Open dialog for .ctspaint projects. Only returns the path: the page reads it with read_file_chunk."""
        try:
            import webview

            if not webview.windows:
                return {"error": "No window available"}
            kw: dict[str, Any] = {}
            if start_folder and os.path.isdir(start_folder):
                kw["directory"] = start_folder
            result = webview.windows[0].create_file_dialog(
                webview.FileDialog.OPEN, allow_multiple=False,
                file_types=("Paint Studio project (*.ctspaint)", "All files (*.*)"), **kw,
            )
            if not result:
                return {"cancelled": True}
            path = result[0] if isinstance(result, (list, tuple)) else str(result)
            return self.file_info(path)
        except Exception as exc:
            return {"error": str(exc)}

    def file_info(self, path: str) -> dict[str, Any]:
        try:
            p = Path(path)
            if not p.is_file():
                return {"error": "missing", "path": str(p), "name": p.stem}
            return {"path": str(p.resolve()), "name": p.stem, "size": p.stat().st_size}
        except Exception as exc:
            return {"error": str(exc)}

    def read_file_chunk(self, path: str, offset: int = 0, length: int = 4 * 1024 * 1024) -> dict[str, Any]:
        """Big projects are read in pieces, so the bridge never has to carry one giant string."""
        try:
            with open(path, "rb") as fh:
                fh.seek(max(0, int(offset)))
                raw = fh.read(max(1, min(int(length), 16 * 1024 * 1024)))
            return {"data": base64.b64encode(raw).decode("ascii"), "n": len(raw)}
        except FileNotFoundError:
            return {"error": "missing"}
        except Exception as exc:
            return {"error": str(exc)}

    def save_project(self, data: str, default_filename: str = "drawing.ctspaint", path: str = "", thumb: str = "", ask: bool = False) -> dict[str, Any]:
        """Save straight back to ``path`` (like PowerPoint's Save), or ask where with the Save dialog (Save as;
        it opens in the folder of ``path``)."""
        try:
            target = ""
            if path and not ask and os.path.isdir(os.path.dirname(os.path.abspath(path))):
                target = os.path.abspath(path)
            else:
                import webview

                if not webview.windows:
                    return {"saved": False, "error": "No window available"}
                kw: dict[str, Any] = {}
                folder = os.path.dirname(path) if path else ""
                if folder and os.path.isdir(folder):
                    kw["directory"] = folder
                result = webview.windows[0].create_file_dialog(
                    webview.FileDialog.SAVE, save_filename=default_filename,
                    file_types=("Paint Studio project (*.ctspaint)", "All files (*.*)"), **kw,
                )
                if not result:
                    return {"saved": False, "cancelled": True}
                target = result[0] if isinstance(result, (list, tuple)) else str(result)
                if not target:
                    return {"saved": False, "cancelled": True}
                folder, name = os.path.split(target)
                target = os.path.join(folder, name.rstrip(". ") or "drawing")
                if not target.lower().endswith(PROJECT_EXT):
                    target += PROJECT_EXT
            raw = data.encode("utf-8")
            tmp = target + ".saving"
            Path(tmp).write_bytes(raw)
            os.replace(tmp, target)  # never leaves a half-written project behind
            recent_add(target, thumb or None)
            return {"saved": True, "path": target, "filename": os.path.basename(target), "name": Path(target).stem, "size": len(raw)}
        except Exception as exc:
            return {"saved": False, "error": str(exc)}

    def recent_list(self) -> dict[str, Any]:
        try:
            return {"items": recent_entries()}
        except Exception as exc:
            return {"items": [], "error": str(exc)}

    def recent_opened(self, path: str, thumb: str = "") -> dict[str, Any]:
        recent_add(path, thumb or None)
        return {"ok": True}

    def recent_set_favorite(self, path: str, on: bool) -> dict[str, Any]:
        return {"ok": recent_update(path, favorite=bool(on))}

    def recent_remove(self, path: str) -> dict[str, Any]:
        return {"ok": recent_remove(path)}

    def show_in_folder(self, path: str) -> dict[str, Any]:
        try:
            if sys.platform == "win32":
                import subprocess

                if os.path.isfile(path):
                    subprocess.Popen(["explorer", "/select,", os.path.normpath(path)])
                else:
                    folder = os.path.dirname(path)
                    if not os.path.isdir(folder):
                        return {"error": "That folder doesn't exist any more"}
                    os.startfile(folder)  # type: ignore[attr-defined]
            else:
                import subprocess

                folder = path if os.path.isdir(path) else os.path.dirname(path)
                if not os.path.isdir(folder):
                    return {"error": "That folder doesn't exist any more"}
                if sys.platform == "darwin":
                    subprocess.Popen(["open", "-R", path] if os.path.isfile(path) else ["open", folder])
                else:
                    subprocess.Popen(["xdg-open", folder])
            return {"ok": True}
        except Exception as exc:
            return {"error": str(exc)}

    def take_open_requests(self) -> dict[str, Any]:
        """Projects double-clicked in Explorer (when starting, or while the app is already open)."""
        return {"paths": take_open_requests()}

    # ---- fonts ----
    def fonts_list(self) -> dict[str, Any]:
        from . import fonts

        try:
            return fonts.list_fonts()
        except Exception as exc:
            return {"error": str(exc), "catalog": [], "installed": [], "system": []}

    def font_data(self, file_name: str) -> dict[str, Any]:
        from . import fonts

        p = fonts.font_file_path(file_name)
        if p is None:
            return {"error": "Font not found"}
        return {"data": base64.b64encode(p.read_bytes()).decode("ascii")}

    def fonts_download(self, family: str) -> dict[str, Any]:
        from . import fonts

        try:
            return fonts.download_font(family)
        except Exception as exc:
            return {"error": str(exc)}

    def fonts_upload(self, filename: str, b64_data: str) -> dict[str, Any]:
        from . import fonts

        try:
            return fonts.add_user_font(filename, base64.b64decode(b64_data or ""))
        except Exception as exc:
            return {"error": str(exc)}

    def fonts_remove(self, family: str) -> dict[str, Any]:
        from . import fonts

        return {"removed": fonts.remove_user_font(family)}

    # ---- background remover (fully offline) ----
    def remove_background(self, image_b64: str, mode: str = "smart", tolerance: float = 38.0, hint_b64: str = "") -> dict[str, Any]:
        try:
            image_bytes = base64.b64decode(image_b64 or "")
        except Exception:
            return {"error": "Could not read the layer image."}
        if not image_bytes:
            return {"error": "The layer is empty."}
        hint_bytes = None
        if hint_b64:
            try:
                hint_bytes = base64.b64decode(hint_b64)
            except Exception:
                hint_bytes = None
        try:
            from .engine import bg_remover

            return bg_remover.process_image(
                image_bytes, tolerance=float(tolerance), mode=str(mode), force=False,
                custom_hex=None, hint_bytes=hint_bytes, full_res=True,
            )
        except Exception as exc:
            return {"error": f"Could not process the image: {exc}"}


# ---------------------------------------------------------------------------
# App start
# ---------------------------------------------------------------------------
def _set_windows_app_id() -> None:
    if sys.platform == "win32":
        try:
            ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID("PaintStudio.DesktopApp.1")
        except Exception:
            pass


def _browser_args() -> None:
    args = ["--disable-features=ElasticOverscroll", "--disable-background-networking"]
    existing = os.environ.get("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", "").strip()
    if existing:
        args.append(existing)
    os.environ["WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"] = " ".join(args)


def _show_crash(exc: BaseException) -> None:
    """pythonw has no console, so a start-up error would otherwise vanish without a trace."""
    import traceback

    text = "".join(traceback.format_exception(type(exc), exc, exc.__traceback__))
    log = APP_DATA_DIR / "error.log"
    try:
        APP_DATA_DIR.mkdir(parents=True, exist_ok=True)
        log.write_text(text, encoding="utf-8")
    except Exception:
        pass
    try:
        sys.stderr.write(text)
    except Exception:
        pass
    signal_splash("error")  # close the start-up window so the message below is seen
    tip = "\n\nTip: run run.bat to repair the app." if sys.platform == "win32" else ""
    _alert(f"Paint Studio could not start.\n\n{exc}\n\nDetails were saved to:\n{log}{tip}")


# ---------------------------------------------------------------------------
# WebView2 Runtime check (the editor window is drawn by Microsoft Edge WebView2)
# ---------------------------------------------------------------------------
WEBVIEW2_DOWNLOAD_URL = "https://developer.microsoft.com/microsoft-edge/webview2/"
FROM_SETUP_ENV = "PAINT_STUDIO_FROM_SETUP"  # set by the installer when it opens Paint Studio at the end
_WEBVIEW2_CLIENT = r"Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"


def has_webview2() -> bool:
    """True when the WebView2 Runtime is installed (Microsoft's documented registry check)."""
    if sys.platform != "win32":
        return True
    try:
        import winreg
    except ImportError:
        return True
    places = [
        (winreg.HKEY_LOCAL_MACHINE, "SOFTWARE\\WOW6432Node\\" + _WEBVIEW2_CLIENT),
        (winreg.HKEY_LOCAL_MACHINE, "SOFTWARE\\" + _WEBVIEW2_CLIENT),
        (winreg.HKEY_CURRENT_USER, "Software\\" + _WEBVIEW2_CLIENT),
    ]
    for hive, key in places:
        try:
            with winreg.OpenKey(hive, key) as k:
                version, _ = winreg.QueryValueEx(k, "pv")
            if str(version).strip() not in ("", "0.0.0.0"):
                return True
        except OSError:
            continue
    return False


def _ask_for_webview2() -> None:
    """Explain that WebView2 is missing and offer to open Microsoft's download page (same prompt as FloraLeaf)."""
    signal_splash("error")  # close the start-up window so the message is seen
    if os.environ.get(FROM_SETUP_ENV) == "1":
        return  # opened by the installer's "open when done": the prompt shows when the user opens Paint Studio
    text = (
        "Paint Studio needs the Microsoft Edge WebView2 Runtime, which is part of Windows 11 "
        "and most Windows 10 PCs, but is missing here.\n\n"
        "Open the download page now?"
    )
    if _ask_yes_no(text):
        _open_url(WEBVIEW2_DOWNLOAD_URL)


# ---------------------------------------------------------------------------
# WebKitGTK: on Linux the editor window is drawn by it (through the system's PyGObject). The .deb
# and .rpm depend on it, but it can still be missing, so check first and say so: the Linux variant
# of the WebView2 prompt. macOS always has WKWebView and needs no check.
# ---------------------------------------------------------------------------
WEBKITGTK_DOWNLOAD_URL = "https://webkitgtk.org/"


def has_webkitgtk() -> bool:
    """True when GTK 3 and WebKitGTK (4.1 or 4.0) can be loaded through PyGObject."""
    if sys.platform != "linux":
        return True
    if os.environ.get("PAINT_STUDIO_FAKE_NO_WEBKITGTK") == "1":  # for trying out the message below
        return False
    try:
        import gi

        gi.require_version("Gtk", "3.0")
        for version in ("4.1", "4.0"):
            try:
                gi.require_version("WebKit2", version)
                break
            except ValueError:
                continue
        else:
            return False
        from gi.repository import Gtk, WebKit2  # noqa: F401

        return True
    except Exception:
        return False


def _linux_install_hint() -> str:
    """The command that installs WebKitGTK on this distro family, or "" when unknown."""
    try:
        info = Path("/etc/os-release").read_text(encoding="utf-8")
    except Exception:
        return ""
    ids = set(" ".join(
        line.split("=", 1)[1].strip().strip('"') for line in info.splitlines() if line.startswith(("ID=", "ID_LIKE="))
    ).split())
    if {"debian", "ubuntu"} & ids:
        return "sudo apt install gir1.2-webkit2-4.1 python3-gi"
    if {"fedora", "rhel", "centos"} & ids:
        return "sudo dnf install webkit2gtk4.1 python3-gobject"
    if "arch" in ids:
        return "sudo pacman -S webkit2gtk-4.1 python-gobject"
    if {"suse", "opensuse"} & ids:
        return "sudo zypper install typelib-1_0-WebKit2-4_1 python3-gobject"
    return ""


def _ask_for_webkitgtk() -> None:
    """Explain that WebKitGTK is missing and offer its download page (the Linux variant of the WebView2 prompt)."""
    text = "Paint Studio needs WebKitGTK, which is part of most Linux desktops, but is missing here."
    hint = _linux_install_hint()
    if hint:
        text += f"\n\nYou can also install it with:\n{hint}"
    text += "\n\nOpen the download page now?"
    if _ask_yes_no(text):
        _open_url(WEBKITGTK_DOWNLOAD_URL)


# ---------------------------------------------------------------------------
# Small native message boxes for every system (no window library needed)
# ---------------------------------------------------------------------------
def _ask_yes_no(text: str) -> bool:
    """A Yes/No warning box. False when no box could be shown."""
    import shutil
    import subprocess

    if sys.platform == "win32":
        try:
            return ctypes.windll.user32.MessageBoxW(None, text, "Paint Studio", 0x04 | 0x30) == 6  # Yes/No + warning icon
        except Exception:
            return False
    if sys.platform == "darwin":
        script = (
            f'display alert "Paint Studio" message {json.dumps(text)} as warning '
            'buttons {"No", "Yes"} default button "Yes"'
        )
        try:
            return "Yes" in subprocess.run(["osascript", "-e", script], capture_output=True, text=True, timeout=600).stdout
        except Exception:
            return False
    for cmd in (
        ["zenity", "--question", "--title=Paint Studio", "--icon-name=dialog-warning", "--width=420", f"--text={text}"],
        ["kdialog", "--title", "Paint Studio", "--warningyesno", text],
    ):
        if shutil.which(cmd[0]):
            try:
                return subprocess.run(cmd, timeout=600).returncode == 0
            except Exception:
                continue
    print(text)
    return False


def _alert(text: str) -> None:
    """An error box with an OK button."""
    import shutil
    import subprocess

    if sys.platform == "win32":
        try:
            ctypes.windll.user32.MessageBoxW(None, text, "Paint Studio", 0x10)
        except Exception:
            pass
        return
    if sys.platform == "darwin":
        cmds = [["osascript", "-e", f'display alert "Paint Studio" message {json.dumps(text)} as critical']]
    else:
        cmds = [
            ["zenity", "--error", "--title=Paint Studio", "--width=420", f"--text={text}"],
            ["kdialog", "--title", "Paint Studio", "--error", text],
        ]
    for cmd in cmds:
        if shutil.which(cmd[0]):
            try:
                subprocess.run(cmd, timeout=600)
                return
            except Exception:
                continue


def _open_url(url: str) -> None:
    import subprocess

    try:
        if sys.platform == "win32":
            os.startfile(url)  # type: ignore[attr-defined]
        elif sys.platform == "darwin":
            subprocess.Popen(["open", url])
        else:
            subprocess.Popen(["xdg-open", url])
    except Exception:
        import webbrowser

        webbrowser.open(url)


def _set_mac_app_identity() -> None:
    """Paint Studio.app starts its own Python, so macOS would show "python3.11" in the menu bar and a
    generic Dock icon. Give both Paint Studio's name and icon before the window opens."""
    if sys.platform != "darwin":
        return
    try:
        from AppKit import NSApplication, NSImage  # type: ignore[import-not-found]
        from Foundation import NSBundle  # type: ignore[import-not-found]

        info = NSBundle.mainBundle().infoDictionary()
        if info is not None:
            info["CFBundleName"] = "Paint Studio"
        image = NSImage.alloc().initWithContentsOfFile_(str(WEB_DIR / "icon.png"))
        if image is not None:
            NSApplication.sharedApplication().setApplicationIconImage_(image)
    except Exception:
        pass


def _clear_stale_web_cache() -> None:
    """After an update, make the window load the new editor files.

    WebView2 keeps its own cached copy of paint.js, i18n/*.js and the CSS, so after an update it could
    keep showing the old editor. When any editor file changed since the last start, its caches are emptied.
    Saved settings and the drawing backup (Local Storage / IndexedDB) are left alone.
    """
    import hashlib
    import shutil

    try:
        h = hashlib.sha1()
        for p in sorted(WEB_DIR.rglob("*")):
            if p.is_file() and p.suffix.lower() in (".js", ".css", ".html"):
                st = p.stat()
                h.update(f"{p.relative_to(WEB_DIR).as_posix()}|{st.st_size}|{int(st.st_mtime)}\n".encode())
        stamp = h.hexdigest()
        stamp_file = APP_DATA_DIR / "web_version.txt"
        old = stamp_file.read_text(encoding="utf-8").strip() if stamp_file.exists() else ""
        if old == stamp:
            return
        profile = APP_DATA_DIR / "webview" / "EBWebView" / "Default"
        for name in ("Cache", "Code Cache", "GPUCache", "Service Worker"):
            shutil.rmtree(profile / name, ignore_errors=True)
        stamp_file.write_text(stamp, encoding="utf-8")
    except Exception as exc:  # never stop the app from starting
        print(f"Could not check the web cache: {exc}")


def main() -> None:
    if not has_webview2():
        _ask_for_webview2()
        sys.exit(1)
    if not has_webkitgtk():
        _ask_for_webkitgtk()
        sys.exit(1)
    try:
        _run_app()
    except SystemExit:
        raise
    except BaseException as exc:  # noqa: BLE001 - show every start-up failure
        _show_crash(exc)
        sys.exit(1)


def _run_app() -> None:
    import webview

    APP_DATA_DIR.mkdir(parents=True, exist_ok=True)
    launch = _launch_file()
    if _hand_to_running_app(launch):
        signal_splash("handed")
        return  # the open Paint Studio window shows the project
    _instance["launch"] = launch
    _set_windows_app_id()
    _set_mac_app_identity()
    _browser_args()
    threading.Thread(target=register_file_type, name="PaintStudioFileType", daemon=True).start()
    settings = load_settings()
    _fs_state["on"] = bool(settings.get("fullscreen", False))
    _clear_stale_web_cache()

    win = webview.create_window(
        title="Paint Studio",
        url=str((WEB_DIR / "index.html").resolve()),  # absolute path + http_server=False -> opened from disk, no server
        js_api=PaintAPI(),
        width=int(settings.get("width", 1360)),
        height=int(settings.get("height", 860)),
        min_size=(MIN_WIDTH, MIN_HEIGHT),
        background_color="#313338",
        text_select=True,
        fullscreen=bool(settings.get("fullscreen", False)),
        maximized=True,  # always opens maximized; width/height above are what Restore goes back to
    )

    def _on_shown() -> None:
        apply_window_icon(win)

    def _on_loaded() -> None:
        signal_splash("ready")  # the editor is on screen: the start-up window can go
        apply_window_icon(win)
        try:
            from . import ui_scale

            ui_scale.install(win)
        except Exception as exc:
            print(f"UI scaling unavailable: {exc}")

    close_state = {"can_close": False, "busy": False}

    def _remember_window() -> None:
        values: dict[str, Any] = {"fullscreen": is_fullscreen(win)}
        minimized = False
        inst = _native(win)
        if inst is not None:
            try:
                win_state = str(getattr(inst, "WindowState", ""))
                values["maximized"] = "Maximized" in win_state
                minimized = "Minimized" in win_state
            except Exception:
                pass
        if not values.get("fullscreen") and not values.get("maximized") and not minimized:
            try:
                w, h = int(win.width), int(win.height)
                if w >= MIN_WIDTH and h >= MIN_HEIGHT:
                    values["width"], values["height"] = w, h
            except Exception:
                pass
        save_settings(values)

    def _backup_drawing() -> None:
        # Keep the open drawing as "Continue your last drawing" (waits at most a few seconds)
        win.evaluate_js("window.__psBackupDone = false; window.psBeforeClose ? window.psBeforeClose() : (window.__psBackupDone = true); true")
        deadline = time.monotonic() + 6.0
        while time.monotonic() < deadline:
            if _with_timeout(lambda: win.evaluate_js("!!window.__psBackupDone"), 2.0, False):
                break
            time.sleep(0.1)

    def _finish_and_close() -> None:
        # Runs off the UI thread (the close was paused). Every step has a time limit, and
        # the window is always closed at the end, whatever happened before.
        try:
            _with_timeout(_remember_window, 3.0)
            _with_timeout(_backup_drawing, 8.0)
        finally:
            close_state["can_close"] = True
            _with_timeout(win.destroy, 5.0)
            # Last resort: if the window is somehow still open, end the process
            time.sleep(3.0)
            os._exit(0)

    def _on_closing() -> bool | None:
        if close_state["can_close"]:
            return None
        if not close_state["busy"]:
            close_state["busy"] = True
            threading.Thread(target=_finish_and_close, name="PaintStudioClose", daemon=True).start()
        return False  # pause closing until the backup is written

    win.events.shown += _on_shown
    win.events.loaded += _on_loaded
    win.events.closing += _on_closing

    # WebView2 on Windows, WebKitGTK on Linux (checked in main), WKWebView on macOS
    gui = {"win32": "edgechromium", "linux": "gtk"}.get(sys.platform)
    icon = ICON_FILE if sys.platform == "win32" else WEB_DIR / "icon.png"
    webview.start(
        gui=gui,
        http_server=False,  # local file, no built-in web server
        private_mode=False,  # keep the drawing backup + settings between sessions
        storage_path=str(APP_DATA_DIR / "webview"),
        icon=str(icon) if icon.is_file() else None,
        debug=False,
    )
    # The window is gone: end right away so no leftover thread keeps the process alive
    os._exit(0)
