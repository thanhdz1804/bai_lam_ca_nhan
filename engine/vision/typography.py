from __future__ import annotations

import cv2
import numpy as np
from models import BoundingBox, TextStyle

STANDARD_FONT_SIZES = [8.0, 9.0, 10.0, 11.0, 12.0, 13.0, 14.0, 16.0, 18.0, 20.0, 22.0, 24.0, 28.0, 32.0, 36.0]


def bgr_to_hex(bgr: tuple[int, int, int] | np.ndarray) -> str:
    b, g, r = int(bgr[0]), int(bgr[1]), int(bgr[2])
    return f"#{r:02X}{g:02X}{b:02X}"


def quantize_font_size(pt: float) -> float:
    pt = max(8.0, min(36.0, pt))
    return min(STANDARD_FONT_SIZES, key=lambda s: abs(s - pt))


from dataclasses import dataclass


@dataclass
class LineStyleMetrics:
    style: TextStyle
    cap_height_px: float
    stroke_ap_ratio: float
    hrun_ratio: float
    serif_flare: float
    narrow_stem_count: int


def extract_foreground_mask(crop_bgr: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """
    Separate text ink pixels from local background pixels, handling BOTH
    dark text on light background AND light/white text on dark colored header cells.
    Uses the true core-ink quartile (ignoring anti-aliased edge fringes) for crisp ink colors.
    Returns (fg_mask_uint8_255, fg_bgr_core, bg_bgr_median).
    """
    gray = cv2.cvtColor(crop_bgr, cv2.COLOR_BGR2GRAY)

    # Sample border pixels to estimate local background luminance
    border_pixels = np.concatenate([
        gray[0, :],
        gray[-1, :],
        gray[:, 0],
        gray[:, -1],
    ])
    bg_luma = float(np.median(border_pixels)) if border_pixels.size else 255.0

    # Otsu threshold on crop
    if np.std(gray) < 6.0:
        empty = np.zeros_like(gray, dtype=np.uint8)
        bg_med = np.median(crop_bgr.reshape(-1, 3), axis=0)
        return empty, np.array([17, 17, 17]), bg_med

    if bg_luma >= 128.0:
        _, mask = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
    else:
        _, mask = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)

    fg_pixels = crop_bgr[mask > 0]
    fg_gray = gray[mask > 0]
    bg_pixels = crop_bgr[mask == 0]

    if len(fg_pixels) > 0:
        # Sample darkest 12% core ink pixels on light bg (or brightest 12% on dark bg)
        # so blurry low-res gray edges never wash #111111 out to #606060 or #455555
        if bg_luma >= 128.0:
            cutoff = float(np.percentile(fg_gray, 12))
            core_pixels = fg_pixels[fg_gray <= cutoff]
        else:
            cutoff = float(np.percentile(fg_gray, 88))
            core_pixels = fg_pixels[fg_gray >= cutoff]
        fg_bgr = np.median(core_pixels, axis=0) if len(core_pixels) > 0 else np.median(fg_pixels, axis=0)
    else:
        fg_bgr = np.array([17, 17, 17])

    bg_bgr = np.median(bg_pixels, axis=0) if len(bg_pixels) > 0 else np.array([255, 255, 255])

    # Snap neutral dark gray/charcoal core ink to crisp #111111 while preserving genuine colors
    chroma = float(np.max(fg_bgr) - np.min(fg_bgr))
    max_c = float(np.max(fg_bgr))
    if bg_luma >= 128.0 and max_c < 105.0 and chroma < 21.0:
        fg_bgr = np.array([17, 17, 17])
    if bg_luma < 128.0 and float(np.min(fg_bgr)) > 195.0 and chroma < 24.0:
        fg_bgr = np.array([255, 255, 255])

    return mask, fg_bgr, bg_bgr


def measure_glyph_cap_height(fg_mask: np.ndarray) -> float:
    """
    Measure upper cap/ascender character height (excluding tiny Vietnamese diacritics & speckles).
    """
    h, w = fg_mask.shape[:2]
    num_labels, _, stats, _ = cv2.connectedComponentsWithStats(fg_mask, connectivity=8)
    heights = []
    for i in range(1, num_labels):
        cw = stats[i, cv2.CC_STAT_WIDTH]
        ch = stats[i, cv2.CC_STAT_HEIGHT]
        area = stats[i, cv2.CC_STAT_AREA]
        if ch >= max(6, int(h * 0.30)) and ch <= int(h * 0.96) and cw < w * 0.65 and area >= 10:
            heights.append(float(ch))
    if not heights:
        return float(h) * 0.72
    return float(np.percentile(heights, 88))


def _compute_tight_ink_metrics(
    crop_bgr: np.ndarray, fg_mask: np.ndarray, fallback_h: float
) -> tuple[float, float, float, np.ndarray]:
    """
    Compute scale-invariant optical ink stroke mass ratio (`2 * InkMass / border_px / tight_cap_h`),
    horizontal stroke run-length ratio, halo-free tight cap height, and the tight `t40` mask.
    Separates Regular (~0.098-0.112) from Bold (~0.142-0.183) with zero JPEG/upscale blur confusion!
    """
    if cv2.countNonZero(fg_mask) < 18:
        return 0.105, 0.13, fallback_h, fg_mask

    gray = cv2.cvtColor(crop_bgr, cv2.COLOR_BGR2GRAY)
    border = np.concatenate([gray[0, :], gray[-1, :], gray[:, 0], gray[:, -1]])
    bg_luma = float(np.median(border)) if border.size else 255.0
    ink_vals = gray[fg_mask > 0]
    if ink_vals.size == 0:
        return 0.105, 0.13, fallback_h, fg_mask

    if bg_luma >= 128.0:
        core_luma = float(np.percentile(ink_vals, 15))
        thresh = core_luma + 0.40 * max(10.0, bg_luma - core_luma)
        tight = gray <= thresh
        ink_mass = float(np.sum(np.maximum(0.0, bg_luma - gray[fg_mask > 0])) / max(bg_luma, 1.0))
    else:
        core_luma = float(np.percentile(ink_vals, 85))
        thresh = core_luma - 0.40 * max(10.0, core_luma - bg_luma)
        tight = gray >= thresh
        ink_mass = float(np.sum(np.maximum(0.0, gray[fg_mask > 0] - bg_luma)) / max(255.0 - bg_luma, 1.0))

    tight_u8 = (tight.astype(np.uint8)) * 255
    tight_h = measure_glyph_cap_height(tight_u8) if cv2.countNonZero(tight_u8) >= 16 else fallback_h
    if float(np.sum(tight)) < 14.0 or tight_h < 6.0:
        return 0.105, 0.13, tight_h, (tight_u8 if cv2.countNonZero(tight_u8) >= 16 else fg_mask)

    up_z = np.pad(~tight[:-1, :], ((1, 0), (0, 0)), constant_values=True)
    dn_z = np.pad(~tight[1:, :], ((0, 1), (0, 0)), constant_values=True)
    lf_z = np.pad(~tight[:, :-1], ((0, 0), (1, 0)), constant_values=True)
    rt_z = np.pad(~tight[:, 1:], ((0, 0), (0, 1)), constant_values=True)
    border_px = float(np.sum(tight & (up_z | dn_z | lf_z | rt_z)))
    mass_ratio = (2.0 * ink_mass / max(1.0, border_px)) / max(tight_h, 1.0)

    # Mid-stem horizontal stroke run lengths
    ch = tight.shape[0]
    band = tight[int(ch * 0.30) : max(int(ch * 0.30) + 1, int(ch * 0.72)), :]
    runs: list[int] = []
    for row in band:
        padded = np.concatenate(([False], row, [False]))
        diffs = np.diff(padded.astype(np.int8))
        starts = np.where(diffs == 1)[0]
        ends = np.where(diffs == -1)[0]
        runs.extend((ends - starts).tolist())

    med_run = float(np.percentile(runs, 60)) if len(runs) >= 4 else 0.0
    hrun_ratio = med_run / max(tight_h, 1.0)
    return mass_ratio, hrun_ratio, tight_h, tight_u8


def detect_bold(
    fg_mask: np.ndarray,
    char_height: float,
    crop_bgr: np.ndarray | None = None,
    font_family: str = "Times New Roman",
) -> bool:
    if crop_bgr is not None:
        mass_ratio, hrun_ratio, _, _ = _compute_tight_ink_metrics(crop_bgr, fg_mask, char_height)
        if mass_ratio >= 0.128:
            return True
        if mass_ratio >= 0.122 and hrun_ratio >= 0.172:
            return True
        return False

    if char_height < 8.0 or cv2.countNonZero(fg_mask) < 20:
        return False
    dist = cv2.distanceTransform(fg_mask, cv2.DIST_L2, 5)
    nonzero = dist[dist > 0]
    if nonzero.size < 12:
        return False
    stroke_ratio = (float(np.percentile(nonzero, 85)) * 2.0) / max(char_height, 1.0)
    return stroke_ratio >= 0.19


def detect_italic(fg_mask: np.ndarray) -> bool:
    """
    Detect italic slant by measuring the median horizontal shear (-mu11 / mu02)
    of taller glyph components (stems lean to the right: positive shear).
    """
    num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(fg_mask, connectivity=8)
    slants = []
    for i in range(1, num_labels):
        cw = stats[i, cv2.CC_STAT_WIDTH]
        ch = stats[i, cv2.CC_STAT_HEIGHT]
        area = stats[i, cv2.CC_STAT_AREA]
        if ch >= 12 and cw >= 4 and ch >= cw * 1.05 and area >= 25:
            x = stats[i, cv2.CC_STAT_LEFT]
            y = stats[i, cv2.CC_STAT_TOP]
            comp = (labels[y : y + ch, x : x + cw] == i).astype(np.uint8)
            m = cv2.moments(comp)
            if m["mu02"] > 1e-3:
                shear = -m["mu11"] / m["mu02"]
                if -0.5 <= shear <= 0.6:
                    slants.append(shear)

    if len(slants) < 5:
        return False
    median_shear = float(np.median(slants))
    return median_shear > 0.122


def detect_underline(crop_bgr: np.ndarray, fg_mask: np.ndarray) -> bool:
    h, w = fg_mask.shape[:2]
    if w < 30 or h < 14:
        return False
    bottom_band = fg_mask[int(h * 0.85) :, :]
    if bottom_band.size == 0:
        return False
    row_fill = np.mean(bottom_band > 0, axis=1)
    return float(np.max(row_fill)) >= 0.82


def _measure_font_features(fg_mask: np.ndarray, text: str) -> tuple[str, float, int]:
    h, w = fg_mask.shape[:2]
    num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(fg_mask, connectivity=8)

    widths = []
    bot_ratios = []

    for i in range(1, num_labels):
        cw = stats[i, cv2.CC_STAT_WIDTH]
        ch = stats[i, cv2.CC_STAT_HEIGHT]
        area = stats[i, cv2.CC_STAT_AREA]
        if cw < w * 0.5 and ch >= max(11, int(h * 0.35)) and cw >= 4 and area >= 20:
            widths.append(float(cw))
            x = stats[i, cv2.CC_STAT_LEFT]
            y = stats[i, cv2.CC_STAT_TOP]
            comp = (labels[y : y + ch, x : x + cw] == i).astype(np.uint8)
            row_ink = np.sum(comp, axis=1)

            mid_start = int(ch * 0.35)
            mid_end = max(mid_start + 1, int(ch * 0.65))
            bot_start = int(ch * 0.82)
            bot_end = max(bot_start + 1, ch)

            mid_ink = float(np.median(row_ink[mid_start:mid_end]))
            bot_ink = float(np.max(row_ink[bot_start:bot_end]))
            if mid_ink >= 2.0:
                ratio_b = bot_ink / mid_ink
                if 0.6 <= ratio_b <= 2.6:
                    bot_ratios.append(ratio_b)

    alpha_chars = [c for c in text if c.isalpha()]
    digit_chars = [c for c in text if c.isdigit()]
    if len(widths) >= 10 and len(alpha_chars) >= 10 and len(alpha_chars) > len(digit_chars) * 2 and not text.strip().isupper():
        cv_width = float(np.std(widths) / max(np.mean(widths), 1.0))
        if cv_width < 0.11:
            return "Courier New", 1.0, len(bot_ratios)

    n = len(bot_ratios)
    if n == 0:
        return "Arial", 1.0, 0

    serif_frac = sum(1 for r in bot_ratios if r >= 1.32) / n
    p70_bot = float(np.percentile(bot_ratios, 70))
    if (
        (n >= 8 and serif_frac >= 0.57)
        or (n >= 30 and len(alpha_chars) > len(digit_chars) * 3 and serif_frac >= 0.52 and p70_bot >= 1.52)
        or (3 <= n < 8 and serif_frac >= 0.57 and p70_bot >= 1.45)
    ):
        return "Times New Roman", p70_bot, n
    return "Arial", p70_bot, n


def classify_font_family(fg_mask: np.ndarray, text: str) -> str:
    family, _, _ = _measure_font_features(fg_mask, text)
    return family


def analyze_line_typography_detailed(
    color_bgr: np.ndarray,
    bbox: BoundingBox,
    text: str,
    page_width_px: int,
    page_width_pt: float,
    container_x: int = 0,
    container_w: int | None = None,
    default_font_family: str | None = None,
) -> LineStyleMetrics:
    img_h, img_w = color_bgr.shape[:2]
    pad = 3
    x1 = max(0, bbox.x - pad)
    y1 = max(0, bbox.y - pad)
    x2 = min(img_w, bbox.x + bbox.w + pad)
    y2 = min(img_h, bbox.y + bbox.h + pad)

    if x2 - x1 < 4 or y2 - y1 < 4:
        return LineStyleMetrics(
            style=TextStyle(font_family=default_font_family or "Times New Roman"),
            cap_height_px=16.0,
            stroke_ap_ratio=0.105,
            hrun_ratio=0.13,
            serif_flare=1.0,
            narrow_stem_count=0,
        )

    crop = color_bgr[y1:y2, x1:x2]
    fg_mask, fg_bgr, _ = extract_foreground_mask(crop)

    fallback_h = measure_glyph_cap_height(fg_mask)
    mass_ratio, hrun_ratio, char_h_px, tight_u8 = _compute_tight_ink_metrics(crop, fg_mask, fallback_h)
    serif_mask = tight_u8 if cv2.countNonZero(tight_u8) >= 16 else fg_mask
    detected_family, flare, stem_cnt = _measure_font_features(serif_mask, text)
    if stem_cnt < 3 and cv2.countNonZero(fg_mask) >= 16:
        detected_family, flare, stem_cnt = _measure_font_features(fg_mask, text)
    if default_font_family and (len(text.strip()) < 16 or stem_cnt < 5):
        if detected_family != default_font_family and flare < 1.35:
            font_family = default_font_family
        else:
            font_family = detected_family
    else:
        font_family = detected_family
    px_per_pt = max(0.5, float(page_width_px) / float(page_width_pt))
    cap_factor = 0.735 if font_family == "Arial" else 0.695
    raw_pt = (char_h_px / px_per_pt) / cap_factor
    font_size = quantize_font_size(raw_pt)

    is_bold = (mass_ratio >= 0.128) or (mass_ratio >= 0.122 and hrun_ratio >= 0.172)
    is_italic = detect_italic(fg_mask)
    is_underline = detect_underline(crop, fg_mask)
    hex_color = bgr_to_hex(fg_bgr)

    cw = container_w if container_w and container_w > 0 else page_width_px
    left_gap = max(0, bbox.x - container_x)
    right_gap = max(0, (container_x + cw) - (bbox.x + bbox.w))
    line_center = (bbox.x + bbox.w / 2.0) - container_x
    container_center = cw / 2.0

    align: str = "left"
    width_ratio = bbox.w / max(float(cw), 1.0)
    if width_ratio >= 0.86 and left_gap < cw * 0.08 and right_gap < cw * 0.08:
        align = "justify" if len(text.strip()) > 45 else "left"
    elif abs(line_center - container_center) <= cw * 0.055 and left_gap > cw * 0.08 and right_gap > cw * 0.08:
        align = "center"
    elif right_gap < cw * 0.09 and left_gap > cw * 0.25:
        align = "right"
    else:
        align = "left"

    return LineStyleMetrics(
        style=TextStyle(
            font_family=font_family,
            font_size=font_size,
            bold=is_bold,
            italic=is_italic,
            underline=is_underline,
            color=hex_color,
            align=align,  # type: ignore[arg-type]
        ),
        cap_height_px=char_h_px,
        stroke_ap_ratio=mass_ratio,
        hrun_ratio=hrun_ratio,
        serif_flare=flare,
        narrow_stem_count=stem_cnt,
    )


def analyze_line_typography(
    color_bgr: np.ndarray,
    bbox: BoundingBox,
    text: str,
    page_width_px: int,
    page_width_pt: float,
    container_x: int = 0,
    container_w: int | None = None,
    default_font_family: str | None = None,
) -> TextStyle:
    """
    Analyze exact visual typography (font family, pt size, bold, italic, underline, color, alignment)
    directly from the OpenCV image crop of a text line or run.
    """
    return analyze_line_typography_detailed(
        color_bgr=color_bgr,
        bbox=bbox,
        text=text,
        page_width_px=page_width_px,
        page_width_pt=page_width_pt,
        container_x=container_x,
        container_w=container_w,
        default_font_family=default_font_family,
    ).style


def sample_cell_background_color(color_bgr: np.ndarray, bbox: BoundingBox) -> str | None:
    """
    Sample dominant background color inside a table cell while ignoring text ink and border lines.
    Returns hex #RRGGBB if noticeably tinted/colored, or None if pure white.
    """
    img_h, img_w = color_bgr.shape[:2]
    inset_x = max(3, int(bbox.w * 0.06))
    inset_y = max(3, int(bbox.h * 0.10))
    x1 = min(img_w - 1, max(0, bbox.x + inset_x))
    y1 = min(img_h - 1, max(0, bbox.y + inset_y))
    x2 = min(img_w, max(x1 + 2, bbox.x + bbox.w - inset_x))
    y2 = min(img_h, max(y1 + 2, bbox.y + bbox.h - inset_y))

    crop = color_bgr[y1:y2, x1:x2]
    if crop.size == 0:
        return None

    # Sample top/bottom/left/right inner rim of cell (rarely covered by text)
    rim = np.concatenate([
        crop[0:min(4, crop.shape[0]), :, :].reshape(-1, 3),
        crop[max(0, crop.shape[0] - 4):, :, :].reshape(-1, 3),
        crop[:, 0:min(4, crop.shape[1]), :].reshape(-1, 3),
        crop[:, max(0, crop.shape[1] - 4):, :].reshape(-1, 3),
    ], axis=0)
    if rim.size == 0:
        return None

    med = np.median(rim, axis=0)
    # Near-white background -> None (transparent)
    if med[0] > 240 and med[1] > 240 and med[2] > 240:
        return None
    return bgr_to_hex(med)
