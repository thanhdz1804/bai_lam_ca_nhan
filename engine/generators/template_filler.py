from __future__ import annotations

import copy
import io
import re
import uuid
from docx import Document
from docx.shared import Pt
from openpyxl import load_workbook
from openpyxl.utils import column_index_from_string, get_column_letter

from models import FieldMapping, TemplateInspectResponse, TemplateSlot
from vision.extractor import normalize_vi


PLACEHOLDER_RE = re.compile(r"\{\{\s*([^{}]+?)\s*\}\}|\[\[\s*([^\[\]]+?)\s*\]\]")
# Matches one or MULTIPLE "Label: ......." or "Label: ______" segments even on the SAME paragraph line!
INLINE_DOTTED_RE = re.compile(r"([A-Za-zÀ-Ỹà-ỹ0-9][^:.\n]{1,42}?)\s*:\s*([._…\-–]{3,})")
# Matches standalone trailing-colon lines like "Họ và tên:" or "Địa chỉ:"
TRAILING_COLON_RE = re.compile(r"^([A-Za-zÀ-Ỹà-ỹ][^:\n]{1,48}?)\s*:\s*$")


def _parse_excel_value(val: str) -> tuple[int | float | str, str | None]:
    raw = val.strip()
    if not raw:
        return raw, None
    # Preserve leading zeros (phone numbers, CCCD, invoice codes) strictly as text
    if raw.startswith("0") and len(raw) > 1 and not raw.startswith("0.") and not raw.startswith("0,"):
        return raw, None
    if re.fullmatch(r"[1-9]\d{0,2}(?:\.\d{3})+", raw):
        return int(raw.replace(".", "")), "#,##0"
    if re.fullmatch(r"[1-9]\d{0,2}(?:,\d{3})+", raw):
        return int(raw.replace(",", "")), "#,##0"
    if re.fullmatch(r"[1-9]\d{0,7}", raw):
        return int(raw), "#,##0"
    return raw, None


def _is_stt_label(label: str) -> bool:
    return normalize_vi(label) in ("stt", "tt", "so tt", "no", "so thu tu")


def _inspect_docx(data: bytes, filename: str, template_id: str) -> TemplateInspectResponse:
    doc = Document(io.BytesIO(data))
    slots: list[TemplateSlot] = []
    seen_keys: set[str] = set()
    preview_lines: list[str] = []

    def add_slot(
        label: str,
        placeholder: str,
        loc_type: str,
        context: str,
        row_idx: int | None = None,
        table_idx: int | None = None,
        col_idx: int | None = None,
    ) -> None:
        key = f"{loc_type}:{placeholder}"
        if key in seen_keys:
            return
        seen_keys.add(key)
        slots.append(
            TemplateSlot(
                id=f"slot_{uuid.uuid4().hex[:8]}",
                label=label.strip(),
                normalized_label=normalize_vi(label),
                placeholder=placeholder,
                location_type=loc_type,  # type: ignore[arg-type]
                sample_context=context[:90],
                row_index=row_idx,
                table_index=table_idx,
                col_index=col_idx,
            )
        )

    def scan_paragraph_text(text: str, p_idx: int, prefix: str = "") -> None:
        s = text.strip()
        if not s:
            return
        if len(preview_lines) < 40:
            preview_lines.append(s)

        # 1. Explicit {{tag}} or [[tag]]
        for m in PLACEHOLDER_RE.finditer(s):
            raw_tag = m.group(0)
            inner = (m.group(1) or m.group(2) or "").strip()
            pretty_label = inner.replace("_", " ").replace("-", " ").strip()
            add_slot(pretty_label, raw_tag, "docx_placeholder", s)

        # 2. One or MULTIPLE inline dotted/underscore fields on the same line: "Tôi tên là: ..... Sinh ngày: ....."
        found_dotted = False
        for dm in INLINE_DOTTED_RE.finditer(s):
            found_dotted = True
            lbl = dm.group(1).strip()
            # Avoid taking trailing words from previous sentence if long
            if len(lbl) > 36 and "," in lbl:
                lbl = lbl.split(",")[-1].strip()
            add_slot(lbl, f"DOTLINE::{prefix}{p_idx}::{lbl}", "docx_dotted_line", s, row_idx=p_idx)

        # 3. Standalone blank trailing-colon lines like "Họ và tên:" (with no dots and no value)
        if not found_dotted and not PLACEHOLDER_RE.search(s):
            tm = TRAILING_COLON_RE.match(s)
            if tm:
                lbl = tm.group(1).strip()
                # Skip introductory headers like "Kính gửi:" only if wanted? Actually "Kính gửi:" IS fillable!
                add_slot(lbl, f"BLANKCOLON::{prefix}{p_idx}::{lbl}", "docx_blank_colon", s, row_idx=p_idx)

    for p_idx, p in enumerate(doc.paragraphs):
        scan_paragraph_text(p.text, p_idx)

    for t_idx, tbl in enumerate(doc.tables):
        # First inspect table header row (if >= 3 short columns) as a multi-column list table!
        if len(tbl.rows) >= 1 and len(tbl.columns) >= 3:
            first_row_cells = [c.text.strip() for c in tbl.rows[0].cells]
            short_headers = [
                (c_idx, txt)
                for c_idx, txt in enumerate(first_row_cells)
                if txt and len(txt) <= 32 and not PLACEHOLDER_RE.search(txt) and not txt.endswith(":")
            ]
            # Check that it's a true list header (at least 3 columns and either only 1 row or empty/data rows below)
            if len(short_headers) >= 3:
                for c_idx, h_lbl in short_headers:
                    if _is_stt_label(h_lbl):
                        continue
                    add_slot(
                        h_lbl,
                        f"DOCXTBLCOL::{t_idx}:{c_idx}",
                        "docx_table_column",
                        f"Bảng Word {t_idx + 1} · Cột {c_idx + 1} ({h_lbl})",
                        row_idx=0,
                        table_idx=t_idx,
                        col_idx=c_idx,
                    )

        for r_idx, row in enumerate(tbl.rows):
            row_texts = [c.text.strip() for c in row.cells]
            if any(row_texts) and len(preview_lines) < 40:
                preview_lines.append(" | ".join(row_texts))
            for c_idx, cell in enumerate(row.cells):
                for cp_idx, p in enumerate(cell.paragraphs):
                    scan_paragraph_text(p.text, cp_idx, prefix=f"T{t_idx}R{r_idx}C{c_idx}_")

                # Key | Empty Value pairs in Word form tables
                if c_idx + 1 < len(row.cells):
                    lbl = row.cells[c_idx].text.strip(" :\n\t")
                    nxt = row.cells[c_idx + 1].text.strip()
                    if lbl and len(lbl) <= 45 and (not nxt or re.fullmatch(r"[._…\-\s]+", nxt)):
                        if not PLACEHOLDER_RE.search(lbl) and r_idx > 0 or len(tbl.columns) == 2:
                            add_slot(
                                lbl,
                                f"TBLCELL::{t_idx}:{r_idx}:{c_idx + 1}",
                                "docx_table_cell",
                                f"Bảng {t_idx + 1} · Dòng {r_idx + 1} · {lbl}",
                                row_idx=r_idx,
                                table_idx=t_idx,
                                col_idx=c_idx + 1,
                            )

    return TemplateInspectResponse(
        template_id=template_id,
        filename=filename,
        file_type="docx",
        slots=slots,
        preview_lines=preview_lines,
        existing_data_rows=0,
    )


def _inspect_xlsx(data: bytes, filename: str, template_id: str) -> TemplateInspectResponse:
    wb = load_workbook(io.BytesIO(data))
    slots: list[TemplateSlot] = []
    seen_keys: set[str] = set()
    preview_lines: list[str] = []
    next_append_row: int | None = None
    existing_data_rows = 0

    for sheet_name in wb.sheetnames:
        ws = wb[sheet_name]
        max_r = min(max(ws.max_row or 1, 25), 120)
        max_c = min(max(ws.max_column or 1, 12), 30)

        header_row_found = False

        for r in range(1, max_r + 1):
            row_vals = [ws.cell(row=r, column=c).value for c in range(1, max_c + 1)]
            non_empty = [str(v).strip() for v in row_vals if v is not None and str(v).strip()]
            if non_empty and len(preview_lines) < 40:
                preview_lines.append(f"[{sheet_name} R{r}] " + " | ".join(non_empty[:8]))

            # 1. Explicit {{tag}} placeholders
            for c in range(1, max_c + 1):
                val = row_vals[c - 1]
                if not isinstance(val, str):
                    continue
                for m in PLACEHOLDER_RE.finditer(val):
                    raw_tag = m.group(0)
                    inner = (m.group(1) or m.group(2) or "").strip()
                    pretty = inner.replace("_", " ").replace("-", " ").strip()
                    ref = f"{get_column_letter(c)}{r}"
                    sig = f"xlsx_ph:{sheet_name}:{ref}:{raw_tag}"
                    if sig not in seen_keys:
                        seen_keys.add(sig)
                        slots.append(
                            TemplateSlot(
                                id=f"slot_{uuid.uuid4().hex[:8]}",
                                label=pretty,
                                normalized_label=normalize_vi(pretty),
                                placeholder=raw_tag,
                                location_type="xlsx_placeholder",
                                sample_context=f"{sheet_name}!{ref}: {val[:60]}",
                                sheet_name=sheet_name,
                                cell_ref=ref,
                                col_letter=get_column_letter(c),
                                row_index=r,
                            )
                        )

            # 2. Key-Value pairs like "Khách hàng:" in col C followed by empty col C+1
            for c in range(1, max_c):
                val = row_vals[c - 1]
                nxt = row_vals[c]
                if isinstance(val, str) and val.strip().endswith(":") and (nxt is None or str(nxt).strip() == ""):
                    lbl = val.strip().rstrip(":").strip()
                    if 2 <= len(lbl) <= 45:
                        ref = f"{get_column_letter(c + 1)}{r}"
                        sig = f"xlsx_kv:{sheet_name}:{ref}"
                        if sig not in seen_keys:
                            seen_keys.add(sig)
                            slots.append(
                                TemplateSlot(
                                    id=f"slot_{uuid.uuid4().hex[:8]}",
                                    label=lbl,
                                    normalized_label=normalize_vi(lbl),
                                    placeholder=f"{sheet_name}!{ref}",
                                    location_type="xlsx_key_cell",
                                    sample_context=f"{sheet_name}!{ref} (cạnh '{lbl}:')",
                                    sheet_name=sheet_name,
                                    cell_ref=ref,
                                    col_letter=get_column_letter(c + 1),
                                    row_index=r,
                                )
                            )

            # 3. Table Header Row detection (supports files that ALREADY have existing rows below!)
            if not header_row_found and len(non_empty) >= 3:
                header_cells = [
                    (c, str(row_vals[c - 1]).strip())
                    for c in range(1, max_c + 1)
                    if isinstance(row_vals[c - 1], str)
                    and 1 <= len(str(row_vals[c - 1]).strip()) <= 36
                    and not str(row_vals[c - 1]).strip().endswith(":")
                    and not PLACEHOLDER_RE.search(str(row_vals[c - 1]))
                ]
                if len(header_cells) >= 3:
                    header_row_found = True
                    col_indices = [c_idx for c_idx, _ in header_cells]
                    next_r = _find_next_empty_row(ws, r, col_indices)
                    if next_append_row is None:
                        next_append_row = next_r
                        existing_data_rows = max(0, next_r - r - 1)

                    for c_idx, h_label in header_cells:
                        if _is_stt_label(h_label):
                            continue
                        col_l = get_column_letter(c_idx)
                        sig = f"xlsx_col:{sheet_name}:{col_l}:{r}"
                        if sig not in seen_keys:
                            seen_keys.add(sig)
                            slots.append(
                                TemplateSlot(
                                    id=f"slot_{uuid.uuid4().hex[:8]}",
                                    label=h_label,
                                    normalized_label=normalize_vi(h_label),
                                    placeholder=f"{sheet_name}!COL:{col_l}@{r}",
                                    location_type="xlsx_table_column",
                                    sample_context=f"Cột {col_l} ({h_label}) · Ghi tiếp dòng {next_r}",
                                    sheet_name=sheet_name,
                                    col_letter=col_l,
                                    row_index=r,
                                    col_index=c_idx,
                                )
                            )

    return TemplateInspectResponse(
        template_id=template_id,
        filename=filename,
        file_type="xlsx",
        slots=slots,
        preview_lines=preview_lines,
        sheet_names=list(wb.sheetnames),
        next_append_row=next_append_row,
        existing_data_rows=existing_data_rows,
    )


def inspect_template_bytes(data: bytes, filename: str) -> TemplateInspectResponse:
    ext = filename.lower().rsplit(".", 1)[-1] if "." in filename else ""
    tid = f"tpl_{uuid.uuid4().hex[:10]}"
    if ext == "docx":
        return _inspect_docx(data, filename, tid)
    if ext in ("xlsx", "xlsm"):
        return _inspect_xlsx(data, filename, tid)
    raise ValueError("Chỉ hỗ trợ file mẫu định dạng Word (.docx) hoặc Excel (.xlsx).")


def _replace_in_paragraph_preserve_style(paragraph, old_str: str, new_val: str) -> bool:
    full = paragraph.text
    if old_str not in full:
        return False

    replaced = False
    for run in paragraph.runs:
        if old_str in run.text:
            run.text = run.text.replace(old_str, new_val)
            replaced = True
    if replaced:
        return True

    new_full = full.replace(old_str, new_val)
    if paragraph.runs:
        paragraph.runs[0].text = new_full
        for extra_run in paragraph.runs[1:]:
            extra_run.text = ""
    else:
        paragraph.text = new_full
    return True


def _fill_inline_dotted_in_paragraph(paragraph, label: str, new_val: str) -> bool:
    """
    Fill a specific 'Label: .......' slot inside a paragraph that may contain multiple slots!
    Preserves run styling by splicing cleanly at the exact label-colon-dots span.
    """
    txt = paragraph.text
    pattern = re.compile(rf"({re.escape(label)}\s*:\s*)([._…\-–]{{3,}})")
    if not pattern.search(txt):
        return False

    # First try single-run replacement using lambda so leading digits in new_val never collide with \1!
    for run in paragraph.runs:
        if pattern.search(run.text):
            run.text = pattern.sub(lambda match: f"{match.group(1)}{new_val}", run.text, count=1)
            return True

    # If label and dots were split across consecutive runs, locate the first dots run following label
    full_acc = ""
    m = pattern.search(txt)
    if not m:
        return False
    dots_start = m.start(2)
    dots_end = m.end(2)

    pos = 0
    replaced_done = False
    for run in paragraph.runs:
        r_len = len(run.text)
        r_start, r_end = pos, pos + r_len
        pos = r_end
        if r_end <= dots_start or r_start >= dots_end:
            continue
        # Run overlaps the dots region
        local_a = max(0, dots_start - r_start)
        local_b = min(r_len, dots_end - r_start)
        if not replaced_done:
            run.text = run.text[:local_a] + new_val + run.text[local_b:]
            replaced_done = True
        else:
            run.text = run.text[:local_a] + run.text[local_b:]
    return replaced_done


def _fill_blank_colon_paragraph(paragraph, label: str, new_val: str) -> bool:
    txt = paragraph.text.strip()
    tm = TRAILING_COLON_RE.match(txt)
    if not tm or tm.group(1).strip() != label:
        return False

    if paragraph.runs:
        last_run = paragraph.runs[-1]
        # Append a non-bold value run matching font family/size if the label run was bold!
        new_run = paragraph.add_run(f" {new_val}")
        new_run.font.name = last_run.font.name
        new_run.font.size = last_run.font.size
        new_run.font.bold = False
        new_run.font.color.rgb = last_run.font.color.rgb
    else:
        paragraph.text = f"{txt} {new_val}"
    return True


def _copy_docx_cell_formatting(src_cell, dst_cell, text: str) -> None:
    dst_cell.text = ""
    p = dst_cell.paragraphs[0]
    if src_cell.paragraphs:
        sp = src_cell.paragraphs[0]
        p.alignment = sp.alignment
        if sp.runs:
            sr = sp.runs[0]
            r = p.add_run(text)
            r.font.name = sr.font.name
            r.font.size = sr.font.size or Pt(11)
            r.font.bold = False
            r.font.italic = sr.font.italic
            if sr.font.color and sr.font.color.rgb:
                r.font.color.rgb = sr.font.color.rgb
            return
    p.add_run(text)


def _fill_docx(
    data: bytes,
    mappings: list[FieldMapping],
    batch_rows: list[dict[str, str]],
    table_rows: list[list[str]],
) -> bytes:
    doc = Document(io.BytesIO(data))

    ph_mappings = [m for m in mappings if m.location_type == "docx_placeholder" and m.value != ""]
    dot_mappings = [m for m in mappings if m.location_type == "docx_dotted_line" and m.value != ""]
    colon_mappings = [m for m in mappings if m.location_type == "docx_blank_colon" and m.value != ""]
    cell_mappings = [m for m in mappings if m.location_type == "docx_table_cell" and m.value != ""]
    tbl_col_mappings = [m for m in mappings if m.location_type == "docx_table_column"]

    def process_paragraphs(paragraphs) -> None:
        for p in paragraphs:
            for m in ph_mappings:
                _replace_in_paragraph_preserve_style(p, m.placeholder, m.value)
            for m in dot_mappings:
                lbl = m.placeholder.split("::")[-1]
                _fill_inline_dotted_in_paragraph(p, lbl, m.value)
            for m in colon_mappings:
                lbl = m.placeholder.split("::")[-1]
                _fill_blank_colon_paragraph(p, lbl, m.value)

    process_paragraphs(doc.paragraphs)
    for tbl in doc.tables:
        for row in tbl.rows:
            for cell in row.cells:
                process_paragraphs(cell.paragraphs)

    for m in cell_mappings:
        raw = m.placeholder.replace("TBLCELL::", "", 1)
        try:
            t_idx, r_idx, c_idx = [int(x) for x in raw.split(":")]
            cell = doc.tables[t_idx].rows[r_idx].cells[c_idx]
            if cell.paragraphs and cell.paragraphs[0].runs:
                cell.paragraphs[0].runs[0].text = m.value
            elif cell.paragraphs:
                cell.paragraphs[0].text = m.value
            else:
                cell.text = m.value
        except Exception:
            continue

    # Append smartly matched rows into multi-column Word tables by column header!
    if tbl_col_mappings:
        by_table: dict[int, list[FieldMapping]] = {}
        for cm in tbl_col_mappings:
            t_idx = cm.table_index if cm.table_index is not None else 0
            by_table.setdefault(t_idx, []).append(cm)

        for t_idx, cols_list in by_table.items():
            if t_idx >= len(doc.tables):
                continue
            target_tbl = doc.tables[t_idx]
            rows_to_write = (
                batch_rows
                if batch_rows
                else ([{cm.slot_id: cm.value for cm in cols_list}] if any(cm.value != "" for cm in cols_list) else [])
            )
            if not rows_to_write:
                continue

            # Detect STT column in header row 0 to auto-increment numbering
            stt_col_idx: int | None = None
            for c_i, cell in enumerate(target_tbl.rows[0].cells):
                if _is_stt_label(cell.text.strip()):
                    stt_col_idx = c_i
                    break

            existing_data_cnt = max(0, len(target_tbl.rows) - 1)
            style_src_row = target_tbl.rows[-1]

            for r_off, row_dict in enumerate(rows_to_write):
                # Reuse an empty trailing row if row 1 is completely blank
                if len(target_tbl.rows) == 2 and all(not c.text.strip() for c in target_tbl.rows[1].cells) and r_off == 0:
                    dst_row = target_tbl.rows[1]
                    next_stt = 1
                else:
                    dst_row = target_tbl.add_row()
                    next_stt = existing_data_cnt + r_off + 1

                if stt_col_idx is not None and stt_col_idx < len(dst_row.cells):
                    _copy_docx_cell_formatting(style_src_row.cells[stt_col_idx], dst_row.cells[stt_col_idx], str(next_stt))

                for cm in cols_list:
                    if cm.col_index is None or cm.col_index >= len(dst_row.cells):
                        continue
                    val = row_dict.get(cm.slot_id, "")
                    if val != "":
                        _copy_docx_cell_formatting(style_src_row.cells[cm.col_index], dst_row.cells[cm.col_index], val)

    elif table_rows and doc.tables:
        target_tbl = max(doc.tables, key=lambda t: len(t.columns))
        n_cols = len(target_tbl.columns)
        for row_data in table_rows:
            new_row = target_tbl.add_row()
            for c_idx in range(min(n_cols, len(row_data))):
                new_row.cells[c_idx].text = str(row_data[c_idx])

    buf = io.BytesIO()
    doc.save(buf)
    return buf.getvalue()


def _copy_cell_style(src, dst) -> None:
    if src.has_style:
        dst.font = copy.copy(src.font)
        dst.fill = copy.copy(src.fill)
        dst.border = copy.copy(src.border)
        dst.alignment = copy.copy(src.alignment)
        dst.number_format = src.number_format


def _find_next_empty_row(ws, header_row: int, col_indices: list[int]) -> int:
    r = header_row + 1
    max_scan = max(ws.max_row + 1, header_row + 1)
    while r <= max_scan:
        vals = [ws.cell(row=r, column=c).value for c in col_indices]
        if all(v is None or str(v).strip() == "" for v in vals):
            return r
        r += 1
    return r


def _fill_xlsx(
    data: bytes,
    mappings: list[FieldMapping],
    batch_rows: list[dict[str, str]],
    table_rows: list[list[str]],
) -> bytes:
    wb = load_workbook(io.BytesIO(data))

    for m in mappings:
        if m.value == "":
            continue
        sheet_name = m.sheet_name or wb.sheetnames[0]
        if sheet_name not in wb.sheetnames:
            continue
        ws = wb[sheet_name]

        if m.location_type == "xlsx_placeholder" and m.cell_ref:
            cell = ws[m.cell_ref]
            if isinstance(cell.value, str) and m.placeholder in cell.value:
                cell.value = cell.value.replace(m.placeholder, m.value)
            else:
                parsed, num_fmt = _parse_excel_value(m.value)
                cell.value = parsed
                if num_fmt:
                    cell.number_format = num_fmt
        elif m.location_type == "xlsx_key_cell" and m.cell_ref:
            parsed, num_fmt = _parse_excel_value(m.value)
            ws[m.cell_ref].value = parsed
            if num_fmt:
                ws[m.cell_ref].number_format = num_fmt

    col_mappings = [m for m in mappings if m.location_type == "xlsx_table_column"]
    if col_mappings:
        by_sheet: dict[tuple[str, int], list[FieldMapping]] = {}
        for cm in col_mappings:
            key = (cm.sheet_name or wb.sheetnames[0], cm.row_index or 1)
            by_sheet.setdefault(key, []).append(cm)

        for (sname, header_r), cols_list in by_sheet.items():
            if sname not in wb.sheetnames:
                continue
            ws = wb[sname]

            col_indices = [column_index_from_string(cm.col_letter) for cm in cols_list if cm.col_letter]
            if not col_indices:
                continue

            # Detect STT column in header_r so we auto-number sequentially after existing rows!
            stt_col_idx: int | None = None
            for c_i in range(1, min(ws.max_column + 1, 30)):
                hv = ws.cell(row=header_r, column=c_i).value
                if isinstance(hv, str) and _is_stt_label(hv.strip()):
                    stt_col_idx = c_i
                    break

            scan_cols = col_indices + ([stt_col_idx] if stt_col_idx and stt_col_idx not in col_indices else [])
            rows_to_write: list[dict[str, str]] = []
            if batch_rows:
                rows_to_write = batch_rows
            elif any(cm.value != "" for cm in cols_list):
                rows_to_write = [{cm.slot_id: cm.value for cm in cols_list}]

            if not rows_to_write:
                continue

            target_r = _find_next_empty_row(ws, header_r, scan_cols)
            style_template_r = target_r - 1 if target_r > header_r + 1 else header_r

            # Determine starting STT number from previous row if numeric, else row offset
            next_stt = 1
            if stt_col_idx and target_r > header_r + 1:
                prev_stt = ws.cell(row=target_r - 1, column=stt_col_idx).value
                try:
                    next_stt = int(prev_stt) + 1
                except (TypeError, ValueError):
                    next_stt = target_r - header_r

            for row_dict in rows_to_write:
                if stt_col_idx is not None:
                    stt_cell = ws.cell(row=target_r, column=stt_col_idx, value=next_stt)
                    if style_template_r > header_r:
                        _copy_cell_style(ws.cell(row=style_template_r, column=stt_col_idx), stt_cell)
                    else:
                        src_h = ws.cell(row=header_r, column=stt_col_idx)
                        if src_h.has_style:
                            stt_cell.border = copy.copy(src_h.border)
                    next_stt += 1

                for cm in cols_list:
                    if not cm.col_letter:
                        continue
                    c_idx = column_index_from_string(cm.col_letter)
                    val = row_dict.get(cm.slot_id, "")
                    if val == "":
                        continue
                    parsed, num_fmt = _parse_excel_value(val)
                    dst = ws.cell(row=target_r, column=c_idx, value=parsed)
                    if style_template_r > header_r:
                        _copy_cell_style(ws.cell(row=style_template_r, column=c_idx), dst)
                    else:
                        src_h = ws.cell(row=header_r, column=c_idx)
                        if src_h.has_style:
                            dst.border = copy.copy(src_h.border)
                    if num_fmt:
                        dst.number_format = num_fmt
                target_r += 1

    if table_rows and wb.sheetnames and not col_mappings:
        ws = wb[wb.sheetnames[0]]
        start_r = ws.max_row + 2
        for r_off, row_vals in enumerate(table_rows):
            for c_off, val in enumerate(row_vals):
                parsed, num_fmt = _parse_excel_value(str(val))
                cell = ws.cell(row=start_r + r_off, column=c_off + 1, value=parsed)
                if num_fmt:
                    cell.number_format = num_fmt

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def fill_template_bytes(
    data: bytes,
    file_type: str,
    mappings: list[FieldMapping],
    batch_rows: list[dict[str, str]] | None = None,
    table_rows: list[list[str]] | None = None,
) -> bytes:
    if file_type == "docx":
        return _fill_docx(data, mappings, batch_rows or [], table_rows or [])
    if file_type == "xlsx":
        return _fill_xlsx(data, mappings, batch_rows or [], table_rows or [])
    raise ValueError(f"Định dạng mẫu không được hỗ trợ: {file_type}")
