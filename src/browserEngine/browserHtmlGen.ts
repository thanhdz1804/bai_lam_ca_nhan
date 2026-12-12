import type { DocumentBlock, DocumentLayout, TableCellModel, TextStyle } from "../types/document";

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function styleCss(st: TextStyle): string {
  return (
    `font-family:'${esc(st.font_family)}',Arial,sans-serif;` +
    `font-size:${st.font_size}pt;` +
    `font-weight:${st.bold ? 700 : 400};` +
    `font-style:${st.italic ? "italic" : "normal"};` +
    `text-decoration:${st.underline ? "underline" : "none"};` +
    `color:${esc(st.color || "#111111")};` +
    `text-align:${st.align};`
  );
}

function renderBlock(b: DocumentBlock): string {
  if (b.type === "paragraph" || b.type === "heading") {
    const ti = b.first_line_indent_pt || 0;
    const tiCss = ti > 0 && (b.style.align === "left" || b.style.align === "justify") ? `text-indent:${ti}pt;` : "";
    if (b.runs && b.runs.length > 1) {
      const inner = b.runs.map((r) => `<span style="${styleCss(r.style)}">${esc(r.text)}</span>`).join(" ");
      return `<p style="margin:${b.space_before_pt}pt 0 ${b.space_after_pt}pt ${b.indent_left_pt}pt;${tiCss}line-height:${b.line_spacing};text-align:${b.style.align};">${inner}</p>`;
    }
    return `<p style="margin:${b.space_before_pt}pt 0 ${b.space_after_pt}pt ${b.indent_left_pt}pt;${tiCss}line-height:${b.line_spacing};${styleCss(b.style)}">${esc(b.text)}</p>`;
  }
  if (b.type === "divider") {
    return `<hr style="border:none;border-bottom:${b.line_thickness_pt}pt solid ${esc(b.line_color)};margin:4pt 0;"/>`;
  }
  if (b.type === "image_region" && b.image_base64) {
    const pct = Math.min(45, Math.max(12, Math.round(b.width_ratio * 100)));
    return `<div style="text-align:${b.style.align};margin:6pt 0;"><img src="${b.image_base64}" style="max-width:${pct}%;height:auto;" alt="Visual"/></div>`;
  }
  if (b.type === "columns") {
    const ratios =
      b.col_widths_ratio.length === b.columns.length
        ? b.col_widths_ratio
        : b.columns.map(() => 1 / Math.max(1, b.columns.length));
    const tot = ratios.reduce((a, c) => a + c, 0) || 1;
    const tds = b.columns
      .map((col, idx) => {
        const wPct = ((ratios[idx] / tot) * 100).toFixed(1);
        return `<td style="width:${wPct}%;vertical-align:top;padding:2pt 4pt;border:none;">${col.map(renderBlock).join("")}</td>`;
      })
      .join("");
    return `<table style="width:100%;border-collapse:collapse;margin:4pt 0;"><tr>${tds}</tr></table>`;
  }
  if (b.type === "table" && b.table) {
    const t = b.table;
    const cellMap = new Map<string, TableCellModel>();
    const covered = new Set<string>();
    t.cells.forEach((c) => {
      cellMap.set(`${c.row}:${c.col}`, c);
      for (let rr = c.row; rr < c.row + (c.rowspan || 1); rr++) {
        for (let cc = c.col; cc < c.col + (c.colspan || 1); cc++) {
          if (rr !== c.row || cc !== c.col) covered.add(`${rr}:${cc}`);
        }
      }
    });
    const totR = t.col_widths_ratio.reduce((a, c) => a + c, 0) || 1;
    const colgroup = Array.from({ length: t.cols }, (_, i) => {
      const pct = (((t.col_widths_ratio[i] ?? 1 / t.cols) / totR) * 100).toFixed(2);
      return `<col style="width:${pct}%;"/>`;
    }).join("");
    const rows = Array.from({ length: t.rows }, (_, r) => {
      const rh = t.row_heights_pt[r] || 20;
      const tds = Array.from({ length: t.cols }, (__, c) => {
        if (covered.has(`${r}:${c}`)) return "";
        const cm = cellMap.get(`${r}:${c}`);
        if (!cm) return "";
        const bdr =
          t.border_style === "all"
            ? `border:0.75pt solid ${esc(t.border_color)};`
            : t.border_style === "horizontal"
            ? `border-top:0.75pt solid ${esc(t.border_color)};border-bottom:0.75pt solid ${esc(t.border_color)};border-left:none;border-right:none;`
            : "border:none;";
        const bg = cm.bg_color ? `background-color:${esc(cm.bg_color)};` : "";
        const txt = cm.text.split("\n").map(esc).join("<br/>");
        return `<td rowspan="${cm.rowspan}" colspan="${cm.colspan}" style="${bdr}${bg}padding:4pt 6pt;vertical-align:${cm.valign};${styleCss(cm.style)}">${txt}</td>`;
      }).join("");
      return `<tr style="min-height:${rh}pt;">${tds}</tr>`;
    }).join("");
    return `<table style="width:100%;border-collapse:collapse;table-layout:fixed;margin:${b.space_before_pt}pt 0 ${b.space_after_pt}pt 0;"><colgroup>${colgroup}</colgroup><tbody>${rows}</tbody></table>`;
  }
  return "";
}

export function generateCloneHtmlInBrowser(layout: DocumentLayout): Uint8Array {
  const p = layout.page;
  const htmlStr = `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8"/>
<title>${esc(layout.filename)}</title>
<style>
  @page { size: A4 ${p.orientation}; margin: ${p.margin_top_pt}pt ${p.margin_right_pt}pt ${p.margin_bottom_pt}pt ${p.margin_left_pt}pt; }
  body { margin: 0; padding: 24px; background: #ECEAE3; font-family: 'Times New Roman', serif; }
  .a4-page { width: ${p.width_pt}pt; min-height: ${p.height_pt}pt; margin: 0 auto; background: #FFFFFF; padding: ${p.margin_top_pt}pt ${p.margin_right_pt}pt ${p.margin_bottom_pt}pt ${p.margin_left_pt}pt; box-sizing: border-box; box-shadow: 0 8px 28px rgba(0,0,0,0.12); }
  @media print { body { background: #FFFFFF; padding: 0; } .a4-page { box-shadow: none; margin: 0; width: 100%; } }
</style>
</head>
<body><div class="a4-page">${layout.blocks.map(renderBlock).join("\n")}</div></body>
</html>`;
  return new TextEncoder().encode(htmlStr);
}
