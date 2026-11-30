"""Resolution-independent UI scaling for the Paint Studio window.

The whole UI is designed for a reference screen of 1536 x 864 logical pixels
(a 1920 x 1080 monitor at Windows' 125 % scaling). On any other monitor the
WebView2 page zoom is set so the UI keeps the same proportions of the screen:

  * 1366 x 768 @ 100 %  -> ~0.89x
  * 1920 x 1080 @ 100 % -> 1.25x
  * 2560 x 1440 @ 100 % -> 1.67x
  * 3840 x 2160 @ 150 % -> 1.67x

Using WebView2's native ZoomFactor (the same thing as Ctrl +/- in Edge) means
every layout reflows correctly; nothing in the HTML/CSS has to change.

If the window is made smaller than the design minimum, the zoom is reduced a
bit more so the UI still fits. The browser's own Ctrl + mouse wheel page zoom is
turned off (Ctrl + wheel zooms the canvas in Paint Studio instead). An optional
"ui_scale" value in settings.json multiplies the automatic zoom.
"""

from __future__ import annotations

import ctypes
import threading
from typing import Any

# Design reference (logical / DIP pixels).
REF_SCREEN_W = 1536
REF_SCREEN_H = 864
# Smallest window (logical px at zoom 1.0) the layout is designed to fit in.
MIN_LAYOUT_W = 960
MIN_LAYOUT_H = 600

MIN_ZOOM = 0.6
MAX_ZOOM = 3.0
MIN_USER_SCALE = 0.5
MAX_USER_SCALE = 2.0

_lock = threading.Lock()
_state: dict[str, Any] = {"auto": 1.0, "user": 1.0, "applied": None, "hooked": False}


def _clamp(value: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, value))


def _load_user_scale() -> float:
    try:
        from paint_studio import load_settings

        return _clamp(float(load_settings().get("ui_scale", 1.0)), MIN_USER_SCALE, MAX_USER_SCALE)
    except Exception:
        return 1.0


class _RECT(ctypes.Structure):
    _fields_ = [("left", ctypes.c_long), ("top", ctypes.c_long), ("right", ctypes.c_long), ("bottom", ctypes.c_long)]


class _MONITORINFO(ctypes.Structure):
    _fields_ = [("cbSize", ctypes.c_ulong), ("rcMonitor", _RECT), ("rcWork", _RECT), ("dwFlags", ctypes.c_ulong)]


def _window_metrics(hwnd: int) -> dict[str, float] | None:
    """Return monitor and client sizes in logical (DPI-independent) pixels."""
    try:
        user32 = ctypes.windll.user32
        user32.MonitorFromWindow.restype = ctypes.c_void_p
        user32.MonitorFromWindow.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
        user32.GetMonitorInfoW.argtypes = [ctypes.c_void_p, ctypes.POINTER(_MONITORINFO)]
        user32.GetClientRect.argtypes = [ctypes.c_void_p, ctypes.POINTER(_RECT)]

        dpi = 96
        try:
            user32.GetDpiForWindow.argtypes = [ctypes.c_void_p]
            dpi = int(user32.GetDpiForWindow(ctypes.c_void_p(hwnd))) or 96
        except Exception:
            pass
        dpi_scale = dpi / 96.0

        monitor = user32.MonitorFromWindow(ctypes.c_void_p(hwnd), 2)  # MONITOR_DEFAULTTONEAREST
        info = _MONITORINFO()
        info.cbSize = ctypes.sizeof(_MONITORINFO)
        if not monitor or not user32.GetMonitorInfoW(monitor, ctypes.byref(info)):
            return None
        mon_w = (info.rcMonitor.right - info.rcMonitor.left) / dpi_scale
        mon_h = (info.rcMonitor.bottom - info.rcMonitor.top) / dpi_scale

        client = _RECT()
        user32.GetClientRect(ctypes.c_void_p(hwnd), ctypes.byref(client))
        cli_w = (client.right - client.left) / dpi_scale
        cli_h = (client.bottom - client.top) / dpi_scale
        return {"mon_w": mon_w, "mon_h": mon_h, "cli_w": cli_w, "cli_h": cli_h, "dpi_scale": dpi_scale}
    except Exception:
        return None


def compute_auto_zoom(metrics: dict[str, float]) -> float:
    # 1) Scale with the monitor's logical resolution.
    zoom = min(metrics["mon_w"] / REF_SCREEN_W, metrics["mon_h"] / REF_SCREEN_H)
    # 2) If the window is smaller than the layout minimum at that zoom, shrink to fit.
    cli_w, cli_h = metrics["cli_w"], metrics["cli_h"]
    if cli_w > 50 and cli_h > 50:
        fit = min(cli_w / MIN_LAYOUT_W, cli_h / MIN_LAYOUT_H)
        zoom = min(zoom, max(fit, MIN_ZOOM))
    return _clamp(zoom, MIN_ZOOM, MAX_ZOOM)


def _get_instance(win: Any) -> Any:
    try:
        from webview.platforms.winforms import BrowserView

        return BrowserView.instances.get(win.uid)
    except Exception:
        return None


def _get_webview2_control(instance: Any) -> Any:
    browser = getattr(instance, "browser", None)
    for owner in (browser, instance):
        if owner is None:
            continue
        for attr in ("webview", "web_view", "_webview"):
            ctrl = getattr(owner, attr, None)
            if ctrl is not None and hasattr(ctrl, "ZoomFactor"):
                return ctrl
    return None


def _run_on_ui_thread(instance: Any, fn) -> None:
    try:
        if getattr(instance, "InvokeRequired", False):
            from System import Action  # type: ignore[import-not-found]

            instance.Invoke(Action(fn))
        else:
            fn()
    except Exception:
        try:
            fn()
        except Exception:
            pass


def apply(win: Any) -> dict[str, Any]:
    """Recompute and apply the zoom for the window. Safe to call from any thread."""
    instance = _get_instance(win)
    if instance is None:
        return {"success": False, "error": "native window not available"}
    try:
        hwnd = int(instance.Handle.ToInt64())
    except Exception:
        return {"success": False, "error": "no window handle"}

    metrics = _window_metrics(hwnd)
    with _lock:
        if metrics is not None:
            _state["auto"] = compute_auto_zoom(metrics)
        target = round(_clamp(_state["auto"] * _state["user"], MIN_ZOOM, MAX_ZOOM), 3)

    def _set() -> None:
        ctrl = _get_webview2_control(instance)
        if ctrl is None:
            return
        try:
            # Built-in Ctrl+wheel zoom is replaced by our own (it would be overwritten on resize).
            core = getattr(ctrl, "CoreWebView2", None)
            if core is not None and core.Settings.IsZoomControlEnabled:
                core.Settings.IsZoomControlEnabled = False
        except Exception:
            pass
        try:
            if abs(float(ctrl.ZoomFactor) - target) > 0.001:
                ctrl.ZoomFactor = target
            _state["applied"] = target
        except Exception:
            pass

    _run_on_ui_thread(instance, _set)
    return {
        "success": True,
        "zoom": target,
        "auto": round(_state["auto"], 3),
        "user": round(_state["user"], 3),
        "metrics": metrics,
    }


def install(win: Any) -> None:
    """Hook window resize / move / DPI changes so the zoom follows the screen. Call once on load."""
    with _lock:
        _state["user"] = _load_user_scale()
    instance = _get_instance(win)
    if instance is None:
        return

    if not _state["hooked"]:
        def _on_change(sender: Any = None, args: Any = None) -> None:
            try:
                apply(win)
            except Exception:
                pass

        # pythonnet event subscriptions (Form events)
        try:
            instance.Resize += _on_change
        except Exception:
            pass
        try:
            instance.DpiChanged += _on_change  # moved to a monitor with different scaling
        except Exception:
            pass
        try:
            instance.LocationChanged += _on_change  # moved to a monitor with different resolution
        except Exception:
            pass
        _state["hooked"] = True

    apply(win)
