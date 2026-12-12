from __future__ import annotations

import base64
import io
from docx import Document
from docx.enum.section import WD_ORIENT
from docx.enum.table import WD_ALIGN_VERTICAL, WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement, parse_xml
from docx.oxml.ns import nsdecls, qn
from docx.shared import Pt, RGBColor

from models import DocumentBlock, DocumentLayout, TableModel, TextStyle


ALIGN_MAP = {
    "left": WD_ALIGN_PARAGRAPH.LEFT,
    "center": WD_ALIGN_PARAGRAPH.CENTER,
    "right": WD_ALIGN_PARAGRAPH.RIGHT,
    "justify": WD_ALIGN_PARAGRAPH.JUSTIFY,
}

VALIGN_MAP = {
    "top": WD_ALIGN_VERTICAL.TOP,
    "middle": WD_ALIGN_VERTICAL.CENTER,
    "bottom": WD_ALIGN_VERTICAL.BOTTOM,
}


def _hex_to_rgb(hex_color: str) -> RGBColor:
    c = (hex_color or "#111111").lstrip("#")
    if len(c) != 6:
        return RGBColor(17, 17, 17)
    try:
        return RGBColor(int(c[0:2], 16), int(c[2:4], 16), int(c[4:6], 16))
    except ValueError:
        return RGBColor(17, 17, 17)


def _apply_run_style(run, style: TextStyle) -> None:
    font = run.font
    font.name = style.font_family
    font.size = Pt(style.font_size)
    font.bold = style.bold
    font.italic = style.italic
    font.underline = style.underline
    font.color.rgb = _hex_to_rgb(style.color)

    # Set OOXML font slots explicitly so Vietnamese glyphs render with the exact font on Windows/macOS/Linux
    rPr = run._r.get_or_add_rPr()
    rFonts = rPr.find(qn("w:rFonts"))
    if rFonts is None:
        rFonts = OxmlElement("w:rFonts")
        rPr.insert(0, rFonts)
    rFonts.set(qn("w:ascii"), style.font_family)
    rFonts.set(qn("w:hAnsi"), style.font_family)
    rFonts.set(qn("w:cs"), style.font_family)
    rFonts.set(qn("w:eastAsia"), style.font_family)


def _set_cell_shading(cell, hex_color: str | None) -> None:
    if not hex_color:
        return
    fill = hex_color.lstrip("#").upper()
    if len(fill) != 6:
        return
    tcPr = cell._tc.get_or_add_tcPr()
    shd = parse_xml(f'<w:shd {nsdecls("w")} w:val="clear" w:color="auto" w:fill="{fill}"/>')
    tcPr.append(shd)


def _set_cell_margins(cell, top: int = 55, bottom: int = 55, left: int = 90, right: int = 90) -> None:
    tcPr = cell._tc.get_or_add_tcPr()
    tcMar = OxmlElement("w:tcMar")
    for side, val in (("top", top), ("bottom", bottom), ("left", left), ("right", right)):
        node = OxmlElement(f"w:{side}")
        node.set(qn("w:w"), str(val))
        node.set(qn("w:type"), "dxa")
        tcMar.append(node)
    tcPr.append(tcMar)


def _set_table_borders(
    table,
    has_borders: bool,
    color: str = "#222222",
    sz_eighths: int = 6,
    border_style: str = "all",
) -> None:
    tblPr = table._tbl.tblPr
    existing = tblPr.find(qn("w:tblBorders"))
    if existing is not None:
        tblPr.remove(existing)

    effective_style = "none" if not has_borders else border_style
    hex_c = color.lstrip("#").upper()
    sz = str(sz_eighths)

    if effective_style == "none":
        borders_xml = (
            f'<w:tblBorders {nsdecls("w")}>'
            '<w:top w:val="none" w:sz="0" w:space="0" w:color="FFFFFF"/>'
            '<w:left w:val="none" w:sz="0" w:space="0" w:color="FFFFFF"/>'
            '<w:bottom w:val="none" w:sz="0" w:space="0" w:color="FFFFFF"/>'
            '<w:right w:val="none" w:sz="0" w:space="0" w:color="FFFFFF"/>'
            '<w:insideH w:val="none" w:sz="0" w:space="0" w:color="FFFFFF"/>'
            '<w:insideV w:val="none" w:sz="0" w:space="0" w:color="FFFFFF"/>'
            "</w:tblBorders>"
        )
    elif effective_style == "horizontal":
        borders_xml = (
            f'<w:tblBorders {nsdecls("w")}>'
            f'<w:top w:val="single" w:sz="{sz}" w:space="0" w:color="{hex_c}"/>'
            '<w:left w:val="none" w:sz="0" w:space="0" w:color="FFFFFF"/>'
            f'<w:bottom w:val="single" w:sz="{sz}" w:space="0" w:color="{hex_c}"/>'
            '<w:right w:val="none" w:sz="0" w:space="0" w:color="FFFFFF"/>'
            f'<w:insideH w:val="single" w:sz="{sz}" w:space="0" w:color="{hex_c}"/>'
            '<w:insideV w:val="none" w:sz="0" w:space="0" w:color="FFFFFF"/>'
            "</w:tblBorders>"
        )
    else:
        borders_xml = (
            f'<w:tblBorders {nsdecls("w")}>'
            f'<w:top w:val="single" w:sz="{sz}" w:space="0" w:color="{hex_c}"/>'
            f'<w:left w:val="single" w:sz="{sz}" w:space="0" w:color="{hex_c}"/>'
            f'<w:bottom w:val="single" w:sz="{sz}" w:space="0" w:color="{hex_c}"/>'
            f'<w:right w:val="single" w:sz="{sz}" w:space="0" w:color="{hex_c}"/>'
            f'<w:insideH w:val="single" w:sz="{sz}" w:space="0" w:color="{hex_c}"/>'
            f'<w:insideV w:val="single" w:sz="{sz}" w:space="0" w:color="{hex_c}"/>'
            "</w:tblBorders>"
        )
    tblPr.append(parse_xml(borders_xml))


def _set_table_fixed_layout(table, total_width_pt: float) -> None:
    tblPr = table._tbl.tblPr
    tblW = OxmlElement("w:tblW")
    tblW.set(qn("w:w"), str(int(round(total_width_pt * 20))))
    tblW.set(qn("w:type"), "dxa")
    tblPr.append(tblW)

    tblLayout = OxmlElement("w:tblLayout")
    tblLayout.set(qn("w:type"), "fixed")
    tblPr.append(tblLayout)


def _set_cell_width_pt(cell, width_pt: float) -> None:
    tcPr = cell._tc.get_or_add_tcPr()
    for old in tcPr.findall(qn("w:tcW")):
        tcPr.remove(old)
    tcW = OxmlElement("w:tcW")
    tcW.set(qn("w:w"), str(max(120, int(round(width_pt * 20)))))
    tcW.set(qn("w:type"), "dxa")
    tcPr.append(tcW)


def _add_paragraph_block(container, block: DocumentBlock) -> None:
    p = container.add_paragraph()
    p.alignment = ALIGN_MAP.get(block.style.align, WD_ALIGN_PARAGRAPH.LEFT)
    pf = p.paragraph_format
    pf.space_before = Pt(max(0.0, block.space_before_pt))
    pf.space_after = Pt(max(0.0, block.space_after_pt))
    pf.line_spacing = max(1.0, min(1.5, block.line_spacing or 1.15))
    if block.indent_left_pt > 0 and block.style.align in ("left", "justify"):
        pf.left_indent = Pt(block.indent_left_pt)
    if getattr(block, "first_line_indent_pt", 0.0) > 0 and block.style.align in ("left", "justify"):
        pf.first_line_indent = Pt(block.first_line_indent_pt)

    if block.runs and len(block.runs) > 1:
        for idx, run_m in enumerate(block.runs):
            txt = run_m.text if idx == 0 else (" " + run_m.text)
            r = p.add_run(txt)
            _apply_run_style(r, run_m.style)
    else:
        r = p.add_run(block.text)
        _apply_run_style(r, block.style)


def _add_divider_block(doc: Document, block: DocumentBlock) -> None:
    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(2)
    p.paragraph_format.space_after = Pt(4)
    pPr = p._p.get_or_add_pPr()
    hex_c = block.line_color.lstrip("#").upper()
    sz = max(4, min(24, int(round(block.line_thickness_pt * 8))))
    pBdr = parse_xml(
        f'<w:pBdr {nsdecls("w")}>'
        f'<w:bottom w:val="single" w:sz="{sz}" w:space="1" w:color="{hex_c}"/>'
        f"</w:pBdr>"
    )
    pPr.append(pBdr)


def _add_columns_block(doc: Document, block: DocumentBlock, content_width_pt: float) -> None:
    n_cols = len(block.columns)
    if n_cols == 0:
        return
    tbl = doc.add_table(rows=1, cols=n_cols)
    tbl.alignment = WD_TABLE_ALIGNMENT.CENTER
    _set_table_borders(tbl, has_borders=False)
    _set_table_fixed_layout(tbl, content_width_pt)

    ratios = block.col_widths_ratio if len(block.col_widths_ratio) == n_cols else [1.0 / n_cols] * n_cols
    total_r = sum(ratios) or 1.0
    col_pts = [content_width_pt * (r / total_r) for r in ratios]

    row = tbl.rows[0]
    for c_idx, col_blocks in enumerate(block.columns):
        cell = row.cells[c_idx]
        _set_cell_width_pt(cell, col_pts[c_idx])
        _set_cell_margins(cell, top=20, bottom=20, left=40, right=40)
        cell.vertical_alignment = WD_ALIGN_VERTICAL.TOP

        # Reuse default first paragraph inside cell
        for b_idx, cb in enumerate(col_blocks):
            p = cell.paragraphs[0] if b_idx == 0 else cell.add_paragraph()
            p.alignment = ALIGN_MAP.get(cb.style.align, WD_ALIGN_PARAGRAPH.LEFT)
            p.paragraph_format.space_before = Pt(0)
            p.paragraph_format.space_after = Pt(2)
            p.paragraph_format.line_spacing = 1.12
            if cb.runs and len(cb.runs) > 1:
                for idx, run_m in enumerate(cb.runs):
                    txt = run_m.text if idx == 0 else (" " + run_m.text)
                    r = p.add_run(txt)
                    _apply_run_style(r, run_m.style)
            else:
                r = p.add_run(cb.text)
                _apply_run_style(r, cb.style)


def _add_table_block(doc: Document, table_m: TableModel, content_width_pt: float) -> None:
    if table_m.rows <= 0 or table_m.cols <= 0:
        return

    tbl = doc.add_table(rows=table_m.rows, cols=table_m.cols)
    tbl.alignment = WD_TABLE_ALIGNMENT.CENTER
    _set_table_borders(
        tbl,
        has_borders=table_m.has_borders,
        color=table_m.border_color,
        sz_eighths=6,
        border_style=table_m.border_style,
    )
    _set_table_fixed_layout(tbl, content_width_pt)

    ratios = (
        table_m.col_widths_ratio
        if len(table_m.col_widths_ratio) == table_m.cols
        else [1.0 / table_m.cols] * table_m.cols
    )
    total_r = sum(ratios) or 1.0
    col_pts = [content_width_pt * (r / total_r) for r in ratios]

    # Set row heights
    for r_idx in range(table_m.rows):
        if r_idx < len(table_m.row_heights_pt):
            tbl.rows[r_idx].height = Pt(max(16.0, table_m.row_heights_pt[r_idx]))

    # Set base column widths first
    for r_idx in range(table_m.rows):
        for c_idx in range(table_m.cols):
            _set_cell_width_pt(tbl.cell(r_idx, c_idx), col_pts[c_idx])

    # Apply merges & populate content/styles
    for cm in table_m.cells:
        if cm.row >= table_m.rows or cm.col >= table_m.cols:
            continue
        end_r = min(table_m.rows - 1, cm.row + max(1, cm.rowspan) - 1)
        end_c = min(table_m.cols - 1, cm.col + max(1, cm.colspan) - 1)

        cell = tbl.cell(cm.row, cm.col)
        if end_r > cm.row or end_c > cm.col:
            cell = cell.merge(tbl.cell(end_r, end_c))

        merged_width = sum(col_pts[cm.col : end_c + 1])
        _set_cell_width_pt(cell, merged_width)
        _set_cell_shading(cell, cm.bg_color)
        _set_cell_margins(cell, top=55, bottom=55, left=85, right=85)
        cell.vertical_alignment = VALIGN_MAP.get(cm.valign, WD_ALIGN_VERTICAL.CENTER)

        lines = cm.text.split("\n") if cm.text else [""]
        for l_idx, line_txt in enumerate(lines):
            p = cell.paragraphs[0] if l_idx == 0 else cell.add_paragraph()
            p.alignment = ALIGN_MAP.get(cm.style.align, WD_ALIGN_PARAGRAPH.LEFT)
            p.paragraph_format.space_before = Pt(0)
            p.paragraph_format.space_after = Pt(1.5)
            p.paragraph_format.line_spacing = 1.12
            r = p.add_run(line_txt)
            run_style = cm.runs[l_idx].style if l_idx < len(cm.runs) else cm.style
            _apply_run_style(r, run_style)


def _add_image_region_block(doc: Document, block: DocumentBlock, content_width_pt: float) -> None:
    if not block.image_base64 or "," not in block.image_base64:
        return
    try:
        raw = base64.b64decode(block.image_base64.split(",", 1)[1])
        stream = io.BytesIO(raw)
        p = doc.add_paragraph()
        p.alignment = ALIGN_MAP.get(block.style.align, WD_ALIGN_PARAGRAPH.LEFT)
        run = p.add_run()
        target_w = max(36.0, min(content_width_pt * 0.45, content_width_pt * block.width_ratio))
        run.add_picture(stream, width=Pt(target_w))
    except Exception:
        return


def generate_clone_docx(layout: DocumentLayout, include_visual_regions: bool = True) -> bytes:
    """
    Generate a high-fidelity .docx document matching the analyzed image's page setup,
    margins, tables, merged cells, shading, borders, multi-column zones, and exact typography.
    """
    doc = Document()

    # Configure page dimensions & margins
    sec = doc.sections[0]
    if layout.page.orientation == "landscape":
        sec.orientation = WD_ORIENT.LANDSCAPE
        sec.page_width = Pt(layout.page.width_pt)
        sec.page_height = Pt(layout.page.height_pt)
    else:
        sec.orientation = WD_ORIENT.PORTRAIT
        sec.page_width = Pt(layout.page.width_pt)
        sec.page_height = Pt(layout.page.height_pt)

    sec.top_margin = Pt(layout.page.margin_top_pt)
    sec.bottom_margin = Pt(layout.page.margin_bottom_pt)
    sec.left_margin = Pt(layout.page.margin_left_pt)
    sec.right_margin = Pt(layout.page.margin_right_pt)

    content_width_pt = max(
        200.0,
        layout.page.width_pt - layout.page.margin_left_pt - layout.page.margin_right_pt,
    )

    # Set default Normal style font to dominant detected font
    dominant_font = layout.detected_fonts[0] if layout.detected_fonts else "Times New Roman"
    normal = doc.styles["Normal"]
    normal.font.name = dominant_font
    normal.font.size = Pt(11)

    for block in layout.blocks:
        if block.type in ("paragraph", "heading"):
            _add_paragraph_block(doc, block)
        elif block.type == "columns":
            _add_columns_block(doc, block, content_width_pt)
        elif block.type == "table" and block.table:
            _add_table_block(doc, block.table, content_width_pt)
            # Add tiny spacer after table so consecutive tables don't fuse in Word
            sp = doc.add_paragraph()
            sp.paragraph_format.space_before = Pt(0)
            sp.paragraph_format.space_after = Pt(2)
        elif block.type == "divider":
            _add_divider_block(doc, block)
        elif block.type == "image_region" and include_visual_regions:
            _add_image_region_block(doc, block, content_width_pt)

    buf = io.BytesIO()
    doc.save(buf)
    return buf.getvalue()
