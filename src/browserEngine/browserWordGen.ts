import {
  AlignmentType,
  BorderStyle,
  Document,
  ImageRun,
  Packer,
  PageOrientation,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableLayoutType,
  TableRow,
  TextRun as DocxTextRun,
  UnderlineType,
  VerticalAlign,
  WidthType,
} from "docx";
import type { DocumentBlock, DocumentLayout, TextStyle } from "../types/document";

function mapAlign(align: string) {
  switch (align) {
    case "center":
      return AlignmentType.CENTER;
    case "right":
      return AlignmentType.RIGHT;
    case "justify":
      return AlignmentType.JUSTIFIED;
    default:
      return AlignmentType.LEFT;
  }
}

function cleanHex(c?: string | null, fallback = "111111"): string {
  const s = (c || fallback).replace("#", "").toUpperCase();
  return s.length === 6 ? s : fallback;
}

function makeDocxRun(text: string, st: TextStyle): DocxTextRun {
  return new DocxTextRun({
    text,
    font: st.font_family || "Times New Roman",
    size: Math.round((st.font_size || 11) * 2), // half-points
    bold: st.bold,
    italics: st.italic,
    underline: st.underline ? { type: UnderlineType.SINGLE } : undefined,
    color: cleanHex(st.color, "111111"),
  });
}

function ptToTwips(pt: number): number {
  return Math.max(0, Math.round(pt * 20));
}

function ptToEmu(pt: number): number {
  return Math.round(pt * 12700);
}

function base64ToUint8(dataUrl: string): Uint8Array {
  const b64 = dataUrl.includes(",") ? dataUrl.split(",")[1] : dataUrl;
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return arr;
}

export async function generateCloneDocxInBrowser(
  layout: DocumentLayout,
  includeVisualRegions = true
): Promise<Uint8Array> {
  const isLandscape = layout.page.orientation === "landscape";
  const contentWidthPt = Math.max(
    200,
    layout.page.width_pt - layout.page.margin_left_pt - layout.page.margin_right_pt
  );

  const children: (Paragraph | Table)[] = [];

  for (const blk of layout.blocks) {
    if (blk.type === "paragraph" || blk.type === "heading") {
      const runs =
        blk.runs && blk.runs.length > 1
          ? blk.runs.map((r, idx) => makeDocxRun(idx === 0 ? r.text : ` ${r.text}`, r.style))
          : [makeDocxRun(blk.text, blk.style)];

      const hasLeftInd = blk.indent_left_pt > 0 && (blk.style.align === "left" || blk.style.align === "justify");
      const hasFirstInd = (blk.first_line_indent_pt || 0) > 0 && (blk.style.align === "left" || blk.style.align === "justify");
      const indentObj =
        hasLeftInd || hasFirstInd
          ? {
              ...(hasLeftInd ? { left: ptToTwips(blk.indent_left_pt) } : {}),
              ...(hasFirstInd ? { firstLine: ptToTwips(blk.first_line_indent_pt || 0) } : {}),
            }
          : undefined;

      children.push(
        new Paragraph({
          alignment: mapAlign(blk.style.align),
          spacing: {
            before: ptToTwips(blk.space_before_pt),
            after: ptToTwips(blk.space_after_pt),
            line: Math.round((blk.line_spacing || 1.15) * 240),
          },
          indent: indentObj,
          children: runs,
        })
      );
    } else if (blk.type === "divider") {
      children.push(
        new Paragraph({
          spacing: { before: 40, after: 80 },
          border: {
            bottom: {
              style: BorderStyle.SINGLE,
              size: Math.max(4, Math.round(blk.line_thickness_pt * 8)),
              color: cleanHex(blk.line_color, "222222"),
            },
          },
          children: [],
        })
      );
    } else if (blk.type === "image_region" && includeVisualRegions && blk.image_base64) {
      const bytes = base64ToUint8(blk.image_base64);
      const targetW = Math.max(40, Math.min(contentWidthPt * 0.45, contentWidthPt * (blk.width_ratio || 0.22)));
      children.push(
        new Paragraph({
          alignment: mapAlign(blk.style.align),
          children: [
            new ImageRun({
              type: "png",
              data: bytes,
              transformation: { width: Math.round(targetW * 1.333), height: Math.round(targetW * 1.333) },
            }),
          ],
        })
      );
    } else if (blk.type === "columns" && blk.columns.length > 0) {
      const ratios = blk.col_widths_ratio.length === blk.columns.length ? blk.col_widths_ratio : blk.columns.map(() => 1 / blk.columns.length);
      const totR = ratios.reduce((a, b) => a + b, 0) || 1;
      const noBorder = { style: BorderStyle.NONE, size: 0, color: "FFFFFF" };

      const cells = blk.columns.map((colItems, cIdx) => {
        const colW = ptToTwips(contentWidthPt * (ratios[cIdx] / totR));
        const paras = colItems.map((cb: DocumentBlock) => {
          const runs =
            cb.runs && cb.runs.length > 1
              ? cb.runs.map((r, idx) => makeDocxRun(idx === 0 ? r.text : ` ${r.text}`, r.style))
              : [makeDocxRun(cb.text, cb.style)];
          return new Paragraph({
            alignment: mapAlign(cb.style.align),
            spacing: { before: 0, after: 40 },
            children: runs,
          });
        });
        return new TableCell({
          width: { size: colW, type: WidthType.DXA },
          borders: { top: noBorder, bottom: noBorder, left: noBorder, right: noBorder },
          children: paras.length > 0 ? paras : [new Paragraph("")],
        });
      });

      children.push(
        new Table({
          width: { size: ptToTwips(contentWidthPt), type: WidthType.DXA },
          layout: TableLayoutType.FIXED,
          rows: [new TableRow({ children: cells })],
        })
      );
    } else if (blk.type === "table" && blk.table) {
      const tbl = blk.table;
      const totR = tbl.col_widths_ratio.reduce((a, b) => a + b, 0) || 1;
      const colTwips = Array.from({ length: tbl.cols }, (_, c) =>
        ptToTwips(contentWidthPt * ((tbl.col_widths_ratio[c] ?? 1 / tbl.cols) / totR))
      );

      const cellMap = new Map<string, (typeof tbl.cells)[number]>();
      const covered = new Set<string>();
      for (const cm of tbl.cells) {
        cellMap.set(`${cm.row}:${cm.col}`, cm);
        for (let rr = cm.row; rr < cm.row + (cm.rowspan || 1); rr++) {
          for (let cc = cm.col; cc < cm.col + (cm.colspan || 1); cc++) {
            if (rr !== cm.row || cc !== cm.col) covered.add(`${rr}:${cc}`);
          }
        }
      }

      const bCol = cleanHex(tbl.border_color, "334155");
      const bSingle = { style: BorderStyle.SINGLE, size: 6, color: bCol };
      const bNone = { style: BorderStyle.NONE, size: 0, color: "FFFFFF" };

      const tableRows: TableRow[] = [];
      for (let r = 0; r < tbl.rows; r++) {
        const rowCells: TableCell[] = [];
        for (let c = 0; c < tbl.cols; c++) {
          if (covered.has(`${r}:${c}`)) continue;
          const cm = cellMap.get(`${r}:${c}`);
          const cs = cm?.colspan || 1;
          const rs = cm?.rowspan || 1;
          let widthSum = 0;
          for (let cc = c; cc < Math.min(tbl.cols, c + cs); cc++) widthSum += colTwips[cc];

          const cellStyle: TextStyle = cm?.style || {
            font_family: "Times New Roman",
            font_size: 11,
            bold: false,
            italic: false,
            underline: false,
            color: "#111111",
            align: "left",
          };
          const lines = (cm?.text || "").split("\n");
          const cellParas = lines.map(
            (ln) =>
              new Paragraph({
                alignment: mapAlign(cellStyle.align),
                spacing: { before: 0, after: 30 },
                children: [makeDocxRun(ln, cellStyle)],
              })
          );

          rowCells.push(
            new TableCell({
              columnSpan: cs > 1 ? cs : undefined,
              rowSpan: rs > 1 ? rs : undefined,
              width: { size: widthSum, type: WidthType.DXA },
              verticalAlign:
                cm?.valign === "top"
                  ? VerticalAlign.TOP
                  : cm?.valign === "bottom"
                  ? VerticalAlign.BOTTOM
                  : VerticalAlign.CENTER,
              shading: cm?.bg_color
                ? { type: ShadingType.CLEAR, color: "auto", fill: cleanHex(cm.bg_color) }
                : undefined,
              margins: { top: 55, bottom: 55, left: 85, right: 85 },
              borders:
                !tbl.has_borders || tbl.border_style === "none"
                  ? { top: bNone, bottom: bNone, left: bNone, right: bNone }
                  : tbl.border_style === "horizontal"
                  ? { top: bSingle, bottom: bSingle, left: bNone, right: bNone }
                  : { top: bSingle, bottom: bSingle, left: bSingle, right: bSingle },
              children: cellParas,
            })
          );
        }
        tableRows.push(new TableRow({ children: rowCells }));
      }

      children.push(
        new Table({
          width: { size: ptToTwips(contentWidthPt), type: WidthType.DXA },
          layout: TableLayoutType.FIXED,
          rows: tableRows,
        })
      );
      children.push(new Paragraph({ spacing: { before: 0, after: 40 }, children: [] }));
    }
  }

  // Keep ptToEmu referenced cleanly if needed
  void ptToEmu;

  const doc = new Document({
    sections: [
      {
        properties: {
          page: {
            size: {
              width: ptToTwips(layout.page.width_pt),
              height: ptToTwips(layout.page.height_pt),
              orientation: isLandscape ? PageOrientation.LANDSCAPE : PageOrientation.PORTRAIT,
            },
            margin: {
              top: ptToTwips(layout.page.margin_top_pt),
              bottom: ptToTwips(layout.page.margin_bottom_pt),
              left: ptToTwips(layout.page.margin_left_pt),
              right: ptToTwips(layout.page.margin_right_pt),
            },
          },
        },
        children,
      },
    ],
  });

  const blob = await Packer.toBlob(doc);
  return new Uint8Array(await blob.arrayBuffer());
}
