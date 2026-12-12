from __future__ import annotations

import html
from models import DocumentBlock, DocumentLayout, TableCellModel, TextStyle


def _style_css(st: TextStyle) -> str:
    return (
        f"font-family:'{html.escape(st.font_family)}', Arial, sans-serif;"
        f"font-size:{st.font_size}pt;"
        f"font-weight:{'700' if st.bold else '400'};"
        f"font-style:{'italic' if st.italic else 'normal'};"
        f"text-decoration:{'underline' if st.underline else 'none'};"
        f"color:{html.escape(st.color or '#111111')};"
        f"text-align:{st.align};"
    )


def _render_block_html(b: DocumentBlock) -> str:
    if b.type in ("paragraph", "heading"):
        ti = getattr(b, "first_line_indent_pt", 0.0) or 0.0
        ti_css = f"text-indent:{ti}pt;" if ti > 0 and b.style.align in ("left", "justify") else ""
        if b.runs and len(b.runs) > 1:
            inner = " ".join(
                f"<span style=\"{_style_css(r.style)}\">{html.escape(r.text)}</span>"
                for r in b.runs
            )
            return (
                f"<p style=\"margin:{b.space_before_pt}pt 0 {b.space_after_pt}pt {b.indent_left_pt}pt;"
                f"{ti_css}line-height:{b.line_spacing};text-align:{b.style.align};\">{inner}</p>"
            )
        return (
            f"<p style=\"margin:{b.space_before_pt}pt 0 {b.space_after_pt}pt {b.indent_left_pt}pt;"
            f"{ti_css}line-height:{b.line_spacing};{_style_css(b.style)}\">{html.escape(b.text)}</p>"
        )

    if b.type == "divider":
        return (
            f"<hr style=\"border:none;border-bottom:{b.line_thickness_pt}pt solid {html.escape(b.line_color)};margin:4pt 0;\"/>"
        )

    if b.type == "image_region" and b.image_base64:
        pct = min(45, max(12, int(b.width_ratio * 100)))
        return (
            f"<div style=\"text-align:{b.style.align};margin:6pt 0;\">"
            f"<img src=\"{b.image_base64}\" style=\"max-width:{pct}%;height:auto;\" alt=\"Visual\" />"
            f"</div>"
        )

    if b.type == "columns":
        ratios = b.col_widths_ratio if len(b.col_widths_ratio) == len(b.columns) else [1.0 / max(1, len(b.columns))] * len(b.columns)
        tot = sum(ratios) or 1.0
        tds = []
        for idx, col_items in enumerate(b.columns):
            w_pct = round((ratios[idx] / tot) * 100, 1)
            inner = "".join(_render_block_html(item) for item in col_items)
            tds.append(f"<td style=\"width:{w_pct}%;vertical-align:top;padding:2pt 4pt;border:none;\">{inner}</td>")
        return f"<table style=\"width:100%;border-collapse:collapse;margin:4pt 0;\"><tr>{''.join(tds)}</tr></table>"

    if b.type == "table" and b.table:
        t = b.table
        cell_map: dict[tuple[int, int], TableCellModel] = {(c.row, c.col): c for c in t.cells}
        covered: set[tuple[int, int]] = set()
        for c in t.cells:
            for rr in range(c.row, c.row + max(1, c.rowspan)):
                for cc in range(c.col, c.col + max(1, c.colspan)):
                    if rr != c.row or cc != c.col:
                        covered.add((rr, cc))

        tot_r = sum(t.col_widths_ratio) or 1.0
        colgroup = "".join(
            f"<col style=\"width:{round(((t.col_widths_ratio[i] if i < len(t.col_widths_ratio) else 1.0/t.cols)/tot_r)*100, 2)}%;\"/>"
            for i in range(t.cols)
        )
        rows_html = []
        for r in range(t.rows):
            rh = t.row_heights_pt[r] if r < len(t.row_heights_pt) else 20.0
            cells_html = []
            for c_idx in range(t.cols):
                if (r, c_idx) in covered:
                    continue
                cm = cell_map.get((r, c_idx))
                if not cm:
                    continue
                bdr = (
                    f"border:0.75pt solid {html.escape(t.border_color)};"
                    if t.border_style == "all"
                    else (
                        f"border-top:0.75pt solid {html.escape(t.border_color)};border-bottom:0.75pt solid {html.escape(t.border_color)};border-left:none;border-right:none;"
                        if t.border_style == "horizontal"
                        else "border:none;"
                    )
                )
                bg = f"background-color:{html.escape(cm.bg_color)};" if cm.bg_color else ""
                txt_html = "<br/>".join(html.escape(line) for line in cm.text.split("\n"))
                cells_html.append(
                    f"<td rowspan=\"{cm.rowspan}\" colspan=\"{cm.colspan}\" "
                    f"style=\"{bdr}{bg}padding:4pt 6pt;vertical-align:{cm.valign};{_style_css(cm.style)}\">{txt_html}</td>"
                )
            rows_html.append(f"<tr style=\"min-height:{rh}pt;\">{''.join(cells_html)}</tr>")
        return (
            f"<table style=\"width:100%;border-collapse:collapse;table-layout:fixed;margin:{b.space_before_pt}pt 0 {b.space_after_pt}pt 0;\">"
            f"<colgroup>{colgroup}</colgroup><tbody>{''.join(rows_html)}</tbody></table>"
        )

    return ""


def generate_clone_html(layout: DocumentLayout) -> bytes:
    p = layout.page
    body = "\n".join(_render_block_html(b) for b in layout.blocks)
    doc_html = f"""<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8" />
<title>{html.escape(layout.filename)}</title>
<style>
  @page {{ size: A4 {p.orientation}; margin: {p.margin_top_pt}pt {p.margin_right_pt}pt {p.margin_bottom_pt}pt {p.margin_left_pt}pt; }}
  body {{ margin: 0; padding: 24px; background: #ECEAE3; font-family: 'Times New Roman', serif; }}
  .a4-page {{
    width: {p.width_pt}pt;
    min-height: {p.height_pt}pt;
    margin: 0 auto;
    background: #FFFFFF;
    padding: {p.margin_top_pt}pt {p.margin_right_pt}pt {p.margin_bottom_pt}pt {p.margin_left_pt}pt;
    box-sizing: border-box;
    box-shadow: 0 8px 28px rgba(0,0,0,0.12);
  }}
  @media print {{
    body {{ background: #FFFFFF; padding: 0; }}
    .a4-page {{ box-shadow: none; margin: 0; width: 100%; }}
  }}
</style>
</head>
<body>
  <div class="a4-page">
    {body}
  </div>
</body>
</html>
"""
    return doc_html.encode("utf-8")
