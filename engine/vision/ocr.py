from __future__ import annotations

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
from .typography import analyze_line_typography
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
    config = f"--oem 3 --psm {psm}"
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
    For any line with < 92% OCR confidence or tricky punctuation, crop it cleanly,
    upscale 2.2x with cubic interpolation, and re-run focused single-line OCR (psm=7).
    Keep whichever yields higher confidence!
    """
    if ln.avg_conf >= 92.5 and len(ln.text) >= 4:
        return ln

    h_img, w_img = ocr_ready.shape[:2]
    pad_x = 8
    pad_y = 6
    x1 = max(0, ln.bbox.x - pad_x)
    y1 = max(0, ln.bbox.y - pad_y)
    x2 = min(w_img, ln.bbox.x + ln.bbox.w + pad_x)
    y2 = min(h_img, ln.bbox.y + ln.bbox.h + pad_y)
    if x2 - x1 < 12 or y2 - y1 < 8:
        return ln

    crop_gray = ocr_ready[y1:y2, x1:x2]
    if float(np.median(crop_gray)) < 130.0:
        crop_gray = 255 - crop_gray

    bordered = cv2.copyMakeBorder(crop_gray, 12, 12, 12, 12, cv2.BORDER_CONSTANT, value=255)
    scale = 2.2 if bordered.shape[0] < 90 else 1.5
    upscaled = cv2.resize(bordered, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)
    words = _run_tesseract_words(upscaled, lang=lang, psm=7)
    if not words:
        return ln

    new_conf = sum(w.conf for w in words) / len(words)
    if new_conf > ln.avg_conf + 1.5:
        mapped_words: list[OCRWord] = []
        for w in words:
            wx = int(round(w.bbox.x / scale)) - 12 + x1
            wy = int(round(w.bbox.y / scale)) - 12 + y1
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
    ).model_copy(update={"align": line_style.align, "font_size": line_style.font_size})

    right_style = analyze_line_typography(
        color_bgr=color_bgr,
        bbox=right_bbox,
        text=right_txt,
        page_width_px=page_width_px,
        page_width_pt=page_width_pt,
        container_x=container_x,
        container_w=container_w,
        default_font_family=line_style.font_family,
    ).model_copy(update={"align": line_style.align, "font_size": line_style.font_size})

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


def _build_columns_or_paragraphs(
    lines: list[tuple[OCRLine, TextStyle, list[TextRun]]],
    content_x: int,
    content_w: int,
    px_per_pt: float,
) -> list[DocumentBlock]:
    if not lines:
        return []

    blocks: list[DocumentBlock] = []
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

    i = 0
    while i < len(rows):
        row = sorted(rows[i], key=lambda item: item[0].bbox.x)

        if len(row) == 2:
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
            ln, st, runs = row[0]
        else:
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
            runs = [TextRun(text=combined_text, style=st, bbox=ln.bbox, confidence=ln.avg_conf)]

        is_heading = (st.font_size >= 14.0 and st.bold) or (st.font_size >= 16.0)
        indent_px = max(0, ln.bbox.x - content_x)
        indent_pt = round(indent_px / px_per_pt, 1) if st.align == "left" and indent_px > 18 else 0.0

        blocks.append(
            DocumentBlock(
                id=f"blk_{uuid.uuid4().hex[:8]}",
                type="heading" if is_heading else "paragraph",
                bbox=ln.bbox,
                text=ln.text,
                runs=runs,
                style=st,
                indent_left_pt=indent_pt,
                space_after_pt=3.5 if not is_heading else 5.0,
            )
        )
        i += 1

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

    # 3. Typography analysis + dominant font detection + inline mixed run extraction
    initial_styles: list[tuple[OCRLine, TextStyle]] = []
    family_votes: Counter[str] = Counter()
    all_confs: list[float] = []

    for ln in non_table_lines:
        st = analyze_line_typography(
            color_bgr=prep.color_bgr,
            bbox=ln.bbox,
            text=ln.text,
            page_width_px=w,
            page_width_pt=page_w_pt,
            container_x=content_x1,
            container_w=content_w,
        )
        initial_styles.append((ln, st))
        if len(ln.text.strip()) >= 5:
            family_votes[st.font_family] += len(ln.text.strip())
        all_confs.append(ln.avg_conf)

    dominant_family = family_votes.most_common(1)[0][0] if family_votes else "Times New Roman"

    stabilized_lines: list[tuple[OCRLine, TextStyle, list[TextRun]]] = []
    for ln, st in initial_styles:
        if len(ln.text.strip()) < 10 and st.font_family != dominant_family:
            st = st.model_copy(update={"font_family": dominant_family})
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
            est_height_pt += max(14.0, b.style.font_size * 1.35)

    if est_height_pt > page_h_pt * 0.96:
        squeeze = max(0.55, (page_h_pt * 0.90) / est_height_pt)
        for b in blocks:
            b.space_before_pt = round(b.space_before_pt * squeeze, 1)
            b.space_after_pt = round(b.space_after_pt * squeeze, 1)
            b.line_spacing = round(max(1.0, 1.15 * squeeze), 2)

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
