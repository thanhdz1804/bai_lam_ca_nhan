from __future__ import annotations

import re
import uuid
from collections import Counter
from dataclasses import dataclass
import cv2
import numpy as np
import pytesseract

from models import (
    BoundingBox,
    DocumentBlock,
    DocumentLayout,
    MathCheckItem,
    PageSetup,
    TableCellModel,
    TableModel,
    TextRun,
    TextStyle,
)
from .layout import DetectedTable, detect_layout_structures
from .preprocess import cutout_visual_png_base64, encode_image_base64, preprocess_document_image
from .typography import LineStyleMetrics, analyze_line_typography, analyze_line_typography_detailed, quantize_font_size
from .extractor import extract_structured_fields, extract_structured_tables
from .vi_postprocess import audit_table_math, postprocess_table_cell, postprocess_vietnamese_line


@dataclass
class OCRWord:
    text: str
    bbox: BoundingBox
    conf: float
    block_num: int
    par_num: int
    line_num: int


@dataclass
class OCRLine:
    text: str
    words: list[OCRWord]
    bbox: BoundingBox
    avg_conf: float


def _run_tesseract_words(img: np.ndarray, lang: str = "vie+eng", psm: int = 6) -> list[OCRWord]:
    config = f"--oem 3 --psm {psm} -c user_defined_dpi=300"
    data = pytesseract.image_to_data(
        img,
        lang=lang,
        config=config,
        output_type=pytesseract.Output.DICT,
    )
    words: list[OCRWord] = []
    n = len(data["text"])
    for i in range(n):
        txt = (data["text"][i] or "").strip()
        if not txt:
            continue
        try:
            conf = float(data["conf"][i])
        except (ValueError, TypeError):
            conf = 0.0
        if conf < 10 and len(txt) <= 1:
            continue
        w = int(data["width"][i])
        h = int(data["height"][i])
        if w <= 1 or h <= 2:
            continue
        words.append(
            OCRWord(
                text=txt,
                bbox=BoundingBox(
                    x=int(data["left"][i]),
                    y=int(data["top"][i]),
                    w=w,
                    h=h,
                ),
                conf=max(0.0, conf),
                block_num=int(data["block_num"][i]),
                par_num=int(data["par_num"][i]),
                line_num=int(data["line_num"][i]),
            )
        )
    return words


def _group_words_into_lines(words: list[OCRWord], max_gap_ratio: float = 2.6) -> list[OCRLine]:
    if not words:
        return []

    sorted_w = sorted(words, key=lambda w: (w.bbox.y + w.bbox.h / 2.0, w.bbox.x))
    row_buckets: list[list[OCRWord]] = []

    for w in sorted_w:
        wy_mid = w.bbox.y + w.bbox.h / 2.0
        placed = False
        for bucket in reversed(row_buckets[-5:]):
            b_mid = sum(item.bbox.y + item.bbox.h / 2.0 for item in bucket) / len(bucket)
            b_h = sum(item.bbox.h for item in bucket) / len(bucket)
            if abs(wy_mid - b_mid) <= max(b_h, w.bbox.h) * 0.55:
                bucket.append(w)
                placed = True
                break
        if not placed:
            row_buckets.append([w])

    lines: list[OCRLine] = []
    for bucket in row_buckets:
        bucket.sort(key=lambda w: w.bbox.x)
        segments: list[list[OCRWord]] = [[bucket[0]]]
        for w in bucket[1:]:
            prev = segments[-1][-1]
            gap = w.bbox.x - (prev.bbox.x + prev.bbox.w)
            ref_h = max(prev.bbox.h, w.bbox.h, 12)
            if gap > ref_h * max_gap_ratio:
                segments.append([w])
            else:
                segments[-1].append(w)

        for seg in segments:
            x1 = min(w.bbox.x for w in seg)
            y1 = min(w.bbox.y for w in seg)
            x2 = max(w.bbox.x + w.bbox.w for w in seg)
            y2 = max(w.bbox.y + w.bbox.h for w in seg)
            text = " ".join(w.text for w in seg)
            avg_conf = sum(w.conf for w in seg) / len(seg)
            lines.append(
                OCRLine(
                    text=text,
                    words=seg,
                    bbox=BoundingBox(x=x1, y=y1, w=x2 - x1, h=y2 - y1),
                    avg_conf=round(avg_conf, 1),
                )
            )

    lines.sort(key=lambda ln: (ln.bbox.y, ln.bbox.x))
    return lines


def _refine_line_ocr_if_needed(
    ln: OCRLine,
    color_bgr: np.ndarray,
    ocr_ready: np.ndarray,
    lang: str,
) -> OCRLine:
    """
    Re-crop and upscale any line with < 95% confidence or short heading lines (< 45 chars),
    run focused PSM 7 single-line OCR, and keep the clearer result.
    """
    is_short_title = len(ln.text.strip()) <= 45
    if ln.avg_conf >= 95.0 and not is_short_title:
        return ln
    if ln.avg_conf >= 97.5 and len(ln.text) >= 4:
        return ln

    h_img, w_img = ocr_ready.shape[:2]
    pad_x = 12
    pad_y = 8
    x1 = max(0, ln.bbox.x - pad_x)
    y1 = max(0, ln.bbox.y - pad_y)
    x2 = min(w_img, ln.bbox.x + ln.bbox.w + pad_x)
    y2 = min(h_img, ln.bbox.y + ln.bbox.h + pad_y)
    if x2 - x1 < 12 or y2 - y1 < 8:
        return ln

    crop_gray = ocr_ready[y1:y2, x1:x2]
    if float(np.median(crop_gray)) < 130.0:
        crop_gray = 255 - crop_gray

    bordered = cv2.copyMakeBorder(crop_gray, 16, 16, 16, 16, cv2.BORDER_CONSTANT, value=255)
    scale = 2.6 if bordered.shape[0] < 95 else 1.6
    upscaled = cv2.resize(bordered, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)
    words = _run_tesseract_words(upscaled, lang=lang, psm=7)
    if not words:
        return ln

    new_conf = sum(w.conf for w in words) / len(words)
    if new_conf > ln.avg_conf + 1.2:
        mapped_words: list[OCRWord] = []
        for w in words:
            wx = int(round(w.bbox.x / scale)) - 16 + x1
            wy = int(round(w.bbox.y / scale)) - 16 + y1
            mapped_words.append(
                OCRWord(
                    text=w.text,
                    bbox=BoundingBox(
                        x=max(x1, wx),
                        y=max(y1, wy),
                        w=max(2, int(round(w.bbox.w / scale))),
                        h=max(2, int(round(w.bbox.h / scale))),
                    ),
                    conf=w.conf,
                    block_num=w.block_num,
                    par_num=w.par_num,
                    line_num=w.line_num,
                )
            )
        new_text = " ".join(w.text for w in mapped_words)
        return OCRLine(
            text=new_text,
            words=mapped_words,
            bbox=ln.bbox,
            avg_conf=round(new_conf, 1),
        )
    return ln


def _build_inline_runs(
    ln: OCRLine,
    line_style: TextStyle,
    color_bgr: np.ndarray,
    page_width_px: int,
    page_width_pt: float,
    container_x: int,
    container_w: int,
) -> list[TextRun]:
    """
    Split lines containing 'Label: Value' into separate styled TextRuns (e.g. Bold black label
    + Regular or Colored value) by inspecting the actual OpenCV pixel crops of each side!
    """
    text = ln.text
    if ":" not in text or len(ln.words) < 2:
        return [TextRun(text=text, style=line_style, bbox=ln.bbox, confidence=ln.avg_conf)]

    colon_word_idx: int | None = None
    for idx, w in enumerate(ln.words):
        if w.text.endswith(":") and idx < len(ln.words) - 1:
            colon_word_idx = idx
            break

    if colon_word_idx is None:
        return [TextRun(text=text, style=line_style, bbox=ln.bbox, confidence=ln.avg_conf)]

    left_words = ln.words[: colon_word_idx + 1]
    right_words = ln.words[colon_word_idx + 1 :]
    left_txt = " ".join(w.text for w in left_words)
    right_txt = " ".join(w.text for w in right_words)
    if not left_txt or not right_txt:
        return [TextRun(text=text, style=line_style, bbox=ln.bbox, confidence=ln.avg_conf)]

    # Use refined postprocessed text segments if colon split still aligns
    if ":" in text:
        p_left, p_right = text.split(":", 1)
        if p_left.strip() and p_right.strip():
            left_txt = p_left.strip() + ":"
            right_txt = p_right.strip()

    left_bbox = BoundingBox(
        x=min(w.bbox.x for w in left_words),
        y=min(w.bbox.y for w in left_words),
        w=max(w.bbox.x + w.bbox.w for w in left_words) - min(w.bbox.x for w in left_words),
        h=max(w.bbox.y + w.bbox.h for w in left_words) - min(w.bbox.y for w in left_words),
    )
    right_bbox = BoundingBox(
        x=min(w.bbox.x for w in right_words),
        y=min(w.bbox.y for w in right_words),
        w=max(w.bbox.x + w.bbox.w for w in right_words) - min(w.bbox.x for w in right_words),
        h=max(w.bbox.y + w.bbox.h for w in right_words) - min(w.bbox.y for w in right_words),
    )

    left_style = analyze_line_typography(
        color_bgr=color_bgr,
        bbox=left_bbox,
        text=left_txt,
        page_width_px=page_width_px,
        page_width_pt=page_width_pt,
        container_x=container_x,
        container_w=container_w,
        default_font_family=line_style.font_family,
    ).model_copy(update={"font_family": line_style.font_family, "align": line_style.align, "font_size": line_style.font_size})

    right_style = analyze_line_typography(
        color_bgr=color_bgr,
        bbox=right_bbox,
        text=right_txt,
        page_width_px=page_width_px,
        page_width_pt=page_width_pt,
        container_x=container_x,
        container_w=container_w,
        default_font_family=line_style.font_family,
    ).model_copy(update={"font_family": line_style.font_family, "align": line_style.align, "font_size": line_style.font_size})

    return [
        TextRun(
            text=left_txt,
            style=left_style,
            bbox=left_bbox,
            confidence=round(sum(w.conf for w in left_words) / len(left_words), 1),
        ),
        TextRun(
            text=right_txt,
            style=right_style,
            bbox=right_bbox,
            confidence=round(sum(w.conf for w in right_words) / len(right_words), 1),
        ),
    ]


def _ocr_table_cell(
    color_bgr: np.ndarray,
    ocr_ready: np.ndarray,
    cell_bbox: BoundingBox,
    page_width_px: int,
    page_width_pt: float,
    lang: str,
    default_font_family: str,
    is_header_row: bool = False,
) -> tuple[str, list[TextRun], TextStyle, float]:
    h_img, w_img = color_bgr.shape[:2]
    inset_x = min(6, max(2, int(cell_bbox.w * 0.03)))
    inset_y = min(5, max(2, int(cell_bbox.h * 0.05)))
    x1 = max(0, cell_bbox.x + inset_x)
    y1 = max(0, cell_bbox.y + inset_y)
    x2 = min(w_img, cell_bbox.x + cell_bbox.w - inset_x)
    y2 = min(h_img, cell_bbox.y + cell_bbox.h - inset_y)

    if x2 - x1 < 8 or y2 - y1 < 8:
        return "", [], TextStyle(font_family=default_font_family, font_size=10.5), 100.0

    crop_color = color_bgr[y1:y2, x1:x2]
    crop_raw_gray = cv2.cvtColor(crop_color, cv2.COLOR_BGR2GRAY)
    crop_gray = ocr_ready[y1:y2, x1:x2]

    is_dark_bg = float(np.median(crop_raw_gray)) < 135.0
    is_narrow = (x2 - x1) < 165
    if is_dark_bg:
        inv = 255 - crop_raw_gray
        _, crop_for_ocr = cv2.threshold(inv, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    elif is_narrow:
        # Narrow cells (STT, ĐVT, SL) preserve cleaner digit shapes from unsharpened grayscale
        crop_for_ocr = crop_raw_gray
    else:
        crop_for_ocr = crop_gray

    pad = 16
    padded = cv2.copyMakeBorder(crop_for_ocr, pad, pad, pad, pad, cv2.BORDER_CONSTANT, value=255)

    scale = 1.0
    if padded.shape[0] < 80 or is_dark_bg or is_narrow:
        scale = 2.5
        padded = cv2.resize(padded, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)
        if is_dark_bg:
            _, padded = cv2.threshold(padded, 145, 255, cv2.THRESH_BINARY)

    primary_psm = 7 if ((is_dark_bg or is_narrow) and (y2 - y1) < 110) else 6
    words = _run_tesseract_words(padded, lang=lang, psm=primary_psm)
    if not words or (is_narrow and sum(w.conf for w in words) / len(words) < 75.0):
        alt_words = _run_tesseract_words(padded, lang=lang, psm=8 if primary_psm == 7 else 7)
        if alt_words and (
            not words
            or (sum(w.conf for w in alt_words) / len(alt_words)) > (sum(w.conf for w in words) / len(words))
        ):
            words = alt_words

    if not words:
        return "", [], TextStyle(font_family=default_font_family, font_size=10.5), 100.0

    mapped_words: list[OCRWord] = []
    for w in words:
        wx = int(round(w.bbox.x / scale)) - pad + x1
        wy = int(round(w.bbox.y / scale)) - pad + y1
        ww = max(2, int(round(w.bbox.w / scale)))
        wh = max(2, int(round(w.bbox.h / scale)))
        mapped_words.append(
            OCRWord(
                text=w.text,
                bbox=BoundingBox(x=max(x1, wx), y=max(y1, wy), w=ww, h=wh),
                conf=w.conf,
                block_num=w.block_num,
                par_num=w.par_num,
                line_num=w.line_num,
            )
        )

    lines = _group_words_into_lines(mapped_words, max_gap_ratio=4.0)
    raw_cell_text = "\n".join(ln.text for ln in lines)
    full_text = postprocess_table_cell(raw_cell_text, is_header_row=is_header_row)

    runs: list[TextRun] = []
    styles: list[TextStyle] = []
    confs: list[float] = []

    post_lines = full_text.split("\n")
    for idx, ln in enumerate(lines):
        st = analyze_line_typography(
            color_bgr=color_bgr,
            bbox=ln.bbox,
            text=ln.text,
            page_width_px=page_width_px,
            page_width_pt=page_width_pt,
            container_x=cell_bbox.x,
            container_w=cell_bbox.w,
            default_font_family=default_font_family,
        )
        txt_use = post_lines[idx] if idx < len(post_lines) else ln.text
        runs.append(TextRun(text=txt_use, style=st, bbox=ln.bbox, confidence=ln.avg_conf))
        styles.append(st)
        confs.append(ln.avg_conf)

    cell_style = styles[0] if styles else TextStyle(font_family=default_font_family, font_size=10.5)
    stripped = full_text.strip().replace(".", "").replace(",", "").replace(" ", "").replace("đ", "").replace("%", "").replace("-", "")
    if stripped.isdigit() and len(stripped) >= 4 and cell_style.align == "left":
        if lines and (lines[0].bbox.x - cell_bbox.x) > cell_bbox.w * 0.22:
            cell_style.align = "right"

    avg_conf = sum(confs) / len(confs) if confs else 100.0
    return full_text, runs, cell_style, avg_conf


def _is_inside_any_table(bbox: BoundingBox, tables: list[DetectedTable]) -> bool:
    cx = bbox.x + bbox.w / 2.0
    cy = bbox.y + bbox.h / 2.0
    for t in tables:
        tb = t.bbox
        if tb.x - 4 <= cx <= tb.x + tb.w + 4 and tb.y - 4 <= cy <= tb.y + tb.h + 4:
            return True
    return False


_STRUCT_START_RE = re.compile(
    r"^\s*(?:[-•+*▪–—]|\d+[.)]|\(\d+\)|[A-Za-z][.)]|Chú\s+ý\s*:|Lưu\s+ý\s*:|Ghi\s+chú\s*:|Kính\s+gửi\b|CỘNG\s+HÒA\b|Độc\s+lập\b)",
    re.IGNORECASE,
)
_KEY_VAL_LINE_RE = re.compile(r"^[^:\n]{2,42}:\s+\S")


def _is_all_caps_title(text: str) -> bool:
    alphas = [c for c in text if c.isalpha()]
    return len(alphas) >= 4 and sum(1 for c in alphas if c.isupper()) / len(alphas) >= 0.85


def _join_wrapped_lines(lines: list[OCRLine]) -> str:
    if not lines:
        return ""
    out = lines[0].text.strip()
    for ln in lines[1:]:
        nxt = ln.text.strip()
        if not nxt:
            continue
        # Only strip soft end-of-line word-wrap hyphen if preceded by lowercase letter and continued lowercase
        if len(out) >= 2 and out.endswith("-") and out[-2].islower() and nxt[0].islower():
            out = out[:-1] + nxt
        else:
            out = f"{out} {nxt}"
    return out


def _flush_prose_group(
    group: list[tuple[OCRLine, TextStyle, list[TextRun]]],
    body_left_x: float,
    body_right_x: float,
    body_w: float,
    content_x: int,
    px_per_pt: float,
) -> DocumentBlock:
    if len(group) == 1:
        ln, st, runs = group[0]
        is_heading = (st.font_size >= 14.0 and st.bold) or (st.font_size >= 16.0) or (
            st.align == "center" and st.bold and len(ln.text.strip()) <= 65
        )
        indent_px = max(0.0, ln.bbox.x - content_x)
        first_ind = 0.0
        left_ind = 0.0
        if st.align in ("left", "justify") and indent_px > 14:
            # Distinguishes indented short paragraph start vs full-block/centered indent
            if len(ln.text.strip()) > 38 and indent_px <= px_per_pt * 48 and (body_left_x - content_x) < 14:
                first_ind = round(indent_px / px_per_pt, 1)
            else:
                left_ind = round(indent_px / px_per_pt, 1)
        return DocumentBlock(
            id=f"blk_{uuid.uuid4().hex[:8]}",
            type="heading" if is_heading else "paragraph",
            bbox=ln.bbox,
            text=ln.text,
            runs=runs,
            style=st,
            indent_left_pt=left_ind,
            first_line_indent_pt=first_ind,
            space_after_pt=5.0 if is_heading else 3.5,
        )

    lns = [g[0] for g in group]
    styles = [g[1] for g in group]
    bx1 = min(l.bbox.x for l in lns)
    by1 = min(l.bbox.y for l in lns)
    bx2 = max(l.bbox.x + l.bbox.w for l in lns)
    by2 = max(l.bbox.y + l.bbox.h for l in lns)
    bbox = BoundingBox(x=bx1, y=by1, w=bx2 - bx1, h=by2 - by1)

    cont_lefts = [l.bbox.x for l in lns[1:]]
    para_left = float(np.median(cont_lefts)) if cont_lefts else float(lns[0].bbox.x)
    left_ind = max(0.0, round((para_left - content_x) / px_per_pt, 1)) if (para_left - content_x) >= 12.0 else 0.0
    first_px = lns[0].bbox.x - para_left
    first_ind = round(first_px / px_per_pt, 1) if first_px >= max(10.0, lns[0].bbox.h * 0.55) else 0.0

    # Check if non-final lines align cleanly to body_right_x -> justified prose paragraph
    non_final = lns[:-1]
    flush_right_hits = sum(
        1 for l in non_final if abs((l.bbox.x + l.bbox.w) - body_right_x) <= max(24.0, body_w * 0.055)
    )
    has_full_width = any((l.bbox.x + l.bbox.w - para_left) >= body_w * 0.84 for l in non_final)
    align_val = "justify" if (has_full_width and flush_right_hits >= max(1, len(non_final) * 0.5)) else "left"

    base_st = styles[0].model_copy(update={"align": align_val})  # type: ignore[arg-type]
    merged_text = _join_wrapped_lines(lns)
    avg_conf = round(sum(l.avg_conf for l in lns) / len(lns), 1)

    # Estimate natural line spacing from consecutive lines
    y_steps = [lns[k + 1].bbox.y - lns[k].bbox.y for k in range(len(lns) - 1) if lns[k + 1].bbox.y > lns[k].bbox.y]
    line_sp = 1.15
    if y_steps:
        med_step = float(np.median(y_steps))
        em_px = max(8.0, base_st.font_size * px_per_pt * 1.16)
        line_sp = round(max(1.05, min(1.38, med_step / em_px)), 2)

    return DocumentBlock(
        id=f"blk_{uuid.uuid4().hex[:8]}",
        type="paragraph",
        bbox=bbox,
        text=merged_text,
        runs=[TextRun(text=merged_text, style=base_st, bbox=bbox, confidence=avg_conf)],
        style=base_st,
        indent_left_pt=left_ind,
        first_line_indent_pt=first_ind,
        line_spacing=line_sp,
        space_after_pt=4.5,
    )


def _should_merge_prose(
    group: list[tuple[OCRLine, TextStyle, list[TextRun]]],
    curr: tuple[OCRLine, TextStyle, list[TextRun]],
    body_left_x: float,
    body_right_x: float,
    body_w: float,
    median_vgap: float,
) -> bool:
    prev_ln, prev_st, prev_runs = group[-1]
    curr_ln, curr_st, curr_runs = curr

    # Headings, centered, right-aligned, or inline mixed Label: Value runs never merge into prose paragraphs
    if prev_st.align in ("center", "right") or curr_st.align in ("center", "right"):
        return False
    if (prev_st.font_size >= 14.0 and prev_st.bold) or prev_st.font_size >= 16.0:
        return False
    if (curr_st.font_size >= 14.0 and curr_st.bold) or curr_st.font_size >= 16.0:
        return False
    if len(prev_runs) > 1 or len(curr_runs) > 1:
        return False

    # Typography must match cleanly
    if (
        prev_st.font_family != curr_st.font_family
        or abs(prev_st.font_size - curr_st.font_size) > 1.0
        or prev_st.bold != curr_st.bold
        or prev_st.italic != curr_st.italic
        or prev_st.color != curr_st.color
    ):
        return False

    pt_txt = prev_ln.text.strip()
    ct_txt = curr_ln.text.strip()
    if not pt_txt or not ct_txt:
        return False
    if _is_all_caps_title(pt_txt) or _is_all_caps_title(ct_txt):
        return False
    if _STRUCT_START_RE.match(ct_txt) or _STRUCT_START_RE.match(pt_txt):
        return False
    if _KEY_VAL_LINE_RE.match(ct_txt):
        return False
    if _KEY_VAL_LINE_RE.match(pt_txt) and (prev_ln.bbox.w < body_w * 0.78 or ".." in pt_txt):
        return False

    # Vertical gap must look like normal line-wrapping rather than a paragraph break
    vgap = curr_ln.bbox.y - (prev_ln.bbox.y + prev_ln.bbox.h)
    if vgap < -prev_ln.bbox.h * 0.35 or vgap > max(16.0, prev_ln.bbox.h * 0.95):
        return False
    if median_vgap > 2.0 and vgap > median_vgap * 1.48 + 4.0:
        return False

    # Reference left edge of current paragraph (use line 1+ if group already has continuation lines, else body_left_x)
    ref_left = float(np.median([g[0].bbox.x for g in group[1:]])) if len(group) >= 2 else body_left_x
    if (curr_ln.bbox.x - ref_left) >= max(12.0, prev_ln.bbox.h * 0.65):
        # Indented start of a NEW paragraph!
        return False

    # Previous line MUST have filled close enough to the right margin that curr's first word wouldn't fit on prev
    first_w_px = curr_ln.words[0].bbox.w if curr_ln.words else max(24, prev_ln.bbox.h * 2)
    space_rem = body_right_x - (prev_ln.bbox.x + prev_ln.bbox.w)
    max_rem = max(first_w_px * 1.35 + prev_ln.bbox.h * 1.1, body_w * 0.14)
    if space_rem > max_rem:
        return False

    return True


def _build_columns_or_paragraphs(
    lines: list[tuple[OCRLine, TextStyle, list[TextRun]]],
    content_x: int,
    content_w: int,
    px_per_pt: float,
) -> list[DocumentBlock]:
    if not lines:
        return []

    rows: list[list[tuple[OCRLine, TextStyle, list[TextRun]]]] = []
    for item in lines:
        ln, _, _ = item
        placed = False
        if rows:
            last_row = rows[-1]
            y_min = min(r[0].bbox.y for r in last_row)
            y_max = max(r[0].bbox.y + r[0].bbox.h for r in last_row)
            overlap = min(y_max, ln.bbox.y + ln.bbox.h) - max(y_min, ln.bbox.y)
            if overlap > min(ln.bbox.h, y_max - y_min) * 0.35:
                last_row.append(item)
                placed = True
        if not placed:
            rows.append([item])

    # Estimate global body left & right bounds from single-column lines for accurate indentation + justify merging
    single_lns = [r[0][0] for r in rows if len(r) == 1 and len(r[0][0].text.strip()) >= 12]
    if single_lns:
        body_left_x = float(np.percentile([l.bbox.x for l in single_lns], 20))
        body_right_x = float(np.percentile([l.bbox.x + l.bbox.w for l in single_lns], 85))
    else:
        body_left_x = float(content_x)
        body_right_x = float(content_x + content_w)
    body_w = max(120.0, body_right_x - body_left_x)

    vgaps = [
        rows[k + 1][0][0].bbox.y - (rows[k][0][0].bbox.y + rows[k][0][0].bbox.h)
        for k in range(len(rows) - 1)
        if len(rows[k]) == 1 and len(rows[k + 1]) == 1
    ]
    pos_vgaps = [g for g in vgaps if 0 <= g <= 40]
    median_vgap = float(np.median(pos_vgaps)) if pos_vgaps else 0.0

    blocks: list[DocumentBlock] = []
    prose_buf: list[tuple[OCRLine, TextStyle, list[TextRun]]] = []

    def flush_buf() -> None:
        if prose_buf:
            blocks.append(_flush_prose_group(prose_buf, body_left_x, body_right_x, body_w, content_x, px_per_pt))
            prose_buf.clear()

    i = 0
    while i < len(rows):
        row = sorted(rows[i], key=lambda item: item[0].bbox.x)

        if len(row) == 2:
            flush_buf()
            left_col_items = [row[0]]
            right_col_items = [row[1]]
            split_x = (row[0][0].bbox.x + row[0][0].bbox.w + row[1][0].bbox.x) / 2.0

            j = i + 1
            while j < len(rows):
                next_row = sorted(rows[j], key=lambda item: item[0].bbox.x)
                prev_bottom = max(
                    max(x[0].bbox.y + x[0].bbox.h for x in left_col_items),
                    max(x[0].bbox.y + x[0].bbox.h for x in right_col_items),
                )
                next_top = min(x[0].bbox.y for x in next_row)
                if next_top - prev_bottom > 48:
                    break

                if (
                    len(next_row) == 2
                    and (next_row[0][0].bbox.x + next_row[0][0].bbox.w) < split_x + 42
                    and next_row[1][0].bbox.x > split_x - 42
                ):
                    left_col_items.append(next_row[0])
                    right_col_items.append(next_row[1])
                    j += 1
                elif len(next_row) == 1:
                    ln0 = next_row[0][0]
                    if ln0.bbox.x + ln0.bbox.w <= split_x + 20:
                        left_col_items.append(next_row[0])
                        j += 1
                    elif ln0.bbox.x >= split_x - 20:
                        right_col_items.append(next_row[0])
                        j += 1
                    else:
                        break
                else:
                    break

            def _make_col_blocks(items: list[tuple[OCRLine, TextStyle, list[TextRun]]], col_x: int, col_w: int) -> list[DocumentBlock]:
                out: list[DocumentBlock] = []
                for ln, st, runs in items:
                    lc = (ln.bbox.x + ln.bbox.w / 2.0) - col_x
                    if abs(lc - col_w / 2.0) < col_w * 0.14 and ln.bbox.w < col_w * 0.88:
                        new_align = "center"
                    elif (col_x + col_w) - (ln.bbox.x + ln.bbox.w) < col_w * 0.12 and (ln.bbox.x - col_x) > col_w * 0.28:
                        new_align = "right"
                    else:
                        new_align = "left"
                    st = st.model_copy(update={"align": new_align})
                    adj_runs = [r.model_copy(update={"style": r.style.model_copy(update={"align": new_align})}) for r in runs]
                    out.append(
                        DocumentBlock(
                            id=f"blk_{uuid.uuid4().hex[:8]}",
                            type="paragraph",
                            bbox=ln.bbox,
                            text=ln.text,
                            runs=adj_runs,
                            style=st,
                            space_after_pt=2.0,
                        )
                    )
                return out

            all_lns = [x[0] for x in left_col_items + right_col_items]
            bx1 = min(l.bbox.x for l in all_lns)
            by1 = min(l.bbox.y for l in all_lns)
            bx2 = max(l.bbox.x + l.bbox.w for l in all_lns)
            by2 = max(l.bbox.y + l.bbox.h for l in all_lns)

            left_ratio = max(0.28, min(0.72, (split_x - content_x) / max(float(content_w), 1.0)))
            col_w_left = int(content_w * left_ratio)
            col_w_right = content_w - col_w_left

            blocks.append(
                DocumentBlock(
                    id=f"col_{uuid.uuid4().hex[:8]}",
                    type="columns",
                    bbox=BoundingBox(x=bx1, y=by1, w=bx2 - bx1, h=by2 - by1),
                    columns=[
                        _make_col_blocks(left_col_items, content_x, col_w_left),
                        _make_col_blocks(right_col_items, content_x + col_w_left, col_w_right),
                    ],
                    col_widths_ratio=[round(left_ratio, 3), round(1.0 - left_ratio, 3)],
                )
            )
            i = j
            continue

        if len(row) == 1:
            entry = row[0]
            if not prose_buf:
                prose_buf.append(entry)
            elif _should_merge_prose(prose_buf, entry, body_left_x, body_right_x, body_w, median_vgap):
                prose_buf.append(entry)
            else:
                flush_buf()
                prose_buf.append(entry)
            i += 1
            continue

        flush_buf()
        combined_text = "    ".join(x[0].text for x in row)
        bx1 = min(x[0].bbox.x for x in row)
        by1 = min(x[0].bbox.y for x in row)
        bx2 = max(x[0].bbox.x + x[0].bbox.w for x in row)
        by2 = max(x[0].bbox.y + x[0].bbox.h for x in row)
        ln = OCRLine(
            text=combined_text,
            words=[w for x in row for w in x[0].words],
            bbox=BoundingBox(x=bx1, y=by1, w=bx2 - bx1, h=by2 - by1),
            avg_conf=round(sum(x[0].avg_conf for x in row) / len(row), 1),
        )
        st = row[0][1]
        is_heading = (st.font_size >= 14.0 and st.bold) or (st.font_size >= 16.0)
        indent_px = max(0, ln.bbox.x - content_x)
        indent_pt = round(indent_px / px_per_pt, 1) if st.align == "left" and indent_px > 18 else 0.0
        blocks.append(
            DocumentBlock(
                id=f"blk_{uuid.uuid4().hex[:8]}",
                type="heading" if is_heading else "paragraph",
                bbox=ln.bbox,
                text=ln.text,
                runs=[TextRun(text=combined_text, style=st, bbox=ln.bbox, confidence=ln.avg_conf)],
                style=st,
                indent_left_pt=indent_pt,
                space_after_pt=5.0 if is_heading else 3.5,
            )
        )
        i += 1

    flush_buf()
    return blocks


def analyze_document_image(
    image_bytes: bytes,
    filename: str = "document.png",
    lang: str = "vie+eng",
    auto_deskew: bool = True,
    remove_shadow: bool = True,
    auto_perspective: bool = False,
    rotate_deg: int = 0,
    crop_box: tuple[float, float, float, float] | None = None,
) -> DocumentLayout:
    prep = preprocess_document_image(
        image_bytes,
        auto_deskew=auto_deskew,
        remove_shadow=remove_shadow,
        auto_perspective=auto_perspective,
        rotate_deg=rotate_deg,
        crop_box=crop_box,
    )
    w, h = prep.width, prep.height

    is_landscape = w > h * 1.15
    page_w_pt = 841.89 if is_landscape else 595.28
    page_h_pt = 595.28 if is_landscape else 841.89
    px_per_pt = float(w) / page_w_pt

    # 1. OpenCV structural analysis (all-border tables, horizontal-only tables, dividers, logos/stamps)
    structures = detect_layout_structures(prep.color_bgr, prep.binary_inv, page_w_pt)

    # 2. Full-page OCR for non-table content
    masked_ocr = prep.ocr_ready.copy()
    for tb in structures.tables:
        b = tb.bbox
        masked_ocr[max(0, b.y - 2) : min(h, b.y + b.h + 2), max(0, b.x - 2) : min(w, b.x + b.w + 2)] = 255

    page_words = _run_tesseract_words(masked_ocr, lang=lang, psm=3)
    non_table_words = [wd for wd in page_words if not _is_inside_any_table(wd.bbox, structures.tables)]
    raw_lines = _group_words_into_lines(non_table_words, max_gap_ratio=2.4)

    # Focused line-level re-OCR + Vietnamese post-correction
    non_table_lines: list[OCRLine] = []
    for ln in raw_lines:
        refined = _refine_line_ocr_if_needed(ln, prep.color_bgr, prep.ocr_ready, lang=lang)
        refined.text = postprocess_vietnamese_line(refined.text)
        non_table_lines.append(refined)

    all_boxes: list[BoundingBox] = [ln.bbox for ln in non_table_lines] + [t.bbox for t in structures.tables]
    if all_boxes:
        content_x1 = min(b.x for b in all_boxes)
        content_y1 = min(b.y for b in all_boxes)
        content_x2 = max(b.x + b.w for b in all_boxes)
        content_y2 = max(b.y + b.h for b in all_boxes)
    else:
        content_x1, content_y1 = int(w * 0.07), int(h * 0.06)
        content_x2, content_y2 = int(w * 0.93), int(h * 0.94)

    content_w = max(100, content_x2 - content_x1)

    margin_left_pt = max(18.0, min(85.0, round(content_x1 / px_per_pt, 1)))
    margin_right_pt = max(18.0, min(85.0, round((w - content_x2) / px_per_pt, 1)))
    margin_top_pt = max(18.0, min(85.0, round(content_y1 / px_per_pt, 1)))
    margin_bottom_pt = max(18.0, min(85.0, round((h - content_y2) / px_per_pt, 1)))

    # 3. Typography analysis + document-wide body baseline stabilization + inline mixed run extraction
    initial_metrics: list[tuple[OCRLine, LineStyleMetrics]] = []
    family_votes: Counter[str] = Counter()
    times_prose_lines = 0
    all_confs: list[float] = []

    for ln in non_table_lines:
        m = analyze_line_typography_detailed(
            color_bgr=prep.color_bgr,
            bbox=ln.bbox,
            text=ln.text,
            page_width_px=w,
            page_width_pt=page_w_pt,
            container_x=content_x1,
            container_w=content_w,
        )
        initial_metrics.append((ln, m))
        txt_s = ln.text.strip()
        if len(txt_s) >= 8:
            family_votes[m.style.font_family] += len(txt_s)
            alpha_c = sum(1 for c in txt_s if c.isalpha())
            digit_c = sum(1 for c in txt_s if c.isdigit())
            if (
                m.style.font_family == "Times New Roman"
                and not m.style.italic
                and len(txt_s) >= 45
                and alpha_c > digit_c * 3
            ):
                times_prose_lines += 1
        all_confs.append(ln.avg_conf)

    dominant_family = family_votes.most_common(1)[0][0] if family_votes else "Times New Roman"
    total_votes = sum(family_votes.values()) or 1
    times_ratio = family_votes.get("Times New Roman", 0) / float(total_votes)
    if dominant_family == "Arial" and times_ratio >= 0.36 and times_prose_lines >= 3:
        dominant_family = "Times New Roman"
    dom_ratio = family_votes[dominant_family] / float(total_votes)

    # Identify consensus body cap height and body stroke baseline across non-centered prose lines
    body_candidates = [
        (ln, m)
        for ln, m in initial_metrics
        if len(ln.text.strip()) >= 14 and m.style.align != "center" and not _is_all_caps_title(ln.text)
    ]
    dom_cap_factor = 0.735 if dominant_family == "Arial" else 0.695
    if body_candidates:
        weighted_caps = [m.cap_height_px for ln, m in body_candidates for _ in range(max(1, len(ln.text) // 15))]
        body_cap_h = float(np.median(weighted_caps))
        body_pt = quantize_font_size((body_cap_h / px_per_pt) / dom_cap_factor)
        body_cluster_strokes = [
            m.stroke_ap_ratio * (m.cap_height_px / max(body_cap_h, 1.0))
            for _, m in body_candidates
            if abs(m.cap_height_px - body_cap_h) <= body_cap_h * 0.18
        ]
        body_stroke_med = float(np.median(body_cluster_strokes)) if body_cluster_strokes else 0.105
        body_raw_px_med = float(np.median([m.stroke_ap_ratio * m.cap_height_px for _, m in body_candidates]))
    else:
        body_cap_h = 0.0
        body_pt = 12.0
        body_stroke_med = 0.105
        body_raw_px_med = 2.0

    stabilized_lines: list[tuple[OCRLine, TextStyle, list[TextRun]]] = []
    for ln, m in initial_metrics:
        st = m.style
        updates: dict[str, object] = {}

        # Short lines, ALL-CAPS headings (e.g. "CỘNG HÒA...", "LỜI CẢM ƠN"), or few-stem crops inherit dominant font
        txt_s = ln.text.strip()
        is_short_or_title = len(txt_s) < 28 or m.narrow_stem_count < 8 or _is_all_caps_title(ln.text)
        if st.font_family != dominant_family and st.font_family != "Courier New" and is_short_or_title:
            if dominant_family == "Times New Roman":
                if len(txt_s) < 22 or dom_ratio >= 0.65 or times_prose_lines >= 2 or _is_all_caps_title(ln.text):
                    updates["font_family"] = "Times New Roman"
            elif m.serif_flare < 1.42 or m.narrow_stem_count < 12:
                updates["font_family"] = dominant_family

        has_upper = any(c.isupper() for c in ln.text)
        raw_stroke_px = m.stroke_ap_ratio * m.cap_height_px
        is_lowercase_wrap = (
            not has_upper
            and body_cap_h > 0
            and (0.58 * body_cap_h <= m.cap_height_px <= 1.18 * body_cap_h)
            and (raw_stroke_px <= body_raw_px_med * 1.24)
            and st.align != "center"
        )

        # Lines inside the main body height band (or lowercase-only wrap tails) share exact body size & weight
        if (body_cap_h > 0 and abs(m.cap_height_px - body_cap_h) <= body_cap_h * 0.18) or is_lowercase_wrap:
            updates["font_size"] = body_pt
            fam = str(updates.get("font_family", st.font_family))
            if st.align in ("left", "justify") and fam != "Courier New":
                updates["font_family"] = dominant_family
            norm_mass = raw_stroke_px / max(body_cap_h, 1.0)
            bold_cut = max(0.128, body_stroke_med * 1.24 if body_stroke_med < 0.120 else 0.128)
            is_true_bold = (norm_mass >= bold_cut) or (norm_mass >= (bold_cut - 0.006) and m.hrun_ratio >= 0.172)
            updates["bold"] = is_true_bold
        elif st.align == "center" and _is_all_caps_title(ln.text):
            if m.stroke_ap_ratio >= max(0.124, body_stroke_med * 1.15) or st.font_size >= body_pt + 2:
                updates["bold"] = True

        if updates:
            st = st.model_copy(update=updates)

        runs = _build_inline_runs(
            ln=ln,
            line_style=st,
            color_bgr=prep.color_bgr,
            page_width_px=w,
            page_width_pt=page_w_pt,
            container_x=content_x1,
            container_w=content_w,
        )
        stabilized_lines.append((ln, st, runs))

    blocks: list[DocumentBlock] = _build_columns_or_paragraphs(
        stabilized_lines,
        content_x=content_x1,
        content_w=content_w,
        px_per_pt=px_per_pt,
    )

    # 4. Tables + cell OCR + table arithmetic audit
    math_checks: list[MathCheckItem] = []
    for det_table in structures.tables:
        tb = det_table.bbox
        col_widths_px = [det_table.xs[i + 1] - det_table.xs[i] for i in range(len(det_table.xs) - 1)]
        total_tw = max(1, sum(col_widths_px))
        col_ratios = [round(cw / total_tw, 4) for cw in col_widths_px]

        row_heights_px = [det_table.ys[i + 1] - det_table.ys[i] for i in range(len(det_table.ys) - 1)]
        row_heights_pt = [max(16.0, round(rh / px_per_pt, 1)) for rh in row_heights_px]

        cell_models: list[TableCellModel] = []
        for c in det_table.cells:
            c_text, c_runs, c_style, c_conf = _ocr_table_cell(
                color_bgr=prep.color_bgr,
                ocr_ready=prep.ocr_ready,
                cell_bbox=c.bbox,
                page_width_px=w,
                page_width_pt=page_w_pt,
                lang=lang,
                default_font_family=dominant_family,
                is_header_row=(c.row == 0),
            )
            if c_text:
                all_confs.append(c_conf)
            cell_models.append(
                TableCellModel(
                    row=c.row,
                    col=c.col,
                    rowspan=c.rowspan,
                    colspan=c.colspan,
                    text=c_text,
                    runs=c_runs,
                    style=c_style,
                    bg_color=c.bg_color,
                    border_color=det_table.border_color,
                    border_width=0.75,
                    valign="middle",
                    bbox=c.bbox,
                )
            )

        table_model = TableModel(
            id=f"tbl_{uuid.uuid4().hex[:8]}",
            bbox=tb,
            rows=len(det_table.ys) - 1,
            cols=len(det_table.xs) - 1,
            col_widths_ratio=col_ratios,
            row_heights_pt=row_heights_pt,
            has_borders=(det_table.border_style != "none"),
            border_style=det_table.border_style,  # type: ignore[arg-type]
            border_color=det_table.border_color,
            cells=cell_models,
        )
        math_checks.extend(audit_table_math(table_model))
        blocks.append(
            DocumentBlock(
                id=table_model.id,
                type="table",
                bbox=tb,
                table=table_model,
                space_before_pt=5.0,
                space_after_pt=5.0,
            )
        )

    # 5. Dividers
    for div in structures.dividers:
        blocks.append(
            DocumentBlock(
                id=f"div_{uuid.uuid4().hex[:8]}",
                type="divider",
                bbox=div.bbox,
                line_color=div.color,
                line_thickness_pt=div.thickness_pt,
            )
        )

    # 6. Visual regions (logos / stamps) with transparent paper background cutout
    for vr in structures.visual_regions:
        cx_ratio = (vr.bbox.x + vr.bbox.w / 2.0 - content_x1) / max(float(content_w), 1.0)
        align_hint = "center" if 0.35 <= cx_ratio <= 0.65 else ("right" if cx_ratio > 0.65 else "left")
        blocks.append(
            DocumentBlock(
                id=f"img_{uuid.uuid4().hex[:8]}",
                type="image_region",
                bbox=vr.bbox,
                image_base64=cutout_visual_png_base64(vr.image_bgr, max_dim=480),
                width_ratio=round(vr.bbox.w / max(float(content_w), 1.0), 3),
                region_label=vr.label,
                style=TextStyle(align=align_hint),  # type: ignore[arg-type]
            )
        )

    blocks.sort(key=lambda b: (b.bbox.y, b.bbox.x))
    for idx in range(1, len(blocks)):
        prev_b = blocks[idx - 1].bbox
        curr_b = blocks[idx].bbox
        gap_px = curr_b.y - (prev_b.y + prev_b.h)
        if gap_px > 6:
            blocks[idx].space_before_pt = min(22.0, round((gap_px / px_per_pt) * 0.55, 1))

    # Gentle vertical fit calibration so 1-page source stays 1 page in Word
    est_height_pt = margin_top_pt + margin_bottom_pt
    for b in blocks:
        est_height_pt += b.space_before_pt + b.space_after_pt
        if b.type == "table" and b.table:
            est_height_pt += sum(b.table.row_heights_pt)
        elif b.type == "columns":
            max_c = max((len(c) for c in b.columns), default=1)
            est_height_pt += max_c * 16.0
        else:
            est_height_pt += max(14.0, round(b.bbox.h / px_per_pt, 1))

    if est_height_pt > page_h_pt * 0.96:
        squeeze = max(0.75, (page_h_pt * 0.92) / est_height_pt)
        for b in blocks:
            b.space_before_pt = round(b.space_before_pt * squeeze, 1)
            b.space_after_pt = round(b.space_after_pt * squeeze, 1)
            b.line_spacing = round(max(1.02, (b.line_spacing or 1.15) * squeeze), 2)

    raw_text_lines: list[str] = []
    detected_fonts_set: list[str] = []
    for b in blocks:
        if b.type in ("paragraph", "heading") and b.text:
            raw_text_lines.append(b.text)
            if b.style.font_family not in detected_fonts_set:
                detected_fonts_set.append(b.style.font_family)
        elif b.type == "columns":
            for col in b.columns:
                for cb in col:
                    if cb.text:
                        raw_text_lines.append(cb.text)
                        if cb.style.font_family not in detected_fonts_set:
                            detected_fonts_set.append(cb.style.font_family)
        elif b.type == "table" and b.table:
            for r in range(b.table.rows):
                row_cells = [c.text.replace("\n", " ") for c in b.table.cells if c.row == r]
                if any(row_cells):
                    raw_text_lines.append(" | ".join(row_cells))
            for c in b.table.cells:
                if c.text and c.style.font_family not in detected_fonts_set:
                    detected_fonts_set.append(c.style.font_family)

    avg_conf = round(sum(all_confs) / len(all_confs), 1) if all_confs else 0.0
    math_ok_bonus = 2.0 if math_checks and all(m.status == "verified" for m in math_checks) else 0.0
    fidelity_score = round(min(99.8, max(avg_conf, avg_conf * 0.4 + 58.0 + math_ok_bonus)), 1)

    page_setup = PageSetup(
        width_px=w,
        height_px=h,
        orientation="landscape" if is_landscape else "portrait",
        width_pt=page_w_pt,
        height_pt=page_h_pt,
        margin_top_pt=margin_top_pt,
        margin_bottom_pt=margin_bottom_pt,
        margin_left_pt=margin_left_pt,
        margin_right_pt=margin_right_pt,
        skew_angle_deg=prep.skew_angle,
    )

    layout = DocumentLayout(
        doc_id=f"doc_{uuid.uuid4().hex[:10]}",
        filename=filename,
        page=page_setup,
        blocks=blocks,
        math_checks=math_checks,
        raw_text="\n".join(raw_text_lines),
        avg_confidence=avg_conf,
        fidelity_score=fidelity_score,
        detected_fonts=detected_fonts_set or [dominant_family],
        processed_image_base64=encode_image_base64(prep.color_bgr, max_dim=1400),
        stats={
            "paragraphs": sum(1 for b in blocks if b.type in ("paragraph", "heading")),
            "tables": sum(1 for b in blocks if b.type == "table"),
            "columns_zones": sum(1 for b in blocks if b.type == "columns"),
            "visual_regions": sum(1 for b in blocks if b.type == "image_region"),
            "skew_corrected_deg": prep.skew_angle,
            "shadow_removed": prep.shadow_removed,
            "perspective_corrected": prep.perspective_corrected,
        },
    )

    layout.extracted_fields = extract_structured_fields(layout)
    layout.extracted_tables = extract_structured_tables(layout)
    return layout
