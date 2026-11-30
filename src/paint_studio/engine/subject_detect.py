"""Object / subject detection for the Smart Background Remover.

Used when the background is NOT one plain color (photos, game screenshots,
busy scenes). It finds the main object, highlight or character in the picture
and removes everything around it — fully offline, no AI model download.

How it works (GrabCut-style, built on numpy + scipy):
  1. Saliency: how different each pixel is from the colors along the image
     edges, how much it "pops" from the average image color, how much detail
     it has, and how close it is to the middle (or inside the user's hint).
  2. A first guess of the object from the strongest saliency, while border-
     connected areas that look like the edge colors become "sure background".
  3. Color models (Gaussian mixtures) for object vs background are fitted and
     refined a few times with spatial smoothing, so whole regions flip together.
  4. Clean-up: keep the main object pieces, fill small holes but keep real
     holes (e.g. gaps between arms), then snap the soft edge to the real image
     edges with a guided filter at full resolution.

A hint mask (e.g. a lasso selection drawn around the object) can be passed in:
everything outside the hint is treated as background.

AI mode: when ``onnxruntime`` is installed, a small offline salient-object model
(U²-Net-p, Apache-2.0, 4.5 MB, shipped in ``models/u2netp.onnx``) finds the object
first — much more reliable on photos and busy scenes. The classic detector above
is used automatically if the model or onnxruntime is not available.
"""

from __future__ import annotations

import os
import threading
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image
import importlib


class _LazyModule:
    """Imports the module the first time it is used (keeps start-up fast)."""

    def __init__(self, name: str) -> None:
        self._name = name
        self._mod = None

    def __getattr__(self, attr: str) -> Any:
        if self._mod is None:
            self._mod = importlib.import_module(self._name)
        return getattr(self._mod, attr)

ndi = _LazyModule("scipy.ndimage")  # loaded on first background removal

_ANALYSIS_MAX = 400  # analysis resolution (fast even on low-end PCs)


# ---------------------------------------------------------------------------
# Color helpers
# ---------------------------------------------------------------------------

def _srgb_to_lab(rgb: np.ndarray) -> np.ndarray:
    """rgb float32 0..255 (H,W,3) -> CIE Lab (H,W,3)."""
    c = rgb / 255.0
    c = np.where(c > 0.04045, ((c + 0.055) / 1.055) ** 2.4, c / 12.92)
    x = (c[..., 0] * 0.4124 + c[..., 1] * 0.3576 + c[..., 2] * 0.1805) / 0.95047
    y = c[..., 0] * 0.2126 + c[..., 1] * 0.7152 + c[..., 2] * 0.0722
    z = (c[..., 0] * 0.0193 + c[..., 1] * 0.1192 + c[..., 2] * 0.9505) / 1.08883

    def f(t: np.ndarray) -> np.ndarray:
        return np.where(t > 0.008856, np.cbrt(t), 7.787 * t + 16.0 / 116.0)

    fx, fy, fz = f(x), f(y), f(z)
    return np.stack([116.0 * fy - 16.0, 500.0 * (fx - fy), 200.0 * (fy - fz)], axis=-1).astype(np.float32)


def _norm01(a: np.ndarray, lo_pct: float = 2.0, hi_pct: float = 98.0) -> np.ndarray:
    lo, hi = np.percentile(a, [lo_pct, hi_pct])
    if hi - lo < 1e-6:
        return np.zeros_like(a, dtype=np.float32)
    return np.clip((a - lo) / (hi - lo), 0.0, 1.0).astype(np.float32)


def _kmeans(x: np.ndarray, k: int, iters: int = 10, seed: int = 7) -> np.ndarray:
    """Tiny k-means returning centers (k,d)."""
    rng = np.random.default_rng(seed)
    n = len(x)
    if n == 0:
        return np.zeros((1, x.shape[1]), np.float32)
    k = max(1, min(k, n))
    # k-means++ style init
    centers = [x[rng.integers(n)]]
    for _ in range(1, k):
        d = np.min(((x[:, None, :] - np.array(centers)[None]) ** 2).sum(-1), axis=1)
        s = d.sum()
        centers.append(x[rng.integers(n)] if s <= 0 else x[rng.choice(n, p=d / s)])
    c = np.array(centers, np.float32)
    for _ in range(iters):
        lab = np.argmin(((x[:, None, :] - c[None]) ** 2).sum(-1), axis=1)
        for j in range(k):
            m = lab == j
            if m.any():
                c[j] = x[m].mean(0)
    return c


class _GMM:
    """Diagonal-covariance Gaussian mixture (enough for color modelling)."""

    def __init__(self, data: np.ndarray, k: int = 5) -> None:
        rng = np.random.default_rng(3)
        if len(data) > 5000:
            data = data[rng.choice(len(data), 5000, replace=False)]
        self.k = max(1, min(k, len(data)))
        self.mu = _kmeans(data, self.k)
        self.k = len(self.mu)
        self.var = np.full((self.k, data.shape[1]), np.var(data, axis=0).mean() + 25.0, np.float32)
        self.w = np.full(self.k, 1.0 / self.k, np.float32)
        for _ in range(6):
            resp = self._resp(data)
            nk = resp.sum(0) + 1e-6
            self.w = (nk / nk.sum()).astype(np.float32)
            self.mu = ((resp.T @ data) / nk[:, None]).astype(np.float32)
            diff2 = (data[:, None, :] - self.mu[None]) ** 2
            self.var = ((resp[:, :, None] * diff2).sum(0) / nk[:, None] + 4.0).astype(np.float32)

    def _comp_logp(self, x: np.ndarray) -> np.ndarray:
        diff2 = (x[:, None, :] - self.mu[None]) ** 2
        return (np.log(self.w + 1e-9)[None] - 0.5 * (diff2 / self.var[None]).sum(-1)
                - 0.5 * np.log(2 * np.pi * self.var).sum(-1)[None])

    def _resp(self, x: np.ndarray) -> np.ndarray:
        lp = self._comp_logp(x)
        lp -= lp.max(1, keepdims=True)
        p = np.exp(lp)
        return p / p.sum(1, keepdims=True)

    def logp(self, x: np.ndarray) -> np.ndarray:
        lp = self._comp_logp(x)
        m = lp.max(1)
        return m + np.log(np.exp(lp - m[:, None]).sum(1))


def _guided_filter(guide: np.ndarray, src: np.ndarray, r: int, eps: float) -> np.ndarray:
    """He et al. guided filter (gray guide). guide/src float32 0..1."""
    size = 2 * r + 1
    box = lambda a: ndi.uniform_filter(a, size=size, mode="reflect")  # noqa: E731
    mean_i, mean_p = box(guide), box(src)
    cov_ip = box(guide * src) - mean_i * mean_p
    var_i = box(guide * guide) - mean_i * mean_i
    a = cov_ip / (var_i + eps)
    b = mean_p - a * mean_i
    return box(a) * guide + box(b)


def _largest_components(mask: np.ndarray, seeds: np.ndarray | None, keep_ratio: float = 0.12) -> np.ndarray:
    lab, n = ndi.label(mask)
    if n == 0:
        return mask
    sizes = ndi.sum(mask, lab, index=np.arange(1, n + 1))
    biggest = sizes.max()
    keep = np.zeros(n + 1, bool)
    for i, s in enumerate(sizes, start=1):
        if s >= biggest * keep_ratio:
            keep[i] = True
    if seeds is not None and seeds.any():
        touched = np.unique(lab[seeds & mask])
        keep[touched[touched > 0]] = True
    return keep[lab]


# ---------------------------------------------------------------------------
# Main entry
# ---------------------------------------------------------------------------

_MODEL_PATH = Path(__file__).resolve().parent / "models" / "u2netp.onnx"
_session = None
_session_lock = threading.Lock()
_session_failed = False


def _get_session():
    """Load the AI cutout model once (lazy, so it costs nothing until used)."""
    global _session, _session_failed
    if _session is not None or _session_failed:
        return _session
    with _session_lock:
        if _session is not None or _session_failed:
            return _session
        try:
            import onnxruntime as ort  # optional dependency

            if not _MODEL_PATH.is_file():
                raise FileNotFoundError(str(_MODEL_PATH))
            opts = ort.SessionOptions()
            # Leave CPU for games / other apps on low-end PCs
            opts.intra_op_num_threads = max(1, min(4, (os.cpu_count() or 2) // 2))
            opts.inter_op_num_threads = 1
            _session = ort.InferenceSession(str(_MODEL_PATH), sess_options=opts, providers=["CPUExecutionProvider"])
        except Exception as exc:  # pragma: no cover - depends on the PC
            print(f"[BgRemover] AI cutout model unavailable, using classic detector: {exc}")
            _session_failed = True
    return _session


def ai_available() -> bool:
    return _get_session() is not None


def _ai_mask(rgb: Image.Image) -> np.ndarray:
    """Run U²-Net-p on an RGB image; returns a 0..1 mask at the image size."""
    sess = _get_session()
    x = np.asarray(rgb.convert("RGB").resize((320, 320), Image.Resampling.LANCZOS), np.float32)
    x /= max(1e-6, float(x.max()))
    x = (x - np.array([0.485, 0.456, 0.406], np.float32)) / np.array([0.229, 0.224, 0.225], np.float32)
    out = sess.run(None, {sess.get_inputs()[0].name: x.transpose(2, 0, 1)[None].astype(np.float32)})[0][0, 0]
    out = (out - out.min()) / (out.max() - out.min() + 1e-8)
    return np.asarray(Image.fromarray((out * 255).astype(np.uint8), "L").resize(rgb.size, Image.Resampling.BILINEAR), np.float32) / 255.0


def _detect_ai(rgba: Image.Image, hint: np.ndarray | None) -> tuple[np.ndarray, dict[str, Any]] | None:
    W, H = rgba.size
    arr = np.asarray(rgba, np.float32)
    opaque = arr[..., 3] > 25
    if hint is not None and np.asarray(hint).astype(bool).sum() > 64:
        hb = np.asarray(hint).astype(bool)
        ys, xs = np.nonzero(hb)
        mx, my = int((xs.max() - xs.min()) * 0.12) + 8, int((ys.max() - ys.min()) * 0.12) + 8
        x0, y0 = max(0, xs.min() - mx), max(0, ys.min() - my)
        x1, y1 = min(W, xs.max() + 1 + mx), min(H, ys.max() + 1 + my)
        mask = np.zeros((H, W), np.float32)
        mask[y0:y1, x0:x1] = _ai_mask(rgba.crop((x0, y0, x1, y1)))
        soft_hint = ndi.gaussian_filter(ndi.binary_dilation(hb, iterations=max(2, int(max(W, H) / 300))).astype(np.float32), 1.5)
        mask *= np.clip(soft_hint * 1.2, 0, 1)
        used_hint = True
    else:
        mask = _ai_mask(rgba)
        used_hint = False
    mask[~opaque] = 0
    # Fill small enclosed holes (shiny highlights, eyes, logos) but keep real gaps like between arms
    obj = mask > 0.5
    holes, nh = ndi.label(ndi.binary_fill_holes(obj) & ~obj)
    if nh:
        sizes = ndi.sum(np.ones_like(mask), holes, index=np.arange(1, nh + 1))
        fill = np.zeros(nh + 1, bool)
        fill[1:] = sizes < max(64.0, obj.sum() * (0.06 if used_hint else 0.025))
        mask = np.where(fill[holes] & opaque, 1.0, mask).astype(np.float32)
    # Mostly-solid result? Make sure the object really exists.
    obj = mask > 0.5
    share = float(obj.sum()) / float(max(1, opaque.sum()))
    if share < 0.005:
        return None
    # snap the edge to the real image edges at full resolution, keep soft hair/fur
    gray = (arr[..., 0] * 0.299 + arr[..., 1] * 0.587 + arr[..., 2] * 0.114) / 255.0
    r = max(2, int(round(max(W, H) / 260)))
    refined = _guided_filter(gray, mask, r, 2e-3)
    alpha = np.clip(0.5 * refined + 0.5 * mask, 0, 1)
    alpha = np.clip((alpha - 0.08) / 0.84, 0.0, 1.0)
    alpha[~opaque] = 0
    # drop tiny floating specks far from the object
    keep = _largest_components(alpha > 0.5, None, 0.04)
    near = ndi.binary_dilation(keep, iterations=max(2, int(max(W, H) / 200)))
    alpha = np.where(near, alpha, 0.0).astype(np.float32)
    certain = float(np.mean((mask < 0.15) | (mask > 0.85)))
    ys, xs = np.nonzero(alpha > 0.5)
    if not len(xs):
        return None
    info = {
        "ok": share < 0.985, "method": "ai",
        "object_share": round(share, 4),
        "confidence": round(float(np.clip(0.55 + 0.45 * certain, 0, 0.99)), 3),
        "used_hint": used_hint,
        "box": [int(xs.min()), int(ys.min()), int(xs.max() + 1), int(ys.max() + 1)],
    }
    if not info["ok"]:
        info["reason"] = "The whole picture looks like the object — nothing to remove."
    return alpha, info


def detect_subject(img: Image.Image, hint: np.ndarray | None = None, use_ai: bool = True) -> tuple[np.ndarray, dict[str, Any]]:
    """Return (alpha float32 0..1 at img size, info dict).

    img: RGB or RGBA PIL image (already at working size).
    hint: optional bool/float mask (img size) — the user's rough selection of the object.
    """
    rgba_full = img.convert("RGBA")
    if use_ai and _get_session() is not None:
        try:
            res = _detect_ai(rgba_full, hint)
            if res is not None:
                return res
        except Exception as exc:  # pragma: no cover
            print(f"[BgRemover] AI cutout failed, using classic detector: {exc}")
    alpha, info = _detect_classic(rgba_full, hint)
    info.setdefault("method", "classic")
    return alpha, info


def _detect_classic(img: Image.Image, hint: np.ndarray | None = None) -> tuple[np.ndarray, dict[str, Any]]:
    rgba = img.convert("RGBA")
    W, H = rgba.size
    scale = min(1.0, _ANALYSIS_MAX / max(W, H))
    sw, sh = max(8, int(round(W * scale))), max(8, int(round(H * scale)))
    small = np.asarray(rgba.resize((sw, sh), Image.Resampling.BILINEAR), np.float32)
    rgb, a_in = small[..., :3], small[..., 3] / 255.0
    lab = _srgb_to_lab(rgb)
    transparent = a_in < 0.1

    hint_s = None
    if hint is not None:
        hm = Image.fromarray((np.clip(hint, 0, 1) * 255).astype(np.uint8), "L").resize((sw, sh), Image.Resampling.BILINEAR)
        hint_s = np.asarray(hm, np.float32) / 255.0 > 0.5
        if hint_s.sum() < 16:
            hint_s = None

    yy, xx = np.mgrid[0:sh, 0:sw].astype(np.float32)

    # ---- 1. border (background) color model ----
    bw = max(2, int(min(sw, sh) * 0.035))
    border = np.zeros((sh, sw), bool)
    border[:bw], border[-bw:], border[:, :bw], border[:, -bw:] = True, True, True, True
    bg_seed_area = (border & ~transparent)
    if hint_s is not None:
        outside = ~ndi.binary_dilation(hint_s, iterations=2)
        bg_seed_area = (outside & ~transparent) if (outside & ~transparent).sum() > 50 else bg_seed_area
    bg_px = lab[bg_seed_area]
    if len(bg_px) < 10:  # whole border transparent: use all opaque pixels far from center
        bg_px = lab[~transparent] if (~transparent).any() else lab.reshape(-1, 3)
    centers = _kmeans(bg_px[:: max(1, len(bg_px) // 3000)], 6)
    d_bg = np.sqrt(((lab[:, :, None, :] - centers[None, None]) ** 2).sum(-1)).min(-1)
    s_color = _norm01(d_bg, 5, 97)

    # ---- 2. frequency-tuned "pops out" saliency ----
    blur = ndi.gaussian_filter(lab, sigma=(1.2, 1.2, 0))
    mean_lab = lab[~transparent].mean(0) if (~transparent).any() else lab.reshape(-1, 3).mean(0)
    s_ft = _norm01(np.sqrt(((blur - mean_lab) ** 2).sum(-1)))

    # ---- 3. detail / highlight (edges + brightness peaks) ----
    gl = lab[..., 0]
    grad = np.hypot(ndi.sobel(gl, 0), ndi.sobel(gl, 1))
    s_edge = _norm01(ndi.gaussian_filter(grad, sigma=max(2.0, min(sw, sh) / 60)))
    local_mean = ndi.uniform_filter(gl, size=max(5, min(sw, sh) // 8))
    s_high = _norm01(np.clip(gl - local_mean, 0, None))  # bright highlights

    # ---- 4. location prior ----
    if hint_s is not None:
        prior = ndi.gaussian_filter(hint_s.astype(np.float32), sigma=max(2.0, min(sw, sh) / 50))
        prior = np.clip(prior * 1.4, 0, 1)
    else:
        cx, cy = (sw - 1) / 2.0, (sh - 1) / 2.0
        prior = np.exp(-(((xx - cx) / (0.42 * sw)) ** 2 + ((yy - cy) / (0.42 * sh)) ** 2) / 2.0)

    sal = (0.52 * s_color + 0.2 * s_ft + 0.18 * s_edge + 0.1 * s_high) * (0.3 + 0.7 * prior)
    sal[transparent] = 0
    sal = _norm01(ndi.gaussian_filter(sal, 1.0), 1, 99)

    # ---- 5. first guess ----
    opaque = ~transparent
    thr = float(np.clip(np.percentile(sal[opaque], 55) if opaque.any() else 0.5, 0.25, 0.7))
    # Otsu-like refinement of the threshold
    vals = sal[opaque] if opaque.any() else sal.ravel()
    hist, edges = np.histogram(vals, bins=64, range=(0, 1))
    p = hist / max(1, hist.sum())
    omega, mu = np.cumsum(p), np.cumsum(p * (edges[:-1] + edges[1:]) / 2)
    between = (mu[-1] * omega - mu) ** 2 / np.maximum(omega * (1 - omega), 1e-9)
    otsu = float(edges[int(np.argmax(between))])
    thr = 0.5 * thr + 0.5 * np.clip(otsu, 0.2, 0.75)

    fg0 = (sal > thr) & opaque
    if hint_s is not None:
        fg0 &= hint_s
    fg0 = ndi.binary_opening(fg0, iterations=1)
    fg0 = _largest_components(fg0, None, 0.15)
    fg0 = ndi.binary_fill_holes(fg0)

    # sure background: border-connected areas that look like the border colors
    near_bg = d_bg < np.percentile(d_bg[bg_seed_area], 90) * 1.15 if bg_seed_area.any() else d_bg < 8
    lab_bg, _ = ndi.label(near_bg & ~fg0)
    touching = np.unique(lab_bg[border & (lab_bg > 0)])
    sure_bg = np.isin(lab_bg, touching[touching > 0]) | transparent
    if hint_s is not None:
        sure_bg |= ~ndi.binary_dilation(hint_s, iterations=2)

    if fg0.sum() < 0.004 * sw * sh:
        return np.zeros((H, W), np.float32), {"ok": False, "reason": "No clear object found in the picture."}

    # ---- 6. GrabCut-lite refinement ----
    X = lab.reshape(-1, 3)
    sal_flat = sal.ravel()
    label = fg0.copy()
    L = None
    for _ in range(4):
        core = ndi.binary_erosion(label, iterations=2) & ~sure_bg
        if core.sum() < 30:
            core = label & ~sure_bg
        bgs = (sure_bg | ~ndi.binary_dilation(label, iterations=3)) & opaque
        if core.sum() < 20 or bgs.sum() < 20:
            break
        g_fg, g_bg = _GMM(lab[core], 5), _GMM(lab[bgs], 6)
        llr = (g_fg.logp(X) - g_bg.logp(X)).reshape(sh, sw)
        llr = np.clip(llr, -12, 12) + 3.0 * (sal_flat.reshape(sh, sw) - thr)
        L = ndi.gaussian_filter(llr, sigma=1.4)
        L[sure_bg] = np.minimum(L[sure_bg], -4.0)
        if hint_s is not None:
            L[~ndi.binary_dilation(hint_s, iterations=1)] = -8.0
        new_label = L > 0
        if (new_label ^ label).sum() < 0.002 * sw * sh:
            label = new_label
            break
        label = new_label

    if L is None:
        L = np.where(fg0, 4.0, -4.0).astype(np.float32)
        label = fg0

    # ---- 7. clean-up ----
    seeds = ndi.binary_erosion(fg0, iterations=3)
    label = _largest_components(label, seeds if seeds.any() else fg0, 0.08)
    filled = ndi.binary_fill_holes(label)
    holes, nh = ndi.label(filled & ~label)
    if nh:
        obj_area = max(1, filled.sum())
        sizes = ndi.sum(np.ones_like(L), holes, index=np.arange(1, nh + 1))
        means = ndi.mean(L, holes, index=np.arange(1, nh + 1))
        fill = np.zeros(nh + 1, bool)
        for i in range(nh):
            # small holes or holes that don't look like background get filled
            fill[i + 1] = sizes[i] < obj_area * 0.01 or means[i] > -2.5
        label = label | fill[holes]

    area = float(label.sum()) / float(max(1, opaque.sum()))
    if area < 0.01:
        return np.zeros((H, W), np.float32), {"ok": False, "reason": "The detected object was too small."}
    if area > 0.97:
        return np.ones((H, W), np.float32), {"ok": False, "reason": "The whole picture looks like the object — nothing to remove."}

    # soft alpha at analysis size: hard inside, smooth only along the border band
    band = ndi.binary_dilation(label, iterations=2) & ~ndi.binary_erosion(label, iterations=2)
    soft = 1.0 / (1.0 + np.exp(-1.6 * L))
    alpha_s = np.where(band, soft, label.astype(np.float32)).astype(np.float32)

    # ---- 8. upscale + snap the edge to the full-resolution image ----
    alpha = np.asarray(Image.fromarray((alpha_s * 255).astype(np.uint8), "L").resize((W, H), Image.Resampling.BILINEAR), np.float32) / 255.0
    full = np.asarray(rgba, np.float32)
    gray = (full[..., 0] * 0.299 + full[..., 1] * 0.587 + full[..., 2] * 0.114) / 255.0
    r = max(2, int(round(max(W, H) / 220)))
    alpha = _guided_filter(gray, alpha, r, 1e-3)
    alpha = _guided_filter(gray, np.clip(alpha, 0, 1), max(1, r // 2), 4e-4)
    alpha = np.clip((alpha - 0.06) / 0.88, 0.0, 1.0)
    alpha[full[..., 3] < 1] = 0

    sep = float(np.mean(np.abs(L[band]))) if band.any() else 0.0
    confidence = float(np.clip(0.35 + 0.08 * sep + (0.15 if hint_s is not None else 0.0), 0.0, 0.99))
    ys, xs = np.nonzero(label)
    info = {
        "ok": True,
        "object_share": round(area, 4),
        "confidence": round(confidence, 3),
        "used_hint": hint_s is not None,
        "box": [int(xs.min() / scale), int(ys.min() / scale), int((xs.max() + 1) / scale), int((ys.max() + 1) / scale)],
    }
    return alpha.astype(np.float32), info
