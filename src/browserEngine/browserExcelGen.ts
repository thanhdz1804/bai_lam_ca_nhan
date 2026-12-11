import ExcelJS from "exceljs";
import type { DocumentLayout, TextStyle } from "../types/document";
import { normalizeVi } from "./viTextUtils";

function argb(hex?: string | null, fallback = "111111"): string {
  const c = (hex || fallback).replace("#", "").toUpperCase();
  return `FF${c.length === 6 ? c : fallback}`;
}

function toExcelFont(st: TextStyle): Partial<ExcelJS.Font> {
  return {
    name: st.font_family || "Times New Roman",
    size: Math.max(8, Math.min(36, st.font_size || 11)),
    bold: st.bold,
    italic: st.italic,
    underline: st.underline ? "single" : undefined,
    color: { argb: argb(st.color, "111111") },
  };
}

function toExcelAlign(st: TextStyle, valign: "top" | "middle" | "bottom" = "middle"): Partial<ExcelJS.Alignment> {
  return {
    horizontal: st.align === "justify" ? "justify" : st.align || "left",
    vertical: valign,
    wrapText: true,
  };
}

function parseExcelCellValue(text: string): { value: number | string; numFmt?: string } {
  const raw = text.trim();
  if (!raw || raw.includes("\n")) return { value: raw };
  if (/^\d+(?:[.,]\d+)?%$/.test(raw)) {
    return { value: Number(raw.slice(0, -1).replace(",", ".")) / 100, numFmt: "0.##%" };
  }
  if (/^[1-9]\d{0,2}(?:\.\d{3})+$/.test(raw)) {
    return { value: Number(raw.replace(/\./g, "")), numFmt: "#,##0" };
  }
  if (/^[1-9]\d{0,2}(?:,\d{3})+$/.test(raw)) {
    return { value: Number(raw.replace(/,/g, "")), numFmt: "#,##0" };
  }
  if (/^(?:0|[1-9]\d{0,7})$/.test(raw)) {
    return { value: Number(raw), numFmt: "#,##0" };
  }
  return { value: raw };
}

function colLetter(n: number): string {
  let s = "";
  let x = n;
  while (x > 0) {
    const r = (x - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    x = Math.floor((x - 1) / 26);
  }
  return s;
}

export async function generateCloneXlsxInBrowser(
  layout: DocumentLayout,
  detectFormulas = true
): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Tai_Tao_Tu_Anh");

  const tables = layout.blocks.filter((b) => b.type === "table" && b.table).map((b) => b.table!);
  let totalCols = 6;
  let ratios = Array(6).fill(1 / 6);
  if (tables.length > 0) {
    const primary = tables.reduce((a, b) => (b.cols > a.cols ? b : a), tables[0]);
    totalCols = Math.max(2, primary.cols);
    ratios =
      primary.col_widths_ratio.length === totalCols
        ? primary.col_widths_ratio
        : Array(totalCols).fill(1 / totalCols);
  }

  const totalCharWidth = layout.page.orientation === "landscape" ? 136 : 96;
  const ratioSum = ratios.reduce((a, b) => a + b, 0) || 1;
  for (let c = 1; c <= totalCols; c++) {
    ws.getColumn(c).width = Math.max(8, Math.round(totalCharWidth * (ratios[c - 1] / ratioSum) * 10) / 10);
  }

  let currRow = 1;

  for (const blk of layout.blocks) {
    if (blk.type === "paragraph" || blk.type === "heading") {
      if (totalCols > 1) ws.mergeCells(currRow, 1, currRow, totalCols);
      const cell = ws.getCell(currRow, 1);
      cell.value = blk.text;
      cell.font = toExcelFont(blk.style);
      cell.alignment = toExcelAlign(blk.style, "middle");
      const lines = Math.max(1, Math.floor(blk.text.length / 78) + 1);
      ws.getRow(currRow).height = Math.max(18, (blk.style.font_size || 11) * 1.55 * lines);
      currRow++;
    } else if (blk.type === "columns" && blk.columns.length >= 2) {
      const leftB = blk.columns[0];
      const rightB = blk.columns[1];
      const splitCol = Math.max(
        1,
        Math.min(totalCols - 1, Math.round(totalCols * (blk.col_widths_ratio[0] ?? 0.5)))
      );
      const maxLen = Math.max(leftB.length, rightB.length);
      for (let i = 0; i < maxLen; i++) {
        if (splitCol > 1) ws.mergeCells(currRow, 1, currRow, splitCol);
        if (splitCol + 1 < totalCols) ws.mergeCells(currRow, splitCol + 1, currRow, totalCols);
        let rowH = 19;
        if (i < leftB.length) {
          const lb = leftB[i];
          const cl = ws.getCell(currRow, 1);
          cl.value = lb.text;
          cl.font = toExcelFont(lb.style);
          cl.alignment = toExcelAlign(lb.style);
          rowH = Math.max(rowH, (lb.style.font_size || 11) * 1.55);
        }
        if (i < rightB.length) {
          const rb = rightB[i];
          const cr = ws.getCell(currRow, splitCol + 1);
          cr.value = rb.text;
          cr.font = toExcelFont(rb.style);
          cr.alignment = toExcelAlign(rb.style);
          rowH = Math.max(rowH, (rb.style.font_size || 11) * 1.55);
        }
        ws.getRow(currRow).height = rowH;
        currRow++;
      }
      currRow++;
    } else if (blk.type === "divider") {
      const side: ExcelJS.Border = { style: "medium", color: { argb: argb(blk.line_color, "222222") } };
      for (let c = 1; c <= totalCols; c++) {
        ws.getCell(currRow, c).border = { bottom: side };
      }
      ws.getRow(currRow).height = 6;
      currRow++;
    } else if (blk.type === "table" && blk.table) {
      const tbl = blk.table;
      const startRow = currRow;
      const bColor = argb(tbl.border_color, "333333");
      const thin: ExcelJS.Border = { style: "thin", color: { argb: bColor } };
      const borderObj: Partial<ExcelJS.Borders> =
        !tbl.has_borders || tbl.border_style === "none"
          ? {}
          : tbl.border_style === "horizontal"
          ? { top: thin, bottom: thin }
          : { left: thin, right: thin, top: thin, bottom: thin };

      for (let r = 0; r < tbl.rows; r++) {
        ws.getRow(startRow + r).height = Math.max(20, (tbl.row_heights_pt[r] || 22) * 1.15);
      }

      const rowLabels = new Map<number, string>();
      tbl.cells.forEach((cm) => {
        if (cm.col === 0) rowLabels.set(cm.row, normalizeVi(cm.text));
      });

      const colNumericRows = new Map<number, number[]>();
      const sortedCells = [...tbl.cells].sort((a, b) => a.row - b.row || a.col - b.col);

      for (const cm of sortedCells) {
        const r1 = startRow + cm.row;
        const c1 = cm.col + 1;
        const r2 = r1 + Math.max(1, cm.rowspan || 1) - 1;
        const c2 = c1 + Math.max(1, cm.colspan || 1) - 1;
        if (r2 > r1 || c2 > c1) ws.mergeCells(r1, c1, r2, c2);

        const parsed = parseExcelCellValue(cm.text);
        const rLbl = rowLabels.get(cm.row) || "";
        const isTotal = ["tong cong", "tong tien", "tong thanh toan", "cong tien"].some((k) =>
          rLbl.includes(k)
        );

        const cell = ws.getCell(r1, c1);
        const numRows = colNumericRows.get(c1);
        if (detectFormulas && isTotal && typeof parsed.value === "number" && numRows && numRows.length >= 2) {
          const cl = colLetter(c1);
          cell.value = { formula: `SUM(${cl}${numRows[0]}:${cl}${numRows[numRows.length - 1]})`, result: parsed.value };
          cell.numFmt = parsed.numFmt || "#,##0";
        } else {
          cell.value = parsed.value;
          if (parsed.numFmt) cell.numFmt = parsed.numFmt;
          if (cm.row > 0 && !isTotal && typeof parsed.value === "number" && (cm.colspan || 1) === 1) {
            if (!colNumericRows.has(c1)) colNumericRows.set(c1, []);
            colNumericRows.get(c1)!.push(r1);
          }
        }

        cell.font = toExcelFont(cm.style);
        cell.alignment = toExcelAlign(cm.style, cm.valign === "top" ? "top" : cm.valign === "bottom" ? "bottom" : "middle");

        for (let rr = r1; rr <= r2; rr++) {
          for (let cc = c1; cc <= c2; cc++) {
            const sub = ws.getCell(rr, cc);
            if (tbl.has_borders && tbl.border_style !== "none") sub.border = borderObj;
            if (cm.bg_color) {
              sub.fill = { type: "pattern", pattern: "solid", fgColor: { argb: argb(cm.bg_color) } };
            }
          }
        }
      }
      currRow = startRow + tbl.rows + 1;
    }
  }

  const buf = await wb.xlsx.writeBuffer();
  return new Uint8Array(buf);
}
