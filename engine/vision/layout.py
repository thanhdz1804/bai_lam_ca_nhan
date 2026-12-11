from __future__ import annotations

from dataclasses import dataclass, field
import cv2
import numpy as np
from models import BoundingBox
from .typography import bgr_to_hex, sample_cell_background_color


@dataclass
class DetectedCell:
    row: int
    col: int
    rowspan: int
    colspan: int
    bbox: BoundingBox
    bg_color: str | None


@dataclass
class DetectedTable:
    bbox: BoundingBox
    xs: list[int]
    ys: list[int]
    cells: list[DetectedCell]
    border_color: str = "#222222"
    border_style: str = "all"  # "all" | "horizontal" | "none"


@dataclass
class DetectedDivider:
    bbox: BoundingBox
    color: str = "#222222"
    thickness_pt: float = 1.0


@dataclass
class DetectedVisualRegion:
    bbox: BoundingBox
    image_bgr: np.ndarray
    label: str = "stamp"


@dataclass
class LayoutStructures:
    tables: list[DetectedTable] = field(default_factory=list)
    dividers: list[DetectedDivider] = field(default_factory=list)
    visual_regions: list[DetectedVisualRegion] = field(default_factory=list)


def _cluster_coords(coords: list[int], tol: int = 10) -> list[int]:
    if not coords:
        return []
    coords = sorted(coords)
    clusters: list[list[int]] = [[coords[0]]]
    for c in coords[1:]:
        if c - clusters[-1][-1] <= tol:
            clusters[-1].append(c)
        else:
            clusters.append([c])
    return [int(round(sum(cl) / len(cl))) for cl in clusters]


def _extract_grid_masks(binary_inv: np.ndarray, color_bgr: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """
    Extract horizontal and vertical structural lines using morphological opening +
    directional Sobel gradients (tuned to also capture subtle light-gray Excel gridlines).
    """
    h, w = binary_inv.shape[:2]
    gray = cv2.cvtColor(color_bgr, cv2.COLOR_BGR2GRAY)

    sobel_y = cv2.Sobel(gray, cv2.CV_16S, 0, 1, ksize=3)
    sobel_x = cv2.Sobel(gray, cv2.CV_16S, 1, 0, ksize=3)
    abs_y = cv2.convertScaleAbs(sobel_y)
    abs_x = cv2.convertScaleAbs(sobel_x)
    # Threshold 18 captures faint light-gray Excel gridlines (#D4D4D4) cleanly
    _, edge_h = cv2.threshold(abs_y, 18, 255, cv2.THRESH_BINARY)
    _, edge_v = cv2.threshold(abs_x, 18, 255, cv2.THRESH_BINARY)

    # Remove solid filled color blocks (like dark navy table headers) so only thin lines remain
    solid_fill = cv2.morphologyEx(
        binary_inv,
        cv2.MORPH_OPEN,
        cv2.getStructuringElement(cv2.MORPH_RECT, (16, 16)),
    )
    thin_ink = cv2.subtract(binary_inv, cv2.dilate(solid_fill, cv2.getStructuringElement(cv2.MORPH_RECT, (5, 5))))

    comb_h = cv2.bitwise_or(thin_ink, edge_h)
    comb_v = cv2.bitwise_or(thin_ink, edge_v)

    h_kernel_len = max(36, w // 18)
    v_kernel_len = max(28, h // 28)

    h_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (h_kernel_len, 1))
    v_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (1, v_kernel_len))

    h_lines = cv2.morphologyEx(comb_h, cv2.MORPH_OPEN, h_kernel, iterations=1)
    v_lines = cv2.morphologyEx(comb_v, cv2.MORPH_OPEN, v_kernel, iterations=1)

    h_lines = cv2.dilate(h_lines, cv2.getStructuringElement(cv2.MORPH_RECT, (5, 3)), iterations=1)
    v_lines = cv2.dilate(v_lines, cv2.getStructuringElement(cv2.MORPH_RECT, (3, 5)), iterations=1)
    return h_lines, v_lines


def _sample_border_color(color_bgr: np.ndarray, table_mask: np.ndarray, bbox: BoundingBox) -> str:
    crop_bgr = color_bgr[bbox.y : bbox.y + bbox.h, bbox.x : bbox.x + bbox.w]
    crop_m = table_mask[bbox.y : bbox.y + bbox.h, bbox.x : bbox.x + bbox.w]
    px = crop_bgr[crop_m > 0]
    if len(px) == 0:
        return "#333333"
    luma = 0.114 * px[:, 0] + 0.587 * px[:, 1] + 0.299 * px[:, 2]
    thresh = np.percentile(luma, 35)
    dark_px = px[luma <= thresh]
    med = np.median(dark_px, axis=0) if len(dark_px) > 0 else np.median(px, axis=0)
    if med[0] < 60 and med[1] < 60 and med[2] < 60:
        return "#222222"
    return bgr_to_hex(med)


def _has_edge(line_mask: np.ndarray, x1: int, y1: int, x2: int, y2: int, band: int = 5) -> bool:
    h, w = line_mask.shape[:2]
    if abs(y2 - y1) <= abs(x2 - x1):
        xa, xb = max(0, min(x1, x2) + 4), min(w, max(x1, x2) - 4)
        ya, yb = max(0, y1 - band), min(h, y1 + band + 1)
        if xb <= xa or yb <= ya:
            return True
        strip = line_mask[ya:yb, xa:xb]
        col_hit = np.any(strip > 0, axis=0)
        return float(np.mean(col_hit)) >= 0.48
    else:
        ya, yb = max(0, min(y1, y2) + 4), min(h, max(y1, y2) - 4)
        xa, xb = max(0, x1 - band), min(w, x1 + band + 1)
        if yb <= ya or xb <= xa:
            return True
        strip = line_mask[ya:yb, xa:xb]
        row_hit = np.any(strip > 0, axis=1)
        return float(np.mean(row_hit)) >= 0.48


def _build_table_cells(
    color_bgr: np.ndarray,
    h_lines: np.ndarray,
    v_lines: np.ndarray,
    xs: list[int],
    ys: list[int],
    check_merges: bool = True,
) -> list[DetectedCell]:
    n_rows = len(ys) - 1
    n_cols = len(xs) - 1
    visited = [[False] * n_cols for _ in range(n_rows)]
    cells: list[DetectedCell] = []

    for r in range(n_rows):
        for c in range(n_cols):
            if visited[r][c]:
                continue

            colspan = 1
            if check_merges:
                while c + colspan < n_cols:
                    vx = xs[c + colspan]
                    if not _has_edge(v_lines, vx, ys[r], vx, ys[r + 1]):
                        colspan += 1
                    else:
                        break

            rowspan = 1
            if check_merges:
                while r + rowspan < n_rows:
                    hy = ys[r + rowspan]
                    can_merge_down = True
                    for cc in range(c, c + colspan):
                        if _has_edge(h_lines, xs[cc], hy, xs[cc + 1], hy) or visited[r + rowspan][cc]:
                            can_merge_down = False
                            break
                    if can_merge_down:
                        rowspan += 1
                    else:
                        break

            for rr in range(r, r + rowspan):
                for cc in range(c, c + colspan):
                    visited[rr][cc] = True

            bbox = BoundingBox(
                x=xs[c],
                y=ys[r],
                w=xs[c + colspan] - xs[c],
                h=ys[r + rowspan] - ys[r],
            )
            bg_color = sample_cell_background_color(color_bgr, bbox)
            cells.append(
                DetectedCell(
                    row=r,
                    col=c,
                    rowspan=rowspan,
                    colspan=colspan,
                    bbox=bbox,
                    bg_color=bg_color,
                )
            )

    return cells


def _infer_column_xs_from_ink(
    binary_inv: np.ndarray,
    tx: int,
    ty: int,
    tw: int,
    ys: list[int],
) -> list[int]:
    """
    For horizontal-only bordered tables (no vertical lines), infer column dividers by
    analyzing vertical whitespace gutters across the data rows.
    """
    if len(ys) < 3:
        return [tx, tx + tw]
    sub = binary_inv[ys[0] + 4 : ys[-1] - 4, tx : tx + tw]
    if sub.size == 0:
        return [tx, tx + tw]
    # Vertical projection of ink density across table height
    col_density = np.mean(sub > 0, axis=0)
    # Gutter regions have very low ink density across all rows (< 2.5%)
    empty_cols = col_density < 0.025
    gutters: list[int] = []
    in_gutter = False
    g_start = 0
    min_gutter_w = max(14, int(tw * 0.018))
    for x in range(tw):
        if empty_cols[x]:
            if not in_gutter:
                in_gutter = True
                g_start = x
        else:
            if in_gutter:
                g_len = x - g_start
                if g_len >= min_gutter_w and g_start > 16 and x < tw - 16:
                    gutters.append(tx + (g_start + x) // 2)
                in_gutter = False
    xs = [tx] + gutters + [tx + tw]
    xs = [xs[0]] + [x for i, x in enumerate(xs[1:], 1) if x - xs[i - 1] >= 28]
    return xs


def detect_layout_structures(
    color_bgr: np.ndarray,
    binary_inv: np.ndarray,
    page_width_pt: float,
) -> LayoutStructures:
    h, w = binary_inv.shape[:2]
    h_lines, v_lines = _extract_grid_masks(binary_inv, color_bgr)
    grid_mask = cv2.bitwise_or(h_lines, v_lines)
    intersections = cv2.bitwise_and(h_lines, v_lines)

    structures = LayoutStructures()

    # 1. Detect full-grid bordered tables
    num_labels, _, stats, _ = cv2.connectedComponentsWithStats(grid_mask, connectivity=8)
    table_bboxes: list[BoundingBox] = []

    for i in range(1, num_labels):
        tx = int(stats[i, cv2.CC_STAT_LEFT])
        ty = int(stats[i, cv2.CC_STAT_TOP])
        tw = int(stats[i, cv2.CC_STAT_WIDTH])
        th = int(stats[i, cv2.CC_STAT_HEIGHT])

        if tw < w * 0.20 or th < 42:
            continue

        inter_crop = intersections[ty : ty + th, tx : tx + tw]
        n_inter, _, _, _ = cv2.connectedComponentsWithStats(inter_crop, connectivity=8)
        if n_inter - 1 < 4:
            continue

        sub_h = h_lines[ty : ty + th, tx : tx + tw]
        sub_v = v_lines[ty : ty + th, tx : tx + tw]

        row_proj = np.mean(sub_h > 0, axis=1)
        col_proj = np.mean(sub_v > 0, axis=0)

        raw_ys = [ty + int(y) for y in np.where(row_proj > 0.52)[0]]
        raw_xs = [tx + int(x) for x in np.where(col_proj > 0.42)[0]]

        raw_ys.extend([ty, ty + th - 1])
        raw_xs.extend([tx, tx + tw - 1])

        ys = _cluster_coords(raw_ys, tol=max(12, int(th * 0.015)))
        xs = _cluster_coords(raw_xs, tol=max(12, int(tw * 0.015)))

        ys = [ys[0]] + [y for idx, y in enumerate(ys[1:], 1) if y - ys[idx - 1] >= 22]
        xs = [xs[0]] + [x for idx, x in enumerate(xs[1:], 1) if x - xs[idx - 1] >= 20]

        if len(ys) < 2 or len(xs) < 2 or (len(ys) - 1) * (len(xs) - 1) < 2:
            continue

        tbbox = BoundingBox(x=xs[0], y=ys[0], w=xs[-1] - xs[0], h=ys[-1] - ys[0])
        cells = _build_table_cells(color_bgr, h_lines, v_lines, xs, ys, check_merges=True)
        border_color = _sample_border_color(color_bgr, grid_mask, tbbox)

        structures.tables.append(
            DetectedTable(
                bbox=tbbox,
                xs=xs,
                ys=ys,
                cells=cells,
                border_color=border_color,
                border_style="all",
            )
        )
        table_bboxes.append(tbbox)

    # 2. Detect horizontal-only bordered tables (e.g., modern minimalist invoices/quotations)
    h_num, _, h_stats, _ = cv2.connectedComponentsWithStats(h_lines, connectivity=8)
    candidate_h_lines: list[tuple[int, int, int, int]] = []
    for i in range(1, h_num):
        lx = int(h_stats[i, cv2.CC_STAT_LEFT])
        ly = int(h_stats[i, cv2.CC_STAT_TOP])
        lw = int(h_stats[i, cv2.CC_STAT_WIDTH])
        lh = int(h_stats[i, cv2.CC_STAT_HEIGHT])
        if lw >= w * 0.45 and lh <= 14:
            cx, cy = lx + lw // 2, ly + lh // 2
            if not any(tb.x - 8 <= cx <= tb.x + tb.w + 8 and tb.y - 8 <= cy <= tb.y + tb.h + 8 for tb in table_bboxes):
                candidate_h_lines.append((lx, ly + lh // 2, lw, lh))

    # Group aligned horizontal lines (same X span within 4% width tolerance, vertical gap <= 180px)
    candidate_h_lines.sort(key=lambda item: item[1])
    used_h: set[int] = set()
    for idx, (lx, ly, lw, lh) in enumerate(candidate_h_lines):
        if idx in used_h:
            continue
        group = [(idx, lx, ly, lw)]
        for jdx in range(idx + 1, len(candidate_h_lines)):
            if jdx in used_h:
                continue
            jx, jy, jw, _ = candidate_h_lines[jdx]
            if abs(jx - lx) <= w * 0.04 and abs(jw - lw) <= w * 0.05 and (jy - group[-1][2]) <= 185:
                group.append((jdx, jx, jy, jw))
        if len(group) >= 3:
            ys = [g[2] for g in group]
            tx = min(g[1] for g in group)
            tw = max(g[3] for g in group)
            xs = _infer_column_xs_from_ink(binary_inv, tx, ys[0], tw, ys)
            if len(xs) >= 3:
                for g in group:
                    used_h.add(g[0])
                tbbox = BoundingBox(x=xs[0], y=ys[0], w=xs[-1] - xs[0], h=ys[-1] - ys[0])
                cells = _build_table_cells(color_bgr, h_lines, v_lines, xs, ys, check_merges=False)
                border_color = _sample_border_color(color_bgr, h_lines, tbbox)
                structures.tables.append(
                    DetectedTable(
                        bbox=tbbox,
                        xs=xs,
                        ys=ys,
                        cells=cells,
                        border_color=border_color,
                        border_style="horizontal",
                    )
                )
                table_bboxes.append(tbbox)

    structures.tables.sort(key=lambda t: (t.bbox.y, t.bbox.x))

    # 3. Remaining standalone horizontal dividers outside tables
    px_per_pt = max(0.5, float(w) / float(page_width_pt))
    for i in range(1, h_num):
        lx = int(h_stats[i, cv2.CC_STAT_LEFT])
        ly = int(h_stats[i, cv2.CC_STAT_TOP])
        lw = int(h_stats[i, cv2.CC_STAT_WIDTH])
        lh = int(h_stats[i, cv2.CC_STAT_HEIGHT])

        if lw < w * 0.14 or lh > 18:
            continue

        cy = ly + lh // 2
        cx = lx + lw // 2
        inside_table = any(
            tb.x - 8 <= cx <= tb.x + tb.w + 8 and tb.y - 8 <= cy <= tb.y + tb.h + 8
            for tb in table_bboxes
        )
        if inside_table:
            continue

        line_crop = color_bgr[ly : ly + lh, lx : lx + lw]
        luma = cv2.cvtColor(line_crop, cv2.COLOR_BGR2GRAY)
        dark = line_crop[luma < 200]
        color_hex = bgr_to_hex(np.median(dark, axis=0)) if len(dark) > 0 else "#222222"
        thickness_pt = max(0.5, min(3.0, round((lh / px_per_pt) * 0.45, 2)))
        structures.dividers.append(
            DetectedDivider(
                bbox=BoundingBox(x=lx, y=ly, w=lw, h=lh),
                color=color_hex,
                thickness_pt=thickness_pt,
            )
        )

    # 4. Detect red stamps & colored company logos outside tables
    hsv = cv2.cvtColor(color_bgr, cv2.COLOR_BGR2HSV)
    sat_mask = cv2.inRange(hsv, np.array([0, 88, 45]), np.array([180, 255, 245]))
    for tb in table_bboxes:
        sat_mask[max(0, tb.y - 4) : min(h, tb.y + tb.h + 4), max(0, tb.x - 4) : min(w, tb.x + tb.w + 4)] = 0

    sat_closed = cv2.morphologyEx(
        sat_mask,
        cv2.MORPH_CLOSE,
        cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (19, 19)),
    )
    v_num, _, v_stats, _ = cv2.connectedComponentsWithStats(sat_closed, connectivity=8)
    for i in range(1, v_num):
        vx = int(v_stats[i, cv2.CC_STAT_LEFT])
        vy = int(v_stats[i, cv2.CC_STAT_TOP])
        vw = int(v_stats[i, cv2.CC_STAT_WIDTH])
        vh = int(v_stats[i, cv2.CC_STAT_HEIGHT])
        area = int(v_stats[i, cv2.CC_STAT_AREA])
        aspect = vw / max(float(vh), 1.0)

        if vw >= 60 and vh >= 52 and vw <= w * 0.35 and vh <= h * 0.25 and 0.45 <= aspect <= 2.4 and area >= 1100:
            pad = 6
            x1, y1 = max(0, vx - pad), max(0, vy - pad)
            x2, y2 = min(w, vx + vw + pad), min(h, vy + vh + pad)
            crop = color_bgr[y1:y2, x1:x2].copy()
            # Distinguish red stamp vs general colored logo
            sub_h = hsv[y1:y2, x1:x2, 0]
            red_ratio = float(np.mean((sub_h <= 12) | (sub_h >= 165)))
            label = "stamp" if red_ratio > 0.35 else "logo"
            structures.visual_regions.append(
                DetectedVisualRegion(
                    bbox=BoundingBox(x=x1, y=y1, w=x2 - x1, h=y2 - y1),
                    image_bgr=crop,
                    label=label,
                )
            )

    return structures
