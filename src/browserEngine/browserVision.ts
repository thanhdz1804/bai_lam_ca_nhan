import { createWorker, OEM, PSM, type Worker } from "tesseract.js";
import type {
  AnalyzeOptions,
  BoundingBox,
  DocumentBlock,
  DocumentLayout,
  MathCheckItem,
  TableCellModel,
  TableModel,
  TextStyle,
} from "../types/document";
import {
  auditTableMath,
  extractStructuredFieldsFromLayout,
  extractStructuredTablesFromLayout,
  postprocessTableCell,
  postprocessVietnameseLine,
} from "./viTextUtils";

let workerPromise: Promise<Worker> | null = null;
let workerLang = "";

async function getTesseractWorker(lang: string): Promise<Worker> {
  const normLang = lang || "vie+eng";
  if (workerPromise && workerLang === normLang) {
    return workerPromise;
  }
  if (workerPromise) {
    try {
      const prev = await workerPromise;
      await prev.terminate();
    } catch {
      // ignore
    }
  }
  workerLang = normLang;
  const baseHref = typeof window !== "undefined" ? window.location.href : "http://localhost/";
  workerPromise = createWorker(normLang, OEM.LSTM_ONLY, {
    workerPath: new URL("tesseract/worker.min.js", baseHref).href,
    corePath: new URL("tesseract/core/tesseract-core-simd-lstm.wasm.js", baseHref).href,
    langPath: new URL("tesseract/lang", baseHref).href,
    gzip: true,
    workerBlobURL: false,
  });
  return workerPromise;
}

const STANDARD_FONT_SIZES = [8, 9, 10, 11, 12, 13, 14, 16, 18, 20, 22, 24, 28, 32, 36];

function quantizeFontSize(pt: number): number {
  const clamped = Math.max(8, Math.min(36, pt));
  return STANDARD_FONT_SIZES.reduce((best, s) =>
    Math.abs(s - clamped) < Math.abs(best - clamped) ? s : best
  );
}

function rgbToHex(r: number, g: number, b: number): string {
  const toH = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0").toUpperCase();
  return `#${toH(r)}${toH(g)}${toH(b)}`;
}

function medianNum(arr: number[]): number {
  if (arr.length === 0) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

async function fileToCanvas(file: File, rotateDeg = 0): Promise<HTMLCanvasElement> {
  const bitmap = await createImageBitmap(file);
  const rot = ((rotateDeg % 360) + 360) % 360;
  const swap = rot === 90 || rot === 270;
  const rawW = swap ? bitmap.height : bitmap.width;
  const rawH = swap ? bitmap.width : bitmap.height;

  // Normalize resolution for sharp OCR (~1600px min width)
  let scale = 1;
  if (rawW < 1500) scale = Math.min(2.2, 1600 / rawW);
  else if (rawW > 2400) scale = 2400 / rawW;

  const w = Math.round(rawW * scale);
  const h = Math.round(rawH * scale);

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, w, h);

  ctx.save();
  ctx.translate(w / 2, h / 2);
  ctx.rotate((rot * Math.PI) / 180);
  const drawW = bitmap.width * scale;
  const drawH = bitmap.height * scale;
  ctx.drawImage(bitmap, -drawW / 2, -drawH / 2, drawW, drawH);
  ctx.restore();
  bitmap.close();
  return canvas;
}

interface DetectedTableSpec {
  bbox: BoundingBox;
  xs: number[];
  ys: number[];
  borderColor: string;
}

function clusterCoords(coords: number[], tol: number): number[] {
  if (coords.length === 0) return [];
  const sorted = [...coords].sort((a, b) => a - b);
  const groups: number[][] = [[sorted[0]]];
  for (let i = 1; i < sorted.length; i++) {
    const last = groups[groups.length - 1];
    if (sorted[i] - last[last.length - 1] <= tol) last.push(sorted[i]);
    else groups.push([sorted[i]]);
  }
  return groups.map((g) => Math.round(g.reduce((a, b) => a + b, 0) / g.length));
}

function detectTablesInCanvas(
  data: Uint8ClampedArray,
  w: number,
  h: number
): { tables: DetectedTableSpec[]; dividers: { bbox: BoundingBox; color: string }[] } {
  // Compute grayscale luma & detect structural grid pixels (dark lines OR gray Excel gridlines)
  const isEdgeH = new Uint8Array(w * h);
  const isEdgeV = new Uint8Array(w * h);
  const luma = new Uint8Array(w * h);

  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    luma[p] = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
  }

  for (let y = 1; y < h - 1; y++) {
    const rowOff = y * w;
    for (let x = 1; x < w - 1; x++) {
      const idx = rowOff + x;
      const dy = Math.abs(luma[idx - w] - luma[idx + w]);
      const dx = Math.abs(luma[idx - 1] - luma[idx + 1]);
      if (dy > 24 || luma[idx] < 160) isEdgeH[idx] = 1;
      if (dx > 24 || luma[idx] < 160) isEdgeV[idx] = 1;
    }
  }

  // Find candidate long horizontal runs (spanning >= 22% of width)
  const minHRun = Math.max(80, Math.round(w * 0.22));
  const hSegs: { x1: number; x2: number; y: number }[] = [];
  for (let y = 2; y < h - 2; y += 1) {
    const off = y * w;
    let runStart = -1;
    let gap = 0;
    for (let x = 0; x < w; x++) {
      const hit = isEdgeH[off + x] === 1 && luma[off + x] < 218;
      if (hit) {
        if (runStart < 0) runStart = x;
        gap = 0;
      } else if (runStart >= 0) {
        gap++;
        if (gap > 4) {
          if (x - gap - runStart >= minHRun) {
            hSegs.push({ x1: runStart, x2: x - gap, y });
          }
          runStart = -1;
        }
      }
    }
    if (runStart >= 0 && w - runStart >= minHRun) {
      hSegs.push({ x1: runStart, x2: w - 1, y });
    }
  }

  // Group horizontal segments sharing similar X bounds and close Y gaps into candidate tables vs standalone dividers
  const used = new Set<number>();
  const tables: DetectedTableSpec[] = [];
  const dividers: { bbox: BoundingBox; color: string }[] = [];

  for (let i = 0; i < hSegs.length; i++) {
    if (used.has(i)) continue;
    const base = hSegs[i];
    const group = [base];
    used.add(i);
    for (let j = i + 1; j < hSegs.length; j++) {
      if (used.has(j)) continue;
      const cand = hSegs[j];
      if (
        Math.abs(cand.x1 - base.x1) <= w * 0.04 &&
        Math.abs(cand.x2 - base.x2) <= w * 0.04 &&
        cand.y - group[group.length - 1].y <= Math.max(200, h * 0.16)
      ) {
        group.push(cand);
        used.add(j);
      }
    }

    const ys = clusterCoords(
      group.map((g) => g.y),
      14
    ).filter((y, idx, arr) => idx === 0 || y - arr[idx - 1] >= 22);

    const tx = Math.round(medianNum(group.map((g) => g.x1)));
    const tx2 = Math.round(medianNum(group.map((g) => g.x2)));
    const tw = tx2 - tx;

    if (ys.length >= 3 && tw >= w * 0.25) {
      const ty = ys[0];
      const ty2 = ys[ys.length - 1];
      const th = ty2 - ty;
      // Detect vertical border columns inside [tx..tx2, ty..ty2]
      const rawXs: number[] = [tx, tx2];
      for (let x = tx + 16; x < tx2 - 16; x++) {
        let hits = 0;
        for (let y = ty + 3; y < ty2 - 3; y += 2) {
          if (isEdgeV[y * w + x] === 1 && luma[y * w + x] < 215) hits++;
        }
        if (hits / Math.max(1, (ty2 - ty) / 2) >= 0.45) rawXs.push(x);
      }
      const xs = clusterCoords(rawXs, 12).filter((x, idx, arr) => idx === 0 || x - arr[idx - 1] >= 20);
      if (xs.length >= 2 && th >= 42) {
        tables.push({
          bbox: { x: xs[0], y: ys[0], w: xs[xs.length - 1] - xs[0], h: ys[ys.length - 1] - ys[0] },
          xs,
          ys,
          borderColor: "#334155",
        });
      }
    } else if (ys.length === 1 && tw >= w * 0.15) {
      dividers.push({
        bbox: { x: tx, y: ys[0], w: tw, h: 3 },
        color: "#334155",
      });
    }
  }

  return { tables, dividers };
}

function hasVerticalBorderBetween(
  data: Uint8ClampedArray,
  w: number,
  vx: number,
  y1: number,
  y2: number
): boolean {
  let darkHits = 0;
  let total = 0;
  for (let y = y1 + 4; y < y2 - 4; y += 2) {
    total++;
    let minLuma = 255;
    for (let dx = -3; dx <= 3; dx++) {
      const x = Math.max(0, Math.min(w - 1, vx + dx));
      const idx = (y * w + x) * 4;
      const lum = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
      if (lum < minLuma) minLuma = lum;
    }
    if (minLuma < 175) darkHits++;
  }
  return total > 0 && darkHits / total >= 0.48;
}

function sampleCellBgHex(
  data: Uint8ClampedArray,
  imgW: number,
  bbox: BoundingBox
): string | null {
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  const x1 = bbox.x + 6;
  const x2 = bbox.x + bbox.w - 6;
  const yTop = Math.min(bbox.y + bbox.h - 2, bbox.y + 4);
  const yBot = Math.max(bbox.y + 2, bbox.y + bbox.h - 4);
  for (let x = x1; x < x2; x += 4) {
    for (const y of [yTop, yBot]) {
      const idx = (y * imgW + x) * 4;
      rs.push(data[idx]);
      gs.push(data[idx + 1]);
      bs.push(data[idx + 2]);
    }
  }
  if (rs.length === 0) return null;
  const mr = medianNum(rs);
  const mg = medianNum(gs);
  const mb = medianNum(bs);
  if (mr > 240 && mg > 240 && mb > 240) return null;
  return rgbToHex(mr, mg, mb);
}

function analyzeCropStyle(
  data: Uint8ClampedArray,
  imgW: number,
  imgH: number,
  bbox: BoundingBox,
  pageW: number,
  pageWPt: number,
  containerX: number,
  containerW: number,
  text: string
): TextStyle {
  const x1 = Math.max(0, bbox.x);
  const y1 = Math.max(0, bbox.y);
  const x2 = Math.min(imgW, bbox.x + bbox.w);
  const y2 = Math.min(imgH, bbox.y + bbox.h);

  const bgLumas: number[] = [];
  for (let x = x1; x < x2; x += 3) {
    for (const y of [y1, Math.max(y1, y2 - 1)]) {
      const idx = (y * imgW + x) * 4;
      bgLumas.push(0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2]);
    }
  }
  const isLightBg = medianNum(bgLumas) >= 128;

  const fgR: number[] = [];
  const fgG: number[] = [];
  const fgB: number[] = [];
  let fgPixels = 0;
  let totalPixels = 0;

  for (let y = y1; y < y2; y++) {
    for (let x = x1; x < x2; x++) {
      totalPixels++;
      const idx = (y * imgW + x) * 4;
      const lum = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
      const isInk = isLightBg ? lum < 155 : lum > 175;
      if (isInk) {
        fgPixels++;
        fgR.push(data[idx]);
        fgG.push(data[idx + 1]);
        fgB.push(data[idx + 2]);
      }
    }
  }

  let color = isLightBg ? "#111111" : "#FFFFFF";
  if (fgR.length > 0) {
    const r = medianNum(fgR);
    const g = medianNum(fgG);
    const b = medianNum(fgB);
    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
    if (isLightBg && r < 75 && g < 75 && b < 75 && chroma < 18) color = "#111111";
    else if (!isLightBg && r > 205 && g > 205 && b > 205) color = "#FFFFFF";
    else color = rgbToHex(r, g, b);
  }

  const pxPerPt = Math.max(0.5, pageW / pageWPt);
  const rawPt = (bbox.h / pxPerPt) / 0.92;
  const fontSize = quantizeFontSize(rawPt);
  const inkRatio = fgPixels / Math.max(1, totalPixels);
  const bold = inkRatio >= 0.28 || fontSize >= 15;

  const cw = containerW > 0 ? containerW : pageW;
  const leftGap = Math.max(0, bbox.x - containerX);
  const rightGap = Math.max(0, containerX + cw - (bbox.x + bbox.w));
  const lineCenter = bbox.x + bbox.w / 2 - containerX;

  let align: TextStyle["align"] = "left";
  if (bbox.w / cw >= 0.86 && leftGap < cw * 0.08 && rightGap < cw * 0.08 && text.length > 45) {
    align = "justify";
  } else if (Math.abs(lineCenter - cw / 2) <= cw * 0.06 && leftGap > cw * 0.08 && rightGap > cw * 0.08) {
    align = "center";
  } else if (rightGap < cw * 0.09 && leftGap > cw * 0.25) {
    align = "right";
  }

  return {
    font_family: fontSize >= 14 ? "Arial" : "Times New Roman",
    font_size: fontSize,
    bold,
    italic: false,
    underline: false,
    color,
    align,
  };
}

export async function analyzeImageInBrowser(
  file: File,
  options: AnalyzeOptions = {}
): Promise<DocumentLayout> {
  const canvas = await fileToCanvas(file, options.rotateDeg ?? 0);
  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  const imgData = ctx.getImageData(0, 0, w, h);
  const data = imgData.data;

  const isLandscape = w > h * 1.15;
  const pageWPt = isLandscape ? 841.89 : 595.28;
  const pageHPt = isLandscape ? 595.28 : 841.89;
  const pxPerPt = w / pageWPt;

  // 1. Detect table grids & dividers
  const { tables: detTables, dividers } = detectTablesInCanvas(data, w, h);

  // 2. Mask out table areas on a temporary OCR canvas for clean non-table full-page recognition
  const pageCanvas = document.createElement("canvas");
  pageCanvas.width = w;
  pageCanvas.height = h;
  const pCtx = pageCanvas.getContext("2d")!;
  pCtx.drawImage(canvas, 0, 0);
  pCtx.fillStyle = "#FFFFFF";
  for (const t of detTables) {
    pCtx.fillRect(t.bbox.x - 2, t.bbox.y - 2, t.bbox.w + 4, t.bbox.h + 4);
  }

  const worker = await getTesseractWorker(options.lang || "vie+eng");
  await worker.setParameters({ tessedit_pageseg_mode: PSM.AUTO });
  const pageRes = await worker.recognize(pageCanvas, {}, { blocks: true });

  // Collect words outside tables and group into visual line segments (separating 2-col headers)
  interface RawWord {
    text: string;
    bbox: BoundingBox;
    conf: number;
  }
  const words: RawWord[] = [];
  for (const blk of pageRes.data.blocks || []) {
    for (const para of blk.paragraphs || []) {
      for (const ln of para.lines || []) {
        for (const wd of ln.words || []) {
          const txt = (wd.text || "").trim();
          if (!txt) continue;
          const bb: BoundingBox = {
            x: Math.round(wd.bbox.x0),
            y: Math.round(wd.bbox.y0),
            w: Math.max(2, Math.round(wd.bbox.x1 - wd.bbox.x0)),
            h: Math.max(2, Math.round(wd.bbox.y1 - wd.bbox.y0)),
          };
          const cx = bb.x + bb.w / 2;
          const cy = bb.y + bb.h / 2;
          const inTable = detTables.some(
            (tb) => cx >= tb.bbox.x - 4 && cx <= tb.bbox.x + tb.bbox.w + 4 && cy >= tb.bbox.y - 4 && cy <= tb.bbox.y + tb.bbox.h + 4
          );
          if (!inTable) words.push({ text: txt, bbox: bb, conf: wd.confidence ?? 90 });
        }
      }
    }
  }

  // Group into rows and split wide horizontal column gaps
  words.sort((a, b) => a.bbox.y + a.bbox.h / 2 - (b.bbox.y + b.bbox.h / 2) || a.bbox.x - b.bbox.x);
  const rowBuckets: RawWord[][] = [];
  for (const wd of words) {
    const midY = wd.bbox.y + wd.bbox.h / 2;
    let placed = false;
    for (let i = rowBuckets.length - 1; i >= Math.max(0, rowBuckets.length - 4); i--) {
      const b = rowBuckets[i];
      const bMid = b.reduce((s, x) => s + x.bbox.y + x.bbox.h / 2, 0) / b.length;
      const bH = b.reduce((s, x) => s + x.bbox.h, 0) / b.length;
      if (Math.abs(midY - bMid) <= Math.max(bH, wd.bbox.h) * 0.55) {
        b.push(wd);
        placed = true;
        break;
      }
    }
    if (!placed) rowBuckets.push([wd]);
  }

  interface LineSeg {
    text: string;
    bbox: BoundingBox;
    conf: number;
  }
  const lineSegs: LineSeg[] = [];
  for (const bucket of rowBuckets) {
    bucket.sort((a, b) => a.bbox.x - b.bbox.x);
    const segs: RawWord[][] = [[bucket[0]]];
    for (let i = 1; i < bucket.length; i++) {
      const prev = segs[segs.length - 1][segs[segs.length - 1].length - 1];
      const gap = bucket[i].bbox.x - (prev.bbox.x + prev.bbox.w);
      if (gap > Math.max(prev.bbox.h, bucket[i].bbox.h, 14) * 2.5) segs.push([bucket[i]]);
      else segs[segs.length - 1].push(bucket[i]);
    }
    for (const seg of segs) {
      const x1 = Math.min(...seg.map((s) => s.bbox.x));
      const y1 = Math.min(...seg.map((s) => s.bbox.y));
      const x2 = Math.max(...seg.map((s) => s.bbox.x + s.bbox.w));
      const y2 = Math.max(...seg.map((s) => s.bbox.y + s.bbox.h));
      const txt = postprocessVietnameseLine(seg.map((s) => s.text).join(" "));
      const conf = seg.reduce((s, x) => s + x.conf, 0) / seg.length;
      lineSegs.push({ text: txt, bbox: { x: x1, y: y1, w: x2 - x1, h: y2 - y1 }, conf });
    }
  }

  const allBoxes = [...lineSegs.map((l) => l.bbox), ...detTables.map((t) => t.bbox)];
  const contentX1 = allBoxes.length ? Math.min(...allBoxes.map((b) => b.x)) : Math.round(w * 0.07);
  const contentY1 = allBoxes.length ? Math.min(...allBoxes.map((b) => b.y)) : Math.round(h * 0.06);
  const contentX2 = allBoxes.length ? Math.max(...allBoxes.map((b) => b.x + b.w)) : Math.round(w * 0.93);
  const contentY2 = allBoxes.length ? Math.max(...allBoxes.map((b) => b.y + b.h)) : Math.round(h * 0.94);
  const contentW = Math.max(100, contentX2 - contentX1);

  const blocks: DocumentBlock[] = [];
  const allConfs: number[] = lineSegs.map((l) => l.conf);

  // Pair 2-column horizontal rows (header/signatures) vs paragraphs
  const visualRows: LineSeg[][] = [];
  for (const ls of lineSegs) {
    const last = visualRows[visualRows.length - 1];
    if (last) {
      const yMin = Math.min(...last.map((x) => x.bbox.y));
      const yMax = Math.max(...last.map((x) => x.bbox.y + x.bbox.h));
      const overlap = Math.min(yMax, ls.bbox.y + ls.bbox.h) - Math.max(yMin, ls.bbox.y);
      if (overlap > Math.min(ls.bbox.h, yMax - yMin) * 0.35) {
        last.push(ls);
        continue;
      }
    }
    visualRows.push([ls]);
  }

  let ri = 0;
  while (ri < visualRows.length) {
    const row = [...visualRows[ri]].sort((a, b) => a.bbox.x - b.bbox.x);
    if (row.length === 2) {
      const leftItems = [row[0]];
      const rightItems = [row[1]];
      const splitX = (row[0].bbox.x + row[0].bbox.w + row[1].bbox.x) / 2;
      let rj = ri + 1;
      while (rj < visualRows.length) {
        const nxt = [...visualRows[rj]].sort((a, b) => a.bbox.x - b.bbox.x);
        const prevBot = Math.max(
          ...leftItems.map((x) => x.bbox.y + x.bbox.h),
          ...rightItems.map((x) => x.bbox.y + x.bbox.h)
        );
        const nxtTop = Math.min(...nxt.map((x) => x.bbox.y));
        if (nxtTop - prevBot > 48) break;
        if (nxt.length === 2 && nxt[0].bbox.x + nxt[0].bbox.w < splitX + 40 && nxt[1].bbox.x > splitX - 40) {
          leftItems.push(nxt[0]);
          rightItems.push(nxt[1]);
          rj++;
        } else if (nxt.length === 1 && nxt[0].bbox.x + nxt[0].bbox.w <= splitX + 20) {
          leftItems.push(nxt[0]);
          rj++;
        } else if (nxt.length === 1 && nxt[0].bbox.x >= splitX - 20) {
          rightItems.push(nxt[0]);
          rj++;
        } else {
          break;
        }
      }
      const leftRatio = Math.max(0.28, Math.min(0.72, (splitX - contentX1) / contentW));
      const colWL = Math.round(contentW * leftRatio);
      const makeColBlocks = (items: LineSeg[], cx: number, cw: number): DocumentBlock[] =>
        items.map((it) => {
          const st = analyzeCropStyle(data, w, h, it.bbox, w, pageWPt, cx, cw, it.text);
          return {
            id: `blk_${Math.random().toString(36).slice(2, 10)}`,
            type: "paragraph",
            bbox: it.bbox,
            text: it.text,
            runs: [{ text: it.text, style: st, bbox: it.bbox, confidence: it.conf }],
            style: st,
            space_before_pt: 0,
            space_after_pt: 2,
            line_spacing: 1.15,
            indent_left_pt: 0,
            line_color: "#222222",
            line_thickness_pt: 1,
            width_ratio: 0.2,
            columns: [],
            col_widths_ratio: [],
          };
        });

      const allL = [...leftItems, ...rightItems];
      const bx1 = Math.min(...allL.map((x) => x.bbox.x));
      const by1 = Math.min(...allL.map((x) => x.bbox.y));
      const bx2 = Math.max(...allL.map((x) => x.bbox.x + x.bbox.w));
      const by2 = Math.max(...allL.map((x) => x.bbox.y + x.bbox.h));

      blocks.push({
        id: `col_${Math.random().toString(36).slice(2, 10)}`,
        type: "columns",
        bbox: { x: bx1, y: by1, w: bx2 - bx1, h: by2 - by1 },
        text: "",
        runs: [],
        style: { font_family: "Times New Roman", font_size: 11, bold: false, italic: false, underline: false, color: "#111111", align: "left" },
        space_before_pt: 2,
        space_after_pt: 4,
        line_spacing: 1.15,
        indent_left_pt: 0,
        line_color: "#222222",
        line_thickness_pt: 1,
        width_ratio: 1,
        columns: [makeColBlocks(leftItems, contentX1, colWL), makeColBlocks(rightItems, contentX1 + colWL, contentW - colWL)],
        col_widths_ratio: [Number(leftRatio.toFixed(3)), Number((1 - leftRatio).toFixed(3))],
      });
      ri = rj;
      continue;
    }

    const combined = row.length === 1 ? row[0] : {
      text: row.map((x) => x.text).join("    "),
      bbox: {
        x: Math.min(...row.map((x) => x.bbox.x)),
        y: Math.min(...row.map((x) => x.bbox.y)),
        w: Math.max(...row.map((x) => x.bbox.x + x.bbox.w)) - Math.min(...row.map((x) => x.bbox.x)),
        h: Math.max(...row.map((x) => x.bbox.y + x.bbox.h)) - Math.min(...row.map((x) => x.bbox.y)),
      },
      conf: row.reduce((s, x) => s + x.conf, 0) / row.length,
    };

    const st = analyzeCropStyle(data, w, h, combined.bbox, w, pageWPt, contentX1, contentW, combined.text);
    const isHeading = (st.font_size >= 14 && st.bold) || st.font_size >= 16;
    blocks.push({
      id: `blk_${Math.random().toString(36).slice(2, 10)}`,
      type: isHeading ? "heading" : "paragraph",
      bbox: combined.bbox,
      text: combined.text,
      runs: [{ text: combined.text, style: st, bbox: combined.bbox, confidence: combined.conf }],
      style: st,
      space_before_pt: 0,
      space_after_pt: isHeading ? 5 : 3.5,
      line_spacing: 1.15,
      indent_left_pt: 0,
      line_color: "#222222",
      line_thickness_pt: 1,
      width_ratio: 1,
      columns: [],
      col_widths_ratio: [],
    });
    ri++;
  }

  // 3. OCR every detected table cell (inverting dark-header fills for crisp recognition)
  const mathChecks: MathCheckItem[] = [];
  const cellCanvas = document.createElement("canvas");
  const cCtx = cellCanvas.getContext("2d", { willReadFrequently: true })!;

  for (const dt of detTables) {
    const nRows = dt.ys.length - 1;
    const nCols = dt.xs.length - 1;
    const colW = Array.from({ length: nCols }, (_, i) => dt.xs[i + 1] - dt.xs[i]);
    const totW = Math.max(1, colW.reduce((a, b) => a + b, 0));
    const colRatios = colW.map((cw) => Number((cw / totW).toFixed(4)));
    const rowHeightsPt = Array.from({ length: nRows }, (_, i) =>
      Math.max(16, Math.round(((dt.ys[i + 1] - dt.ys[i]) / pxPerPt) * 10) / 10)
    );

    const visited: boolean[][] = Array.from({ length: nRows }, () => Array(nCols).fill(false));
    const cells: TableCellModel[] = [];

    for (let r = 0; r < nRows; r++) {
      for (let c = 0; c < nCols; c++) {
        if (visited[r][c]) continue;
        let colspan = 1;
        while (c + colspan < nCols && !hasVerticalBorderBetween(data, w, dt.xs[c + colspan], dt.ys[r], dt.ys[r + 1])) {
          colspan++;
        }
        for (let cc = c; cc < c + colspan; cc++) visited[r][cc] = true;

        const cbox: BoundingBox = {
          x: dt.xs[c],
          y: dt.ys[r],
          w: dt.xs[c + colspan] - dt.xs[c],
          h: dt.ys[r + 1] - dt.ys[r],
        };
        const bgHex = sampleCellBgHex(data, w, cbox);
        const pad = 12;
        const inset = 4;
        const sw = Math.max(4, cbox.w - inset * 2);
        const sh = Math.max(4, cbox.h - inset * 2);
        const scale = sh < 70 ? 2 : 1.5;

        cellCanvas.width = Math.round(sw * scale + pad * 2);
        cellCanvas.height = Math.round(sh * scale + pad * 2);
        cCtx.fillStyle = "#FFFFFF";
        cCtx.fillRect(0, 0, cellCanvas.width, cellCanvas.height);
        cCtx.drawImage(canvas, cbox.x + inset, cbox.y + inset, sw, sh, pad, pad, sw * scale, sh * scale);

        const cImg = cCtx.getImageData(0, 0, cellCanvas.width, cellCanvas.height);
        const cd = cImg.data;
        const sampleLum: number[] = [];
        for (let k = 0; k < cd.length; k += 16) sampleLum.push(0.299 * cd[k] + 0.587 * cd[k + 1] + 0.114 * cd[k + 2]);
        const isDarkBg = medianNum(sampleLum) < 135;
        if (isDarkBg) {
          for (let k = 0; k < cd.length; k += 4) {
            const lum = 0.299 * cd[k] + 0.587 * cd[k + 1] + 0.114 * cd[k + 2];
            const v = lum > 165 ? 0 : 255;
            cd[k] = cd[k + 1] = cd[k + 2] = v;
          }
          cCtx.putImageData(cImg, 0, 0);
        }

        await worker.setParameters({ tessedit_pageseg_mode: isDarkBg || cbox.w < 160 ? PSM.SINGLE_LINE : PSM.SINGLE_BLOCK });
        const cRes = await worker.recognize(cellCanvas);
        const rawTxt = (cRes.data.text || "").trim().replace(/\n+/g, "\n");
        const cleanTxt = postprocessTableCell(rawTxt, r === 0);
        const conf = cRes.data.confidence || 90;
        if (cleanTxt) allConfs.push(conf);

        const cStyle = analyzeCropStyle(data, w, h, cbox, w, pageWPt, cbox.x, cbox.w, cleanTxt);
        if (r === 0) cStyle.bold = true;

        cells.push({
          row: r,
          col: c,
          rowspan: 1,
          colspan,
          text: cleanTxt,
          runs: cleanTxt ? [{ text: cleanTxt, style: cStyle, bbox: cbox, confidence: conf }] : [],
          style: cStyle,
          bg_color: bgHex,
          border_color: dt.borderColor,
          border_width: 0.75,
          valign: "middle",
          bbox: cbox,
        });
      }
    }

    const tableModel: TableModel = {
      id: `tbl_${Math.random().toString(36).slice(2, 10)}`,
      bbox: dt.bbox,
      rows: nRows,
      cols: nCols,
      col_widths_ratio: colRatios,
      row_heights_pt: rowHeightsPt,
      has_borders: true,
      border_style: "all",
      border_color: dt.borderColor,
      cells,
    };
    mathChecks.push(...auditTableMath(tableModel));
    blocks.push({
      id: tableModel.id,
      type: "table",
      bbox: dt.bbox,
      text: "",
      runs: [],
      style: { font_family: "Times New Roman", font_size: 11, bold: false, italic: false, underline: false, color: "#111111", align: "left" },
      space_before_pt: 5,
      space_after_pt: 5,
      line_spacing: 1.15,
      indent_left_pt: 0,
      table: tableModel,
      line_color: "#222222",
      line_thickness_pt: 1,
      width_ratio: 1,
      columns: [],
      col_widths_ratio: [],
    });
  }

  for (const dv of dividers) {
    blocks.push({
      id: `div_${Math.random().toString(36).slice(2, 10)}`,
      type: "divider",
      bbox: dv.bbox,
      text: "",
      runs: [],
      style: { font_family: "Times New Roman", font_size: 11, bold: false, italic: false, underline: false, color: "#111111", align: "left" },
      space_before_pt: 2,
      space_after_pt: 2,
      line_spacing: 1.15,
      indent_left_pt: 0,
      line_color: dv.color,
      line_thickness_pt: 1.2,
      width_ratio: 1,
      columns: [],
      col_widths_ratio: [],
    });
  }

  blocks.sort((a, b) => a.bbox.y - b.bbox.y || a.bbox.x - b.bbox.x);
  for (let i = 1; i < blocks.length; i++) {
    const gap = blocks[i].bbox.y - (blocks[i - 1].bbox.y + blocks[i - 1].bbox.h);
    if (gap > 6) blocks[i].space_before_pt = Math.min(22, Math.round(((gap / pxPerPt) * 0.55) * 10) / 10);
  }

  const avgConf = allConfs.length ? Math.round((allConfs.reduce((a, b) => a + b, 0) / allConfs.length) * 10) / 10 : 88;
  const fidelityScore = Math.min(99.5, Math.round((avgConf * 0.4 + 58 + (mathChecks.length && mathChecks.every((m) => m.status === "verified") ? 2 : 0)) * 10) / 10);

  const rawLines: string[] = [];
  blocks.forEach((b) => {
    if (b.text) rawLines.push(b.text);
    b.columns.forEach((col) => col.forEach((cb) => cb.text && rawLines.push(cb.text)));
    if (b.table) {
      for (let r = 0; r < b.table.rows; r++) {
        const rowTxt = b.table.cells.filter((c) => c.row === r).map((c) => c.text.replace(/\n/g, " ")).join(" | ");
        if (rowTxt.trim()) rawLines.push(rowTxt);
      }
    }
  });

  const layout: DocumentLayout = {
    doc_id: `doc_${Math.random().toString(36).slice(2, 12)}`,
    filename: file.name,
    page: {
      width_px: w,
      height_px: h,
      orientation: isLandscape ? "landscape" : "portrait",
      width_pt: pageWPt,
      height_pt: pageHPt,
      margin_top_pt: Math.max(18, Math.min(85, Math.round((contentY1 / pxPerPt) * 10) / 10)),
      margin_bottom_pt: Math.max(18, Math.min(85, Math.round(((h - contentY2) / pxPerPt) * 10) / 10)),
      margin_left_pt: Math.max(18, Math.min(85, Math.round((contentX1 / pxPerPt) * 10) / 10)),
      margin_right_pt: Math.max(18, Math.min(85, Math.round(((w - contentX2) / pxPerPt) * 10) / 10)),
      skew_angle_deg: 0,
    },
    blocks,
    extracted_fields: [],
    extracted_tables: [],
    math_checks: mathChecks,
    raw_text: rawLines.join("\n"),
    avg_confidence: avgConf,
    fidelity_score: fidelityScore,
    detected_fonts: ["Times New Roman", "Arial"],
    processed_image_base64: canvas.toDataURL("image/png"),
    stats: {
      paragraphs: blocks.filter((b) => b.type === "paragraph" || b.type === "heading").length,
      tables: detTables.length,
      columns_zones: blocks.filter((b) => b.type === "columns").length,
      visual_regions: 0,
      skew_corrected_deg: 0,
    },
  };

  layout.extracted_fields = extractStructuredFieldsFromLayout(layout);
  layout.extracted_tables = extractStructuredTablesFromLayout(layout);
  return layout;
}
