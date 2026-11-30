"""Smart Background Remover (used by Paint Studio's "Remove background").

Scans an uploaded image like Analyze Color Palette, detects whether a color
appears heavily across pixels or acts as a White / Black / Grey / Green
contrasting backdrop around a central object, "rethinks" whether the color
pattern was done on purpose as part of the artwork, and either removes the
background cleanly or reports "Background detection failed" when the image is
too confusing.

When the background is NOT a plain color (photos, game screenshots, busy
scenes), it now detects the main object / highlight with the subject detector
(see ``subject_detect.py``) and removes everything around it instead of giving
up. An optional hint mask (e.g. a lasso selection) tells it which object to keep.
Results are returned at the original image resolution.
"""

from __future__ import annotations

import base64
import colorsys
import io
from typing import Any

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageOps

from . import subject_detect


def _rgb_to_hex(rgb: tuple[int, int, int] | list[int]) -> str:
    r, g, b = int(rgb[0]), int(rgb[1]), int(rgb[2])
    return f"#{r:02x}{g:02x}{b:02x}"


def _hex_to_rgb(hexc: str) -> tuple[int, int, int]:
    hexc = hexc.strip().lstrip("#")
    if len(hexc) == 3:
        hexc = "".join(c * 2 for c in hexc)
    if len(hexc) != 6:
        return (255, 255, 255)
    return (int(hexc[0:2], 16), int(hexc[2:4], 16), int(hexc[4:6], 16))


def _classify_color_kind(rgb: tuple[int, int, int] | list[int]) -> str:
    """Classify if a color is White, Black, Grey, Green, or Dominant Color."""
    r, g, b = int(rgb[0]), int(rgb[1]), int(rgb[2])
    rf, gf, bf = r / 255.0, g / 255.0, b / 255.0
    h, s, v = colorsys.rgb_to_hsv(rf, gf, bf)
    hue_deg = (h * 360.0) % 360.0
    spread = max(r, g, b) - min(r, g, b)

    # Check Green first (chroma key / green backdrop)
    if (68.0 <= hue_deg <= 168.0 and s >= 0.22 and v >= 0.20) or (
        g > 75 and (g - max(r, b)) >= 24
    ):
        return "Green"

    # Check White
    if v >= 0.82 and (s <= 0.18 or spread <= 38):
        return "White"

    # Check Black
    if v <= 0.18 or max(r, g, b) <= 45:
        return "Black"

    # Check Grey
    if s <= 0.16 or spread <= 30:
        return "Grey"

    return "Dominant Color"


def _perceptual_distance(arr_rgb: np.ndarray, target_rgb: tuple[int, int, int]) -> np.ndarray:
    """Compute perceptual RGB distance (Redmean approximation) scaled roughly to 0..255."""
    r = arr_rgb[..., 0].astype(np.float32)
    g = arr_rgb[..., 1].astype(np.float32)
    b = arr_rgb[..., 2].astype(np.float32)
    tr, tg, tb = float(target_rgb[0]), float(target_rgb[1]), float(target_rgb[2])

    rmean = 0.5 * (r + tr)
    dr = r - tr
    dg = g - tg
    db = b - tb

    # Redmean weighted Euclidean distance divided by 3.0 to match standard RGB distance scale
    dist = np.sqrt(
        (2.0 + rmean / 256.0) * (dr * dr)
        + 4.0 * (dg * dg)
        + (2.0 + (255.0 - rmean) / 256.0) * (db * db)
    ) / 3.0
    return dist


def _extract_palette(img: Image.Image, n: int = 8) -> list[dict[str, Any]]:
    """Extract dominant palette swatches just like Analyze Color Palette."""
    small = img.convert("RGB").copy()
    small.thumbnail((160, 160))
    quant = small.quantize(colors=n, method=Image.MEDIANCUT)
    pal = quant.getpalette() or []
    counts = quant.getcolors(maxcolors=n) or []
    counts.sort(key=lambda t: t[0], reverse=True)
    total = sum(c for c, _ in counts) or 1

    out: list[dict[str, Any]] = []
    for count, idx in counts:
        r, g, b = pal[idx * 3 : idx * 3 + 3]
        kind = _classify_color_kind((r, g, b))
        out.append(
            {
                "hex": _rgb_to_hex((r, g, b)),
                "rgb": [r, g, b],
                "share": round(count / total, 4),
                "kind": kind,
            }
        )

    # Deduplicate near-identical quantized swatches while summing their shares
    merged: list[dict[str, Any]] = []
    for item in out:
        r1, g1, b1 = item["rgb"]
        found = False
        for existing in merged:
            r2, g2, b2 = existing["rgb"]
            dist = float(
                _perceptual_distance(
                    np.array([[[r1, g1, b1]]], dtype=np.float32), (r2, g2, b2)
                )[0, 0]
            )
            if dist < 22.0:
                existing["share"] = round(existing["share"] + item["share"], 4)
                found = True
                break
        if not found:
            merged.append(dict(item))

    merged.sort(key=lambda x: x["share"], reverse=True)
    return merged[:6]


def _analyze_spatial_regions(
    img: Image.Image, palette: list[dict[str, Any]]
) -> dict[str, Any]:
    """Analyze pixel frequency across the whole image, borders, and middle region."""
    small = img.convert("RGB").resize((160, 160), Image.Resampling.NEAREST)
    arr = np.asarray(small, dtype=np.float32)
    h, w, _ = arr.shape

    # Border mask: outer 14% ring
    bw = max(4, int(w * 0.14))
    bh = max(4, int(h * 0.14))
    border_mask = np.zeros((h, w), dtype=bool)
    border_mask[:bh, :] = True
    border_mask[-bh:, :] = True
    border_mask[:, :bw] = True
    border_mask[:, -bw:] = True

    # Middle region mask: center 50% box (25% to 75%)
    mx0, mx1 = int(w * 0.25), int(w * 0.75)
    my0, my1 = int(h * 0.25), int(h * 0.75)
    middle_mask = np.zeros((h, w), dtype=bool)
    middle_mask[my0:my1, mx0:mx1] = True

    # Border color diversity / entropy check
    border_pixels = arr[border_mask]
    border_std = float(border_pixels.std(axis=0).mean())

    # Local neighbor pixel variation (detects noisy / chaotic textures)
    diff_x = np.abs(arr[:, 1:, :] - arr[:, :-1, :]).mean()
    diff_y = np.abs(arr[1:, :, :] - arr[:-1, :, :]).mean()
    texture_noise = float((diff_x + diff_y) * 0.5)

    candidates: list[dict[str, Any]] = []
    for swatch in palette:
        rgb = (int(swatch["rgb"][0]), int(swatch["rgb"][1]), int(swatch["rgb"][2]))
        kind = swatch["kind"]
        dist_map = _perceptual_distance(arr, rgb)

        # Green screens often have slight luminance variation; allow slightly wider match for Green
        match_thresh = 42.0 if kind == "Green" else 32.0
        matched = dist_map <= match_thresh

        global_share = float(matched.mean())
        border_share = float(matched[border_mask].mean())
        middle_bg_share = float(matched[middle_mask].mean())
        middle_object_share = 1.0 - middle_bg_share

        # Measure how uniform the matched background pixels actually are
        if np.any(matched):
            bg_internal_std = float(arr[matched].std(axis=0).mean())
        else:
            bg_internal_std = 99.0

        # Measure contrast of the non-background object in the middle against this candidate color
        middle_dists = dist_map[middle_mask]
        non_bg_middle = middle_dists[middle_dists > match_thresh]
        if non_bg_middle.size > 0:
            avg_obj_dist = float(non_bg_middle.mean())
        else:
            avg_obj_dist = float(middle_dists.mean())

        # Normalize contrast score (distance of ~105+ in perceptual RGB is 1.0 full contrast)
        contrast_score = min(1.0, round(avg_obj_dist / 105.0, 3))

        # Refine the candidate RGB using the median of matched border/global pixels for accuracy
        if np.any(matched & border_mask):
            refined_rgb_arr = np.median(arr[matched & border_mask], axis=0)
        elif np.any(matched):
            refined_rgb_arr = np.median(arr[matched], axis=0)
        else:
            refined_rgb_arr = np.array(rgb, dtype=np.float32)

        refined_rgb = (
            int(round(float(refined_rgb_arr[0]))),
            int(round(float(refined_rgb_arr[1]))),
            int(round(float(refined_rgb_arr[2]))),
        )
        refined_kind = _classify_color_kind(refined_rgb)
        is_special_bg = refined_kind in ("White", "Black", "Grey", "Green")

        # Score candidate as a potential background
        # Prioritizes: border presence, high global pixel count, middle contrast, and White/Black/Grey/Green
        score = (
            border_share * 0.48
            + global_share * 0.32
            + (0.14 if is_special_bg else 0.0)
            + (min(0.15, contrast_score * 0.15) if middle_object_share >= 0.08 else -0.25)
            - (0.25 if middle_bg_share > border_share + 0.10 else 0.0)
        )

        candidates.append(
            {
                "hex": _rgb_to_hex(refined_rgb),
                "rgb": list(refined_rgb),
                "palette_hex": swatch["hex"],
                "kind": refined_kind,
                "is_special_bg": is_special_bg,
                "global_share": round(global_share, 4),
                "border_share": round(border_share, 4),
                "middle_bg_share": round(middle_bg_share, 4),
                "middle_object_share": round(middle_object_share, 4),
                "bg_internal_std": round(bg_internal_std, 2),
                "contrast_score": round(contrast_score, 3),
                "avg_obj_dist": round(avg_obj_dist, 1),
                "score": round(score, 4),
            }
        )

    # Sort candidates by background likelihood score
    candidates.sort(key=lambda c: c["score"], reverse=True)
    top_by_pixel_count = max(candidates, key=lambda c: c["global_share"])

    return {
        "candidates": candidates,
        "best_candidate": candidates[0],
        "most_frequent_color": top_by_pixel_count,
        "border_std": round(border_std, 2),
        "texture_noise": round(texture_noise, 2),
    }


def _rethink_and_decide(
    palette: list[dict[str, Any]], spatial: dict[str, Any]
) -> dict[str, Any]:
    """Perform multi-step thinking and rethinking to decide if the background is removable
    or if it was done like that on purpose / is too confusing.
    """
    best = spatial["best_candidate"]
    most_freq = spatial["most_frequent_color"]
    border_std = spatial["border_std"]

    c_hex = best["hex"]
    c_kind = best["kind"]
    g_pct = round(best["global_share"] * 100, 1)
    b_pct = round(best["border_share"] * 100, 1)
    m_obj_pct = round(best["middle_object_share"] * 100, 1)
    m_bg_pct = round(best["middle_bg_share"] * 100, 1)
    contrast_pct = round(best["contrast_score"] * 100, 1)

    steps: list[dict[str, str]] = []

    # Step 1: Initial Palette & Pixel Scan
    steps.append(
        {
            "phase": "1. Pixel & Palette Scan",
            "thought": (
                f"Scanned all pixels and extracted {len(palette)} dominant colors. "
                f"Top candidate is {c_hex} ({c_kind}), appearing in {g_pct}% of all pixels "
                f"and {b_pct}% of the outer border."
            ),
        }
    )

    # Step 2: Middle Object & Contrast Check
    steps.append(
        {
            "phase": "2. Center Object Contrast Analysis",
            "thought": (
                f"Inspecting the middle region: {m_obj_pct}% of the center contains non-background "
                f"pixels with {contrast_pct}% color contrast against {c_hex} ({c_kind})."
            ),
        }
    )

    # Step 3: Rethinking ("Is it done like that on purpose, or is the image too confusing?")
    # Case A: Entire image (including the middle) is practically one solid color on purpose
    if best["global_share"] >= 0.94 or best["middle_object_share"] < 0.03:
        steps.append(
            {
                "phase": "3. Rethinking (Intentional Design Check)",
                "thought": (
                    f"Wait — rethinking: {c_hex} covers {g_pct}% of the image and {m_bg_pct}% of the "
                    f"middle, leaving no contrasting object in the center ({m_obj_pct}%). "
                    f"This solid/minimalist color fill appears to be done like that on purpose!"
                ),
            }
        )
        return {
            "status": "failed",
            "title": "Background detection failed",
            "reason": (
                f"After rethinking, {c_hex} ({c_kind}) fills almost the entire image including the middle "
                f"with no contrasting center object. It appears to be done like that on purpose."
            ),
            "steps": steps,
            "detected_color": best,
        }

    # Case B: Most frequent color is concentrated in the middle (it's the main object on purpose!)
    # and no clean border color exists
    if (
        most_freq["middle_bg_share"] > most_freq["border_share"] + 0.16
        and best["border_share"] < 0.30
    ):
        mf_hex = most_freq["hex"]
        steps.append(
            {
                "phase": "3. Rethinking (Intentional Design Check)",
                "thought": (
                    f"Hold on — rethinking: The dominant color {mf_hex} is concentrated inside the middle "
                    f"({round(most_freq['middle_bg_share'] * 100, 1)}%) rather than the outer edges "
                    f"({round(most_freq['border_share'] * 100, 1)}%). That color is the main subject on purpose, "
                    f"and the surrounding edges have no clear uniform backdrop!"
                ),
            }
        )
        return {
            "status": "failed",
            "title": "Background detection failed",
            "reason": (
                f"Rethink noticed the dominant color ({mf_hex}) is intentionally part of the center object "
                f"itself, while the outer background is too confusing to separate."
            ),
            "steps": steps,
            "detected_color": best,
        }

    # Case C: Image is too busy / confusing (no color appears enough in pixels or borders)
    min_border = 0.26 if best["is_special_bg"] else 0.36
    min_global = 0.16 if best["is_special_bg"] else 0.24
    if best["border_share"] < min_border and best["global_share"] < min_global:
        steps.append(
            {
                "phase": "3. Rethinking (Confusion & Complexity Check)",
                "thought": (
                    f"Rethinking: Is there a real removable background here? The top color {c_hex} only "
                    f"covers {g_pct}% of pixels and {b_pct}% of the border (edge color spread σ={border_std}). "
                    f"There are too many competing colors — this is a full multi-color scene on purpose."
                ),
            }
        )
        return {
            "status": "failed",
            "title": "Background detection failed",
            "reason": (
                "The image is too confusing: too many competing colors across the pixels and edges "
                "with no clear dominant or White/Black/Grey/Green background."
            ),
            "steps": steps,
            "detected_color": best,
        }

    # Case D: Contrast between the middle object and the background color is too low / ambiguous
    if best["contrast_score"] < 0.18:
        steps.append(
            {
                "phase": "3. Rethinking (Contrast & Intentionality Check)",
                "thought": (
                    f"Rethinking: Although {c_hex} ({c_kind}) is common, the middle object only has "
                    f"{contrast_pct}% contrast against it. This looks like an intentional low-contrast "
                    f"or monochrome shading style where removing {c_hex} would destroy the subject."
                ),
            }
        )
        return {
            "status": "failed",
            "title": "Background detection failed",
            "reason": (
                f"The image is too confusing: the object in the middle does not have enough contrast "
                f"({contrast_pct}%) against the {c_kind.lower()} background ({c_hex})."
            ),
            "steps": steps,
            "detected_color": best,
        }

    # Case E: Color is scattered evenly inside the center and border without a distinct middle object
    if (
        best["border_share"] - best["middle_bg_share"] < 0.10
        or best["middle_object_share"] < 0.08
        or spatial.get("texture_noise", 0.0) > 35.0
    ):
        steps.append(
            {
                "phase": "3. Rethinking (Pattern Intentionality Check)",
                "thought": (
                    f"Wait — rethinking: {c_hex} appears at almost the same rate in the middle ({m_bg_pct}%) "
                    f"as on the outer border ({b_pct}%), or the image has high pixel noise. "
                    f"There is no clearly separated contrasting object in the middle!"
                ),
            }
        )
        return {
            "status": "failed",
            "title": "Background detection failed",
            "reason": (
                f"After rethinking, {c_hex} is distributed evenly across the middle and edges "
                f"(or the image is too noisy/confusing) with no distinct contrasting object in the center."
            ),
            "steps": steps,
            "detected_color": best,
        }

    # Otherwise: Rethink confirms it IS a valid removable background!
    bg_reason_type = (
        f"a contrasting {c_kind} studio/chroma backdrop"
        if best["is_special_bg"]
        else "a high-frequency dominant background color"
    )
    interior_note = ""
    if best["middle_bg_share"] >= 0.08:
        interior_note = (
            f" Also noticed {m_bg_pct}% of the center shares this color — applying smart "
            f"contrast-aware cutout to remove the background cleanly!"
        )

    steps.append(
        {
            "phase": "3. Rethinking (Intentionality Verification)",
            "thought": (
                f"Wait — rethinking: Is {c_hex} ({c_kind}) done like that on purpose as part of the subject, "
                f"or is it the background? Outer border is {b_pct}% {c_hex} while the middle holds a "
                f"distinct contrasting subject ({contrast_pct}% contrast). Confirmed as {bg_reason_type}!{interior_note}"
            ),
        }
    )

    return {
        "status": "success",
        "title": f"Removed {c_kind} Background ({c_hex})",
        "reason": (
            f"Confirmed {c_hex} ({c_kind}, {g_pct}% of pixels / {b_pct}% of border) with "
            f"{contrast_pct}% contrast against the middle object."
        ),
        "steps": steps,
        "detected_color": best,
    }


def _remove_background_pixels(
    img: Image.Image,
    target_rgb: tuple[int, int, int] | None = None,
    kind: str = "Color",
    tolerance: float = 38.0,
    mode: str = "smart",
    *,
    targets: list[tuple[tuple[int, int, int], str]] | None = None,
) -> tuple[Image.Image, float]:
    """Remove one or more background colors from the image and return (RGBA Image, removed_ratio).

    Supports targeting multiple colors at once:
    - targets: list of ((r, g, b), kind) tuples for multi-color targeting
    - target_rgb / kind: single target fallback for backward compatibility

    Modes:
    - "smart": Combines border flood-fill connectivity with global high-frequency color removal
      and chroma/contrast protection for the middle object.
    - "every_pixel": Removes every pixel matching any target color across the entire image.
    - "edge_flood": Only removes background pixels connected to the outer borders of the image.
    """
    rgba = img.convert("RGBA")
    arr = np.asarray(rgba, dtype=np.uint8).copy()
    rgb = arr[..., :3].astype(np.float32)
    orig_alpha = arr[..., 3].astype(np.float32) / 255.0
    h, w, _ = rgb.shape

    target_list: list[tuple[tuple[int, int, int], str]] = []
    if targets:
        target_list.extend(targets)
    elif target_rgb is not None:
        target_list.append((target_rgb, kind))
    else:
        return img, 0.0

    all_dists: list[np.ndarray] = []
    for trgb, tkind in target_list:
        d = _perceptual_distance(rgb, trgb)
        # Extra green-screen spill / chroma sensitivity if removing a Green background
        if tkind == "Green":
            r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
            green_excess = g - np.maximum(r, b)
            tr, tg, tb = float(trgb[0]), float(trgb[1]), float(trgb[2])
            target_excess = max(10.0, tg - max(tr, tb))
            green_ratio = np.clip(green_excess / target_excess, 0.0, 1.5)
            d = np.where(green_excess > 18.0, d * (1.0 - 0.28 * green_ratio), d)
        all_dists.append(d)

    if len(all_dists) == 1:
        dist = all_dists[0]
    else:
        dist = np.minimum.reduce(all_dists)

    tol = float(np.clip(tolerance, 8.0, 120.0))

    if mode == "every_pixel":
        # Smooth alpha ramp based strictly on per-pixel color distance everywhere
        inner_tol = tol * 0.82
        outer_tol = tol * 1.18 + 4.0
        alpha = np.clip((dist - inner_tol) / max(1.0, outer_tol - inner_tol), 0.0, 1.0)
    else:
        # Build flood-fill mask from the image borders using PIL's fast C floodfill
        # Create a 1-channel image where matching pixels are 255 and non-matching are 0
        flood_tol = tol * 1.08
        binary_match = (dist <= flood_tol).astype(np.uint8) * 255
        mask_img = Image.fromarray(binary_match, mode="L")

        # Seed points along all 4 borders
        step_x = max(1, w // 64)
        step_y = max(1, h // 64)
        seeds: list[tuple[int, int]] = []
        for x in range(0, w, step_x):
            seeds.append((x, 0))
            seeds.append((x, h - 1))
        for y in range(0, h, step_y):
            seeds.append((0, y))
            seeds.append((w - 1, y))

        # Flood-fill connected matching background regions with value 128
        for sx, sy in seeds:
            if mask_img.getpixel((sx, sy)) == 255:
                ImageDraw.floodfill(mask_img, (sx, sy), 128, thresh=0)

        flood_arr = np.asarray(mask_img, dtype=np.uint8)
        border_connected = flood_arr == 128

        # Dilate border_connected slightly so anti-aliased subject edges get smooth feathering
        conn_img = Image.fromarray((border_connected.astype(np.uint8) * 255), mode="L")
        conn_dilated = np.asarray(conn_img.filter(ImageFilter.MaxFilter(5)), dtype=np.uint8) > 0

        inner_tol = tol * 0.80
        outer_tol = tol * 1.20 + 5.0
        edge_alpha = np.clip((dist - inner_tol) / max(1.0, outer_tol - inner_tol), 0.0, 1.0)

        if mode == "edge_flood":
            alpha = np.where(conn_dilated, edge_alpha, 1.0)
        else:
            # "smart" mode:
            # 1) Border-connected pixels use full tolerance + soft edge feathering
            # 2) Disconnected interior pixels (like holes between arms/legs or strong background color matches)
            #    are ALSO removed if they closely match the background color, while slightly protecting
            #    the very center core against accidental loose tolerance matches.
            yy, xx = np.ogrid[:h, :w]
            cy, cx = h * 0.5, w * 0.5
            norm_radius = np.sqrt(((xx - cx) / max(1.0, w * 0.5)) ** 2 + ((yy - cy) / max(1.0, h * 0.5)) ** 2)
            # Tighter tolerance in the deep center for disconnected pixels so internal details aren't lost
            interior_tol = tol * np.clip(0.58 + 0.30 * norm_radius, 0.58, 0.88)
            interior_outer = interior_tol * 1.18 + 3.0
            interior_alpha = np.clip(
                (dist - interior_tol) / np.maximum(1.0, interior_outer - interior_tol), 0.0, 1.0
            )
            alpha = np.where(conn_dilated, edge_alpha, interior_alpha)

    final_alpha = np.round(alpha * orig_alpha * 255.0).astype(np.uint8)
    arr[..., 3] = final_alpha

    removed_ratio = float((final_alpha < 32).mean())
    return Image.fromarray(arr, "RGBA"), round(removed_ratio, 4)


def _encode_png(img: Image.Image) -> str:
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()


def _apply_alpha_full_res(orig: Image.Image, work_alpha: np.ndarray) -> Image.Image:
    """Put a cutout alpha (computed at working size) onto the ORIGINAL full-size image."""
    full = orig.convert("RGBA")
    a_img = Image.fromarray(np.clip(work_alpha * 255.0, 0, 255).astype(np.uint8), "L")
    if a_img.size != full.size:
        a_img = a_img.resize(full.size, Image.Resampling.BILINEAR)
    arr = np.asarray(full, dtype=np.uint8).copy()
    arr[..., 3] = (arr[..., 3].astype(np.float32) * (np.asarray(a_img, np.float32) / 255.0)).round().astype(np.uint8)
    return Image.fromarray(arr, "RGBA")


def _load_hint(hint_bytes: bytes | None, size: tuple[int, int]) -> np.ndarray | None:
    if not hint_bytes:
        return None
    try:
        h_img = Image.open(io.BytesIO(hint_bytes))
        if h_img.mode in ("RGBA", "LA"):
            h_img = h_img.getchannel("A")
        else:
            h_img = h_img.convert("L")
        h_img = h_img.resize(size, Image.Resampling.BILINEAR)
        mask = np.asarray(h_img, np.float32) / 255.0 > 0.5
        return mask if mask.sum() > 16 else None
    except Exception:
        return None


def _object_cutout(
    orig: Image.Image, work_img: Image.Image, hint: np.ndarray | None, steps: list[dict[str, str]],
    palette: list[dict[str, Any]], full_res: bool,
) -> dict[str, Any]:
    """Detect the main object / highlight and remove everything around it."""
    w, h = work_img.size
    alpha, info = subject_detect.detect_subject(work_img, hint)
    method = "AI object detection" if info.get("method") == "ai" else "object & highlight detection"
    if not info.get("ok"):
        steps.append({"phase": "4. Object Detection", "thought": f"Tried {method}: {info.get('reason', 'no clear object')}"})
        return {
            "status": "failed", "title": "Background detection failed",
            "reason": info.get("reason", "Could not find a clear object to keep."),
            "steps": steps, "palette": palette, "detected_color": None, "target_hexes": [],
            "width": w, "height": h,
        }
    share = info["object_share"]
    hint_note = " inside the area you selected" if info.get("used_hint") else ""
    steps.append({
        "phase": "4. Object Detection",
        "thought": (
            f"The background is not one plain color, so I used {method} instead. Found the main "
            f"object{hint_note} covering {round(share * 100, 1)}% of the picture "
            f"(confidence {round(info['confidence'] * 100)}%) and removed everything around it."
        ),
    })
    out = _apply_alpha_full_res(orig if full_res else work_img, alpha)
    removed = float((np.asarray(out.getchannel("A")) < 32).mean())
    return {
        "status": "success",
        "title": "Removed Background Around Detected Object",
        "reason": f"Kept the main object ({round(share * 100, 1)}% of the picture) using {method}.",
        "steps": steps, "palette": palette,
        "detected_color": None, "target_hexes": [],
        "removed_share": round(removed, 4),
        "image_base64": _encode_png(out),
        "width": out.width, "height": out.height,
        "method": "object", "detector": info.get("method", "classic"), "object_box": info.get("box"),
    }


def process_image(
    image_bytes: bytes,
    *,
    tolerance: float = 38.0,
    mode: str = "smart",
    force: bool = False,
    custom_hex: str | None = None,
    hint_bytes: bytes | None = None,
    full_res: bool = True,
) -> dict[str, Any]:
    """Scan an image, think & rethink whether its background should be removed,
    and return the analysis + transparent PNG (or failure details).

    Supports multi-color targeting via custom_hex (comma-separated hexes or JSON list).
    """
    if not image_bytes:
        raise ValueError("No image file provided.")

    img = Image.open(io.BytesIO(image_bytes))
    try:
        img = ImageOps.exif_transpose(img)
    except Exception:
        pass
    img.load()
    orig_w, orig_h = img.size
    # Keep huge originals manageable (8K max) while still returning full quality
    if max(orig_w, orig_h) > 8192:
        img.thumbnail((8192, 8192), Image.Resampling.LANCZOS)
        orig_w, orig_h = img.size

    # Cap working size to 1600px max dimension so processing is snappy while keeping high quality
    work_img = img.copy()
    max_dim = 1600
    if max(orig_w, orig_h) > max_dim:
        work_img.thumbnail((max_dim, max_dim), Image.Resampling.LANCZOS)
    w, h = work_img.size

    palette = _extract_palette(work_img, n=8)
    hint = _load_hint(hint_bytes, (w, h))

    # "Detect Object" mode, or the user marked the object: go straight to object detection
    if mode == "object" or hint is not None:
        steps = [{
            "phase": "1. Object Detection Mode",
            "thought": "Looking for the main object / highlight" + (" inside your selection" if hint is not None else "") + " instead of a background color.",
        }]
        return _object_cutout(img, work_img, hint, steps, palette, full_res)

    spatial = _analyze_spatial_regions(work_img, palette)
    decision = _rethink_and_decide(palette, spatial)

    # Smart mode: when the background isn't one plain color, find the object and remove around it
    if decision["status"] == "failed" and not force and not custom_hex and mode == "smart":
        decision["steps"].append({
            "phase": "3b. Rethinking (Busy Background)",
            "thought": "No plain background color to remove — switching to object & highlight detection to keep the main subject.",
        })
        obj = _object_cutout(img, work_img, None, decision["steps"], palette, full_res)
        if obj["status"] == "success":
            return obj

    # Allow manual override if the user explicitly picked one or more color swatches or clicked Force Remove
    target_list: list[tuple[tuple[int, int, int], str, str]] = []  # (rgb, kind, hex)
    if custom_hex:
        raw_hexes: list[str] = []
        custom_hex_str = custom_hex.strip()
        if custom_hex_str.startswith("[") and custom_hex_str.endswith("]"):
            try:
                import json
                parsed = json.loads(custom_hex_str)
                if isinstance(parsed, list):
                    raw_hexes = [str(x) for x in parsed]
            except Exception:
                raw_hexes = [h for h in custom_hex_str.strip("[]").split(",") if h.strip()]
        else:
            raw_hexes = [h.strip() for h in custom_hex_str.split(",") if h.strip()]

        seen = set()
        for h in raw_hexes:
            clean = h.strip()
            if not clean:
                continue
            try:
                rgb = _hex_to_rgb(clean)
                norm_hex = _rgb_to_hex(rgb)
                if norm_hex.lower() not in seen:
                    seen.add(norm_hex.lower())
                    kind = _classify_color_kind(rgb)
                    target_list.append((rgb, kind, norm_hex))
            except Exception:
                pass

    if not target_list:
        det = decision["detected_color"]
        target_rgb = (int(det["rgb"][0]), int(det["rgb"][1]), int(det["rgb"][2]))
        target_kind = det["kind"]
        target_hex = det["hex"]
        target_list.append((target_rgb, target_kind, target_hex))

    primary_rgb, primary_kind, primary_hex = target_list[0]
    target_hexes = [t[2] for t in target_list]

    if decision["status"] == "failed" and not force and not custom_hex:
        return {
            "status": "failed",
            "title": decision["title"],
            "reason": decision["reason"],
            "steps": decision["steps"],
            "palette": palette,
            "detected_color": decision["detected_color"],
            "target_hexes": [decision["detected_color"]["hex"]],
            "width": w,
            "height": h,
        }

    # Perform background removal targeting all selected colors
    cutout_img, removed_ratio = _remove_background_pixels(
        work_img,
        targets=[(t[0], t[1]) for t in target_list],
        tolerance=tolerance,
        mode=mode,
    )

    # Extra safety check during automatic mode: if removal erased >96% or <2% of the image,
    # flag as failed unless forced
    if not force and not custom_hex and (removed_ratio > 0.96 or removed_ratio < 0.02):
        decision["steps"].append(
            {
                "phase": "4. Final Cutout Verification",
                "thought": (
                    f"Wait — after testing the cutout, {round(removed_ratio * 100, 1)}% of pixels "
                    f"would be removed, which leaves no clear subject. Aborting automatic cutout!"
                ),
            }
        )
        return {
            "status": "failed",
            "title": "Background detection failed",
            "reason": (
                f"Cutout verification failed: removing {primary_hex} would erase "
                f"{round(removed_ratio * 100, 1)}% of the image."
            ),
            "steps": decision["steps"],
            "palette": palette,
            "detected_color": decision["detected_color"],
            "target_hexes": target_hexes,
            "width": w,
            "height": h,
        }

    # Double-check automatic color cutouts with the object detector: if removing this color would
    # cut into the main object (e.g. a dark shirt that touches the edge), keep the object instead.
    if mode == "smart" and not force and not custom_hex and subject_detect.ai_available():
        try:
            ai_alpha, ai_info = subject_detect.detect_subject(work_img, None)
            if ai_info.get("ok") and ai_info.get("method") == "ai":
                obj = ai_alpha > 0.5
                col_alpha = np.asarray(cutout_img.getchannel("A"), np.float32) / 255.0
                if obj.sum() > 0:
                    cut_into = float((obj & (col_alpha < 0.5)).sum()) / float(obj.sum())
                    if cut_into > 0.2:
                        decision["steps"].append({
                            "phase": "4. Object Check",
                            "thought": (
                                f"Wait — removing {primary_hex} would also erase {round(cut_into * 100)}% of the main object. "
                                f"That color is part of the subject, so I'm removing everything around the object instead."
                            ),
                        })
                        return _object_cutout(img, work_img, None, decision["steps"], palette, full_res)
        except Exception as exc:
            print(f"[BgRemover] object check skipped: {exc}")

    if full_res and (orig_w, orig_h) != (w, h):
        cutout_img = _apply_alpha_full_res(img, np.asarray(cutout_img.getchannel("A"), np.float32) / 255.0)
    b64 = _encode_png(cutout_img)

    if force or custom_hex:
        if len(target_list) > 1:
            hexes_str = ", ".join(target_hexes)
            decision["steps"].append(
                {
                    "phase": "Multi-Color Target Removal",
                    "thought": (
                        f"User targeted {len(target_list)} colors ({hexes_str}) with tolerance {int(tolerance)} "
                        f"in '{mode}' mode — removed {round(removed_ratio * 100, 1)}% of pixels."
                    ),
                }
            )
        else:
            decision["steps"].append(
                {
                    "phase": "Manual Override Applied",
                    "thought": (
                        f"User requested removal of {primary_hex} ({primary_kind}) with tolerance {int(tolerance)} "
                        f"in '{mode}' mode — removed {round(removed_ratio * 100, 1)}% of pixels."
                    ),
                }
            )

    title_str = (
        f"Removed {len(target_list)} Target Colors ({', '.join(target_hexes)})"
        if len(target_list) > 1
        else (
            f"Removed {primary_kind} ({primary_hex})"
            if (force or custom_hex)
            else decision["title"]
        )
    )

    return {
        "status": "success",
        "title": title_str,
        "reason": decision["reason"],
        "steps": decision["steps"],
        "palette": palette,
        "detected_color": {
            **decision["detected_color"],
            "hex": primary_hex,
            "rgb": list(primary_rgb),
            "kind": primary_kind,
        },
        "target_hexes": target_hexes,
        "removed_share": removed_ratio,
        "image_base64": b64,
        "width": cutout_img.width,
        "height": cutout_img.height,
        "method": "color",
    }
