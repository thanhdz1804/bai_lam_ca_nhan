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


def extract_foreground_mask(crop_bgr: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """
    Separate text ink pixels from local background pixels, handling BOTH
    dark text on light background AND light/white text on dark colored header cells.
    Returns (fg_mask_uint8_255, fg_bgr_median, bg_bgr_median).
    """
    h, w = crop_bgr.shape[:2]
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
        # Dark text on light background
        _, mask = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
    else:
        # Light/white text on dark colored background (e.g. navy table header)
        _, mask = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)

    fg_pixels = crop_bgr[mask > 0]
    bg_pixels = crop_bgr[mask == 0]

    fg_bgr = np.median(fg_pixels, axis=0) if len(fg_pixels) > 0 else np.array([17, 17, 17])
    bg_bgr = np.median(bg_pixels, axis=0) if len(bg_pixels) > 0 else np.array([255, 255, 255])

    # Snap near-black neutral ink (anti-aliased charcoal) to clean #111111
    chroma = float(np.max(fg_bgr) - np.min(fg_bgr))
    if fg_bgr[0] < 72 and fg_bgr[1] < 72 and fg_bgr[2] < 72 and chroma < 18.0:
        fg_bgr = np.array([17, 17, 17])
    # Snap near-white ink on dark bg to crisp #FFFFFF
    if bg_luma < 128.0 and fg_bgr[0] > 210 and fg_bgr[1] > 210 and fg_bgr[2] > 210:
        fg_bgr = np.array([255, 255, 255])

    return mask, fg_bgr, bg_bgr


def measure_glyph_cap_height(fg_mask: np.ndarray) -> float:
    """
    Measure median primary character height (excluding tiny Vietnamese diacritics & noise).
    """
    h, w = fg_mask.shape[:2]
    num_labels, _, stats, _ = cv2.connectedComponentsWithStats(fg_mask, connectivity=8)
    heights = []
    for i in range(1, num_labels):
        cw = stats[i, cv2.CC_STAT_WIDTH]
        ch = stats[i, cv2.CC_STAT_HEIGHT]
        area = stats[i, cv2.CC_STAT_AREA]
        # Filter out dots/diacritics/specks and full-width underlines
        if ch >= max(6, int(h * 0.28)) and ch <= int(h * 0.96) and cw < w * 0.7 and area >= 10:
            heights.append(float(ch))
    if not heights:
        return float(h) * 0.72
    # Use 75th percentile to approximate cap/ascender height rather than small 'a'/'e' or accents
    return float(np.percentile(heights, 75))


def detect_bold(fg_mask: np.ndarray, char_height: float) -> bool:
    """
    Estimate stroke width via Euclidean distance transform normalized by character height.
    Bold fonts have significantly thicker stroke-to-height ratios than regular fonts.
    """
    if char_height < 8.0 or cv2.countNonZero(fg_mask) < 20:
        return False
    dist = cv2.distanceTransform(fg_mask, cv2.DIST_L2, 5)
    nonzero = dist[dist > 0]
    if nonzero.size < 12:
        return False
    # 85th percentile of distance transform approximates half-stroke width of main stems
    half_stroke = float(np.percentile(nonzero, 85))
    stroke_width = half_stroke * 2.0
    stroke_ratio = stroke_width / max(char_height, 1.0)

    # Also check vertical ink density inside tight glyph bounding box
    ys, xs = np.where(fg_mask > 0)
    if ys.size == 0:
        return False
    tight_area = max(1, (ys.max() - ys.min() + 1) * (xs.max() - xs.min() + 1))
    fill_ratio = float(ys.size) / float(tight_area)

    # Tuned empirically across Liberation Serif/Sans, DejaVu, Times New Roman, Arial at 9-24pt
    if stroke_ratio >= 0.172:
        return True
    if stroke_ratio >= 0.155 and fill_ratio >= 0.34:
        return True
    return False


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
        # Focus on tall upright strokes / letters
        if ch >= 12 and cw >= 4 and ch >= cw * 1.05 and area >= 25:
            x = stats[i, cv2.CC_STAT_LEFT]
            y = stats[i, cv2.CC_STAT_TOP]
            comp = (labels[y : y + ch, x : x + cw] == i).astype(np.uint8)
            m = cv2.moments(comp)
            if m["mu02"] > 1e-3:
                # Positive shear means top shifts right relative to bottom (standard right-leaning italic)
                shear = -m["mu11"] / m["mu02"]
                if -0.5 <= shear <= 0.6:
                    slants.append(shear)

    if len(slants) < 3:
        return False
    median_shear = float(np.median(slants))
    return median_shear > 0.145


def detect_underline(crop_bgr: np.ndarray, fg_mask: np.ndarray) -> bool:
    """
    Check for a long continuous horizontal stroke in the bottom 16% of the text line box.
    """
    h, w = fg_mask.shape[:2]
    if w < 30 or h < 14:
        return False
    bottom_band = fg_mask[int(h * 0.84) :, :]
    if bottom_band.size == 0:
        return False
    row_fill = np.mean(bottom_band > 0, axis=1)
    max_fill = float(np.max(row_fill))
    # True underline covers >= 80% of line width in bottom band without gaps
    return max_fill >= 0.80


def classify_font_family(fg_mask: np.ndarray, text: str) -> str:
    """
    Classify font family offline using OpenCV glyph geometry:
    - Monospace ('Courier New'): uniform character horizontal pitch across alphabetic text
    - Serif ('Times New Roman'): terminal flares at top/bottom bands vs middle stem
    - Sans-Serif ('Arial'): uniform stem thickness top-to-bottom
    """
    h, w = fg_mask.shape[:2]
    num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(fg_mask, connectivity=8)

    widths = []
    flare_ratios = []

    for i in range(1, num_labels):
        cw = stats[i, cv2.CC_STAT_WIDTH]
        ch = stats[i, cv2.CC_STAT_HEIGHT]
        area = stats[i, cv2.CC_STAT_AREA]
        if ch >= max(12, int(h * 0.4)) and cw >= 4 and area >= 24:
            widths.append(float(cw))
            x = stats[i, cv2.CC_STAT_LEFT]
            y = stats[i, cv2.CC_STAT_TOP]
            comp = (labels[y : y + ch, x : x + cw] == i).astype(np.uint8)

            # Compare horizontal ink span at top & bottom edges (serif feet) vs mid-height
            top_band = comp[: max(2, int(ch * 0.16)), :]
            mid_band = comp[int(ch * 0.38) : max(int(ch * 0.38) + 2, int(ch * 0.62)), :]
            bot_band = comp[int(ch * 0.84) :, :]

            def band_span(b: np.ndarray) -> float:
                cols = np.where(np.any(b > 0, axis=0))[0]
                return float(cols[-1] - cols[0] + 1) if cols.size > 0 else 0.0

            mid_s = band_span(mid_band)
            bot_s = band_span(bot_band)
            top_s = band_span(top_band)
            if mid_s >= 3.0 and (bot_s > 0 or top_s > 0):
                # Narrow vertical stems with wide feet (I, l, r, T, n, m, h, 1) have high foot-to-mid ratio in serif
                if cw <= ch * 0.85:
                    flare_ratios.append(max(bot_s, top_s) / mid_s)

    # Check monospace only on predominantly alphabetic lines (digits are tabular-width even in Arial/Times)
    alpha_chars = [c for c in text if c.isalpha()]
    digit_chars = [c for c in text if c.isdigit()]
    if len(widths) >= 10 and len(alpha_chars) >= 10 and len(alpha_chars) > len(digit_chars) * 2:
        cv_width = float(np.std(widths) / max(np.mean(widths), 1.0))
        if cv_width < 0.11:
            return "Courier New"

    if len(flare_ratios) >= 4:
        p75_flare = float(np.percentile(flare_ratios, 75))
        if p75_flare >= 1.28:
            return "Times New Roman"

    if len(flare_ratios) >= 3 and float(np.median(flare_ratios)) >= 1.19:
        return "Times New Roman"
    return "Arial"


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
    img_h, img_w = color_bgr.shape[:2]
    pad = 3
    x1 = max(0, bbox.x - pad)
    y1 = max(0, bbox.y - pad)
    x2 = min(img_w, bbox.x + bbox.w + pad)
    y2 = min(img_h, bbox.y + bbox.h + pad)

    if x2 - x1 < 4 or y2 - y1 < 4:
        return TextStyle(font_family=default_font_family or "Times New Roman")

    crop = color_bgr[y1:y2, x1:x2]
    fg_mask, fg_bgr, _ = extract_foreground_mask(crop)

    char_h_px = measure_glyph_cap_height(fg_mask)
    px_per_pt = max(0.5, float(page_width_px) / float(page_width_pt))
    # Cap height is ~0.70 of nominal em font size in points
    raw_pt = (char_h_px / px_per_pt) / 0.70
    font_size = quantize_font_size(raw_pt)

    is_bold = detect_bold(fg_mask, char_h_px)
    is_italic = detect_italic(fg_mask)
    is_underline = detect_underline(crop, fg_mask)
    hex_color = bgr_to_hex(fg_bgr)

    detected_family = classify_font_family(fg_mask, text)
    # If line is very short (< 5 chars), inherit document dominant font family for visual consistency
    font_family = detected_family if len(text.strip()) >= 5 else (default_font_family or detected_family)

    # Alignment relative to container (page content box or table cell)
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

    return TextStyle(
        font_family=font_family,
        font_size=font_size,
        bold=is_bold,
        italic=is_italic,
        underline=is_underline,
        color=hex_color,
        align=align,  # type: ignore[arg-type]
    )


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
