from __future__ import annotations

import io
import re
from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

from models import DocumentLayout, TextStyle
from vision.extractor import normalize_vi


def _clean_hex(color: str | None, fallback: str = "111111") -> str:
    if not color:
        return fallback
    c = color.lstrip("#").upper()
    return c if len(c) == 6 else fallback


def _to_excel_font(style: TextStyle) -> Font:
    return Font(
        name=style.font_family or "Times New Roman",
        size=max(8.0, min(36.0, float(style.font_size))),
        bold=style.bold,
        italic=style.italic,
        underline="single" if style.underline else None,
        color=_clean_hex(style.color, "111111"),
    )


def _to_excel_align(style: TextStyle, valign: str = "center") -> Alignment:
    h_map = {"left": "left", "center": "center", "right": "right", "justify": "justify"}
    v_map = {"top": "top", "middle": "center", "bottom": "bottom"}
    return Alignment(
        horizontal=h_map.get(style.align, "left"),
        vertical=v_map.get(valign, "center"),
        wrap_text=True,
    )


def _parse_numeric_cell(text: str) -> tuple[int | float | str, str | None]:
    """
    Parse Vietnamese / standard formatted numbers (e.g. '1.500.000', '12,500', '10%', '25')
    into native Excel numeric values with appropriate number format.
    """
    raw = text.strip()
    if not raw or "\n" in raw:
        return raw, None

    # Percentage e.g. "10%" or "8.5%"
    if re.fullmatch(r"\d+(?:[.,]\d+)?%", raw):
        num = float(raw[:-1].replace(",", ".")) / 100.0
        return num, "0.##%"

    # Pure integer or Vietnamese dot-grouped thousands (e.g. 1.500.000 or 250.000)
    # Do NOT convert leading-zero codes like phone numbers or CCCD (0912..., 0012...)
    if re.fullmatch(r"[1-9]\d{0,2}(?:\.\d{3})+", raw):
        val = int(raw.replace(".", ""))
        return val, "#,##0"

    if re.fullmatch(r"[1-9]\d{0,2}(?:,\d{3})+", raw):
        val = int(raw.replace(",", ""))
        return val, "#,##0"

    if re.fullmatch(r"(?:0|[1-9]\d{0,7})", raw):
        return int(raw), "#,##0"

    return raw, None


def generate_clone_xlsx(layout: DocumentLayout, detect_formulas: bool = True) -> bytes:
    """
    Generate a high-fidelity .xlsx workbook matching the analyzed image's exact grid structure,
    column widths, row heights, merged cells, borders, fills, fonts, colors, and numbers/formulas.
    """
    wb = Workbook()
    ws = wb.active
    ws.title = "Tai_Tao_Tu_Anh"
    ws.views.sheetView[0].showGridLines = True

    # Determine master grid column count & proportional widths from the largest detected table
    tables = [b.table for b in layout.blocks if b.type == "table" and b.table]
    if tables:
        primary_table = max(tables, key=lambda t: t.cols)
        total_cols = max(2, primary_table.cols)
        ratios = (
            primary_table.col_widths_ratio
            if len(primary_table.col_widths_ratio) == total_cols
            else [1.0 / total_cols] * total_cols
        )
    else:
        total_cols = 6
        ratios = [1.0 / total_cols] * total_cols

    # Calibrate total sheet width (~96 Excel char units for A4 portrait, ~136 for landscape)
    total_char_width = 136.0 if layout.page.orientation == "landscape" else 96.0
    ratio_sum = sum(ratios) or 1.0
    for c_idx, r in enumerate(ratios, start=1):
        col_w = max(8.0, round(total_char_width * (r / ratio_sum), 1))
        ws.column_dimensions[get_column_letter(c_idx)].width = col_w

    curr_row = 1

    for block in layout.blocks:
        if block.type in ("paragraph", "heading"):
            if total_cols > 1:
                ws.merge_cells(
                    start_row=curr_row,
                    start_column=1,
                    end_row=curr_row,
                    end_column=total_cols,
                )
            cell = ws.cell(row=curr_row, column=1, value=block.text)
            cell.font = _to_excel_font(block.style)
            cell.alignment = _to_excel_align(block.style, valign="center")
            line_cnt = max(1, len(block.text) // 78 + 1)
            ws.row_dimensions[curr_row].height = max(18.0, block.style.font_size * 1.55 * line_cnt)
            curr_row += 1

        elif block.type == "columns" and len(block.columns) >= 2:
            left_blocks = block.columns[0]
            right_blocks = block.columns[1]
            split_col = max(1, min(total_cols - 1, round(total_cols * (block.col_widths_ratio[0] if block.col_widths_ratio else 0.5))))
            max_lines = max(len(left_blocks), len(right_blocks))
            for idx in range(max_lines):
                if split_col > 1:
                    ws.merge_cells(start_row=curr_row, start_column=1, end_row=curr_row, end_column=split_col)
                if split_col + 1 < total_cols:
                    ws.merge_cells(start_row=curr_row, start_column=split_col + 1, end_row=curr_row, end_column=total_cols)

                row_h = 19.0
                if idx < len(left_blocks):
                    lb = left_blocks[idx]
                    c_l = ws.cell(row=curr_row, column=1, value=lb.text)
                    c_l.font = _to_excel_font(lb.style)
                    c_l.alignment = _to_excel_align(lb.style)
                    row_h = max(row_h, lb.style.font_size * 1.55)
                if idx < len(right_blocks):
                    rb = right_blocks[idx]
                    c_r = ws.cell(row=curr_row, column=split_col + 1, value=rb.text)
                    c_r.font = _to_excel_font(rb.style)
                    c_r.alignment = _to_excel_align(rb.style)
                    row_h = max(row_h, rb.style.font_size * 1.55)
                ws.row_dimensions[curr_row].height = row_h
                curr_row += 1
            curr_row += 1  # Visual breathing space

        elif block.type == "divider":
            thin_side = Side(style="medium", color=_clean_hex(block.line_color, "222222"))
            for c_idx in range(1, total_cols + 1):
                ws.cell(row=curr_row, column=c_idx).border = Border(bottom=thin_side)
            ws.row_dimensions[curr_row].height = 6.0
            curr_row += 1

        elif block.type == "table" and block.table:
            tbl = block.table
            start_row = curr_row
            border_hex = _clean_hex(tbl.border_color, "333333")
            side = Side(style="thin", color=border_hex)
            if tbl.border_style == "horizontal":
                cell_border = Border(top=side, bottom=side)
            elif tbl.border_style == "none" or not tbl.has_borders:
                cell_border = Border()
            else:
                cell_border = Border(left=side, right=side, top=side, bottom=side)

            # Track numeric column ranges for optional SUM formula on "Tổng cộng" row
            col_numeric_rows: dict[int, list[int]] = {}

            for r_off in range(tbl.rows):
                excel_r = start_row + r_off
                rh = tbl.row_heights_pt[r_off] if r_off < len(tbl.row_heights_pt) else 22.0
                ws.row_dimensions[excel_r].height = max(20.0, rh * 1.15)
                for c_off in range(tbl.cols):
                    if tbl.has_borders and tbl.border_style != "none":
                        ws.cell(row=excel_r, column=c_off + 1).border = cell_border

            # Sort cells by row then col so we know data rows before total rows
            sorted_cells = sorted(tbl.cells, key=lambda c: (c.row, c.col))
            row_labels: dict[int, str] = {}
            for cm in sorted_cells:
                if cm.col == 0:
                    row_labels[cm.row] = normalize_vi(cm.text)

            for cm in sorted_cells:
                r1 = start_row + cm.row
                c1 = cm.col + 1
                r2 = r1 + max(1, cm.rowspan) - 1
                c2 = c1 + max(1, cm.colspan) - 1

                if r2 > r1 or c2 > c1:
                    ws.merge_cells(start_row=r1, start_column=c1, end_row=r2, end_column=c2)

                parsed_val, num_fmt = _parse_numeric_cell(cm.text)
                is_total_row = any(
                    kw in row_labels.get(cm.row, "")
                    for kw in ("tong cong", "tong tien", "tong thanh toan", "cong tien")
                )

                cell = ws.cell(row=r1, column=c1)
                if (
                    detect_formulas
                    and is_total_row
                    and isinstance(parsed_val, (int, float))
                    and c1 in col_numeric_rows
                    and len(col_numeric_rows[c1]) >= 2
                ):
                    first_dr = col_numeric_rows[c1][0]
                    last_dr = col_numeric_rows[c1][-1]
                    col_l = get_column_letter(c1)
                    cell.value = f"=SUM({col_l}{first_dr}:{col_l}{last_dr})"
                    cell.number_format = num_fmt or "#,##0"
                else:
                    cell.value = parsed_val
                    if num_fmt:
                        cell.number_format = num_fmt
                    # Record data-row numeric cells (exclude header row 0 and total rows)
                    if cm.row > 0 and not is_total_row and isinstance(parsed_val, (int, float)) and cm.colspan == 1:
                        col_numeric_rows.setdefault(c1, []).append(r1)

                cell.font = _to_excel_font(cm.style)
                cell.alignment = _to_excel_align(cm.style, valign=cm.valign)

                # Apply fill & borders to every cell inside merged area
                fill_obj = (
                    PatternFill(fill_type="solid", start_color=_clean_hex(cm.bg_color), end_color=_clean_hex(cm.bg_color))
                    if cm.bg_color
                    else None
                )
                for rr in range(r1, r2 + 1):
                    for cc in range(c1, c2 + 1):
                        sub = ws.cell(row=rr, column=cc)
                        if tbl.has_borders:
                            sub.border = cell_border
                        if fill_obj:
                            sub.fill = fill_obj

            curr_row = start_row + tbl.rows + 1

    # Configure A4 page setup so printed Excel looks identical to the original document
    ws.page_setup.paperSize = ws.PAPERSIZE_A4
    ws.page_setup.orientation = (
        ws.ORIENTATION_LANDSCAPE if layout.page.orientation == "landscape" else ws.ORIENTATION_PORTRAIT
    )
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    ws.page_setup.fitToWidth = 1
    ws.page_setup.fitToHeight = 0

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()
