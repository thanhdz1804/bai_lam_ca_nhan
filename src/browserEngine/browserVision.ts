import { createWorker, OEM, PSM, type Worker } from "tesseract.js";
import type {
  AnalyzeOptions,
  BoundingBox,
  DocumentBlock,
  DocumentLayout,
  MathCheckItem,
  TableCellModel,
  TableModel,
  TextRun,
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

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  const chunks: string[] = [];
  const chunkSize = 0x4000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
  }
  return btoa(chunks.join(""));
}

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
  const workerPath = new URL("tesseract/worker.min.js", baseHref).href;
  const corePath = new URL("tesseract/core/tesseract-core-simd-lstm.wasm.js", baseHref).href;
  const wasmPath = new URL("tesseract/core/tesseract-core-simd-lstm.wasm", baseHref).href;
  const langPath = new URL("tesseract/lang", baseHref).href;

  let lastWorkerErr = "";
  const errorHandler = (err: unknown) => {
    lastWorkerErr = err instanceof Error ? err.message : typeof err === "string" ? err : String(err ?? "");
    console.error("[DocClone Tesseract]", err);
  };

  const tryCreate = async (customWorkerPath: string, workerBlobURL: boolean): Promise<Worker> => {
    return createWorker(normLang, OEM.LSTM_ONLY, {
      workerPath: customWorkerPath,
      corePath,
      langPath,
      gzip: true,
      workerBlobURL,
      errorHandler,
    });
  };

  const tryCreateInlinedBlobWorker = async (): Promise<Worker> => {
    const langCodes = normLang
      .split("+")
      .map((s) => s.trim())
      .filter(Boolean);
    const [wRes, cRes, wasmRes, ...langResponses] = await Promise.all([
      fetch(workerPath),
      fetch(corePath),
      fetch(wasmPath),
      ...langCodes.map((code) => fetch(`${langPath}/${code}.traineddata.gz`)),
    ]);
    if (!wRes.ok || !cRes.ok || !wasmRes.ok) {
      throw new Error(`HTTP ${wRes.status}/${cRes.status}/${wasmRes.status}`);
    }
    const [workerTxt, coreTxt, wasmBuf, ...langBufs] = await Promise.all([
      wRes.text(),
      cRes.text(),
      wasmRes.arrayBuffer(),
      ...langResponses.map(async (r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status} loading traineddata`);
        return r.arrayBuffer();
      }),
    ]);

    const langEntries = langCodes.map(
      (code, idx) => `${JSON.stringify(`${code}.traineddata.gz`)}: ${JSON.stringify(arrayBufferToBase64(langBufs[idx]))}`
    );
    const wasmB64 = JSON.stringify(arrayBufferToBase64(wasmBuf));

    const shim = `
function __dcB64ToU8(b64) {
  var bin = atob(b64);
  var out = new Uint8Array(bin.length);
  for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
var __dcWasmBytes = __dcB64ToU8(${wasmB64});
if (typeof TesseractCore === "function") {
  var __dcOrigCore = TesseractCore;
  self.TesseractCore = function(moduleArg) {
    var cfg = Object.assign({}, moduleArg || {}, { wasmBinary: new Uint8Array(__dcWasmBytes) });
    return __dcOrigCore(cfg);
  };
}
var __dcLangB64 = { ${langEntries.join(", ")} };
var __dcOrigFetch = self.fetch ? self.fetch.bind(self) : null;
self.fetch = function(input, init) {
  var url = typeof input === "string" ? input : (input && input.url) || "";
  var keys = Object.keys(__dcLangB64);
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    if (url.slice(-k.length) === k) {
      return Promise.resolve(new Response(__dcB64ToU8(__dcLangB64[k]), {
        status: 200,
        headers: { "Content-Type": "application/gzip" }
      }));
    }
  }
  if (__dcOrigFetch) return __dcOrigFetch(input, init);
  return Promise.reject(new Error("Offline worker fetch blocked: " + url));
};
`;
    const blob = new Blob([coreTxt, "\n;\n", shim, "\n;\n", workerTxt], { type: "application/javascript" });
    const blobUrl = URL.createObjectURL(blob);
    return tryCreate(blobUrl, false);
  };

  workerPromise = (async () => {
    try {
      return await tryCreate(workerPath, false);
    } catch (e1) {
      try {
        return await tryCreateInlinedBlobWorker();
      } catch (e2) {
        workerPromise = null;
        const msg =
          (e2 instanceof Error && e2.message) ||
          (e1 instanceof Error && e1.message) ||
          lastWorkerErr ||
          String(e2 ?? e1 ?? "Worker initialization rejected");
        throw new Error(`Không khởi tạo được OCR Worker (${msg}) [${workerPath}]`);
      }
    }
  })();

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
  const toH = (n: number) =>
    Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0").toUpperCase();
  return `#${toH(r)}${toH(g)}${toH(b)}`;
}

function medianNum(arr: number[]): number {
  if (arr.length === 0) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function percentileNum(arr: number[], q: number): number {
  if (arr.length === 0) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const pos = (q / 100) * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function otsuThreshold(lumaArr: Uint8Array): number {
  const hist = new Int32Array(256);
  for (let i = 0; i < lumaArr.length; i++) hist[lumaArr[i]]++;
  const total = lumaArr.length;
  let sum = 0;
  for (let t = 0; t < 256; t++) sum += t * hist[t];
  let sumB = 0;
  let wB = 0;
  let varMax = 0;
  let threshold = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const varBetween = wB * wF * (mB - mF) * (mB - mF);
    if (varBetween > varMax) {
      varMax = varBetween;
      threshold = t;
    }
  }
  return threshold;
}

function removeShadowOnImageData(data: Uint8ClampedArray, w: number, h: number): boolean {
  const lumas: number[] = [];
  for (let y = 0; y < h; y += 6) {
    for (let x = 0; x < w; x += 6) {
      const idx = (y * w + x) * 4;
      lumas.push(0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2]);
    }
  }
  if (lumas.length < 30) return false;
  const p90 = percentileNum(lumas, 90);
  const p50 = percentileNum(lumas, 50);
  const mean = lumas.reduce((a, b) => a + b, 0) / lumas.length;
  const variance = lumas.reduce((a, b) => a + (b - mean) * (b - mean), 0) / lumas.length;
  const isShadowed = p90 - p50 > 24 || (p50 < 226 && Math.sqrt(variance) > 34);
  if (!isShadowed) return false;

  // Coarse 20x20 illumination surface estimation using 90th-percentile local background
  const gN = 20;
  const cellW = Math.max(1, Math.ceil(w / gN));
  const cellH = Math.max(1, Math.ceil(h / gN));
  const bgR = new Float32Array(gN * gN);
  const bgG = new Float32Array(gN * gN);
  const bgB = new Float32Array(gN * gN);

  for (let gy = 0; gy < gN; gy++) {
    const y0 = gy * cellH;
    const y1 = Math.min(h, (gy + 1) * cellH);
    for (let gx = 0; gx < gN; gx++) {
      const x0 = gx * cellW;
      const x1 = Math.min(w, (gx + 1) * cellW);
      const rs: number[] = [];
      const gs: number[] = [];
      const bs: number[] = [];
      const stepY = Math.max(1, Math.floor((y1 - y0) / 8));
      const stepX = Math.max(1, Math.floor((x1 - x0) / 8));
      for (let y = y0; y < y1; y += stepY) {
        for (let x = x0; x < x1; x += stepX) {
          const i = (y * w + x) * 4;
          rs.push(data[i]);
          gs.push(data[i + 1]);
          bs.push(data[i + 2]);
        }
      }
      const gi = gy * gN + gx;
      bgR[gi] = Math.max(60, percentileNum(rs, 88) || 255);
      bgG[gi] = Math.max(60, percentileNum(gs, 88) || 255);
      bgB[gi] = Math.max(60, percentileNum(bs, 88) || 255);
    }
  }

  for (let y = 0; y < h; y++) {
    const fy = Math.min(gN - 1.001, Math.max(0, (y / cellH) - 0.5));
    const yA = Math.floor(fy);
    const yB = Math.min(gN - 1, yA + 1);
    const ty = fy - yA;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(gN - 1.001, Math.max(0, (x / cellW) - 0.5));
      const xA = Math.floor(fx);
      const xB = Math.min(gN - 1, xA + 1);
      const tx = fx - xA;

      const i00 = yA * gN + xA;
      const i10 = yA * gN + xB;
      const i01 = yB * gN + xA;
      const i11 = yB * gN + xB;

      const bilerp = (arr: Float32Array) =>
        arr[i00] * (1 - tx) * (1 - ty) +
        arr[i10] * tx * (1 - ty) +
        arr[i01] * (1 - tx) * ty +
        arr[i11] * tx * ty;

      const p = (y * w + x) * 4;
      data[p] = Math.min(255, Math.round((data[p] / bilerp(bgR)) * 255));
      data[p + 1] = Math.min(255, Math.round((data[p + 1] / bilerp(bgG)) * 255));
      data[p + 2] = Math.min(255, Math.round((data[p + 2] / bilerp(bgB)) * 255));
    }
  }
  return true;
}

function cropBrightPaperIfDarkDesk(srcCanvas: HTMLCanvasElement): { canvas: HTMLCanvasElement; cropped: boolean } {
  const w = srcCanvas.width;
  const h = srcCanvas.height;
  const ctx = srcCanvas.getContext("2d", { willReadFrequently: true })!;
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;

  const borderLum: number[] = [];
  for (let x = 0; x < w; x += 4) {
    for (const y of [2, h - 3]) {
      const idx = (y * w + x) * 4;
      borderLum.push(0.299 * d[idx] + 0.587 * d[idx + 1] + 0.114 * d[idx + 2]);
    }
  }
  for (let y = 0; y < h; y += 4) {
    for (const x of [2, w - 3]) {
      const idx = (y * w + x) * 4;
      borderLum.push(0.299 * d[idx] + 0.587 * d[idx + 1] + 0.114 * d[idx + 2]);
    }
  }
  const bMed = medianNum(borderLum);
  if (bMed > 195) return { canvas: srcCanvas, cropped: false };

  const lumThresh = Math.min(230, bMed + 30);
  let minX = w;
  let minY = h;
  let maxX = 0;
  let maxY = 0;
  for (let y = 0; y < h; y += 3) {
    for (let x = 0; x < w; x += 3) {
      const idx = (y * w + x) * 4;
      const lum = 0.299 * d[idx] + 0.587 * d[idx + 1] + 0.114 * d[idx + 2];
      if (lum > lumThresh) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  const cw = maxX - minX;
  const ch = maxY - minY;
  if (cw < w * 0.45 || ch < h * 0.45 || (cw > w * 0.96 && ch > h * 0.96)) {
    return { canvas: srcCanvas, cropped: false };
  }
  const out = document.createElement("canvas");
  out.width = cw;
  out.height = ch;
  out.getContext("2d")!.drawImage(srcCanvas, minX, minY, cw, ch, 0, 0, cw, ch);
  return { canvas: out, cropped: true };
}

function estimateSkewAngleDeg(srcCanvas: HTMLCanvasElement): number {
  const w = srcCanvas.width;
  const h = srcCanvas.height;
  const scale = Math.min(1, 760 / Math.max(w, h));
  const sw = Math.max(80, Math.round(w * scale));
  const sh = Math.max(80, Math.round(h * scale));
  const tmp = document.createElement("canvas");
  tmp.width = sw;
  tmp.height = sh;
  const tCtx = tmp.getContext("2d", { willReadFrequently: true })!;
  tCtx.drawImage(srcCanvas, 0, 0, sw, sh);
  const d = tCtx.getImageData(0, 0, sw, sh).data;
  const darkPtsX: number[] = [];
  const darkPtsY: number[] = [];
  for (let y = 4; y < sh - 4; y += 2) {
    for (let x = 4; x < sw - 4; x += 2) {
      const idx = (y * sw + x) * 4;
      const lum = 0.299 * d[idx] + 0.587 * d[idx + 1] + 0.114 * d[idx + 2];
      if (lum < 170) {
        darkPtsX.push(x - sw / 2);
        darkPtsY.push(y - sh / 2);
      }
    }
  }
  if (darkPtsX.length < 150) return 0;

  let bestAngle = 0;
  let bestScore = -1;
  const cyOff = sh / 2;
  const bins = new Int32Array(sh + 80);

  for (let deg = -6; deg <= 6; deg += 0.35) {
    const rad = (deg * Math.PI) / 180;
    const sinA = Math.sin(rad);
    const cosA = Math.cos(rad);
    bins.fill(0);
    for (let k = 0; k < darkPtsX.length; k++) {
      const ry = Math.round(darkPtsX[k] * sinA + darkPtsY[k] * cosA + cyOff);
      if (ry >= 0 && ry < bins.length) bins[ry]++;
    }
    let energy = 0;
    for (let b = 0; b < bins.length; b++) energy += bins[b] * bins[b];
    if (energy > bestScore) {
      bestScore = energy;
      bestAngle = deg;
    }
  }
  if (Math.abs(bestAngle) < 0.35) return 0;
  return Math.round(bestAngle * 100) / 100;
}

function rotateCanvasWhite(srcCanvas: HTMLCanvasElement, angleDeg: number): HTMLCanvasElement {
  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  const w = srcCanvas.width;
  const h = srcCanvas.height;
  const nw = Math.round(h * sin + w * cos);
  const nh = Math.round(h * cos + w * sin);
  const out = document.createElement("canvas");
  out.width = nw;
  out.height = nh;
  const ctx = out.getContext("2d")!;
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, nw, nh);
  ctx.translate(nw / 2, nh / 2);
  ctx.rotate(rad);
  ctx.drawImage(srcCanvas, -w / 2, -h / 2);
  return out;
}

function buildSharpenedOcrCanvas(displayCanvas: HTMLCanvasElement): HTMLCanvasElement {
  const w = displayCanvas.width;
  const h = displayCanvas.height;
  const ocrCanvas = document.createElement("canvas");
  ocrCanvas.width = w;
  ocrCanvas.height = h;
  const oCtx = ocrCanvas.getContext("2d", { willReadFrequently: true })!;
  oCtx.drawImage(displayCanvas, 0, 0);
  const img = oCtx.getImageData(0, 0, w, h);
  const d = img.data;

  // Grayscale + compute paper bright point for contrast normalization
  const gray = new Uint8Array(w * h);
  const sample: number[] = [];
  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    const g = Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
    gray[p] = g;
    if ((p & 31) === 0) sample.push(g);
  }
  const hi = Math.max(210, percentileNum(sample, 88) || 255);

  // Unsharp mask + gentle contrast stretch (clean white background, crisp glyph edges for Tesseract)
  for (let y = 1; y < h - 1; y++) {
    const off = y * w;
    for (let x = 1; x < w - 1; x++) {
      const idx = off + x;
      const g = gray[idx];
      const blur =
        (gray[idx - w - 1] +
          gray[idx - w] * 2 +
          gray[idx - w + 1] +
          gray[idx - 1] * 2 +
          g * 4 +
          gray[idx + 1] * 2 +
          gray[idx + w - 1] +
          gray[idx + w] * 2 +
          gray[idx + w + 1]) /
        16;
      const sharp = g + 0.45 * (g - blur);
      const stretched = Math.max(0, Math.min(255, Math.round((sharp / hi) * 255)));
      const p = idx * 4;
      d[p] = d[p + 1] = d[p + 2] = stretched;
      d[p + 3] = 255;
    }
  }
  oCtx.putImageData(img, 0, 0);
  return ocrCanvas;
}

async function prepareCanvases(
  file: File,
  options: AnalyzeOptions
): Promise<{
  displayCanvas: HTMLCanvasElement;
  ocrCanvas: HTMLCanvasElement;
  skewDeg: number;
  shadowRemoved: boolean;
  perspectiveCorrected: boolean;
}> {
  const bitmap = await createImageBitmap(file);
  const rot = (((options.rotateDeg ?? 0) % 360) + 360) % 360;
  const swap = rot === 90 || rot === 270;
  const rawW = swap ? bitmap.height : bitmap.width;
  const rawH = swap ? bitmap.width : bitmap.height;

  // Upscale low-res screenshots cleanly up to ~2200px wide (optimal ~300 DPI for LSTM Vietnamese OCR)
  let scale = 1;
  if (rawW < 1850) scale = Math.min(3.2, 2200 / rawW);
  else if (rawW > 2600) scale = 2600 / rawW;

  const w = Math.round(rawW * scale);
  const h = Math.round(rawH * scale);

  let canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";

  ctx.save();
  ctx.translate(w / 2, h / 2);
  ctx.rotate((rot * Math.PI) / 180);
  const drawW = bitmap.width * scale;
  const drawH = bitmap.height * scale;
  ctx.drawImage(bitmap, -drawW / 2, -drawH / 2, drawW, drawH);
  ctx.restore();
  bitmap.close();

  let perspectiveCorrected = false;
  if (options.autoPerspective) {
    const cropped = cropBrightPaperIfDarkDesk(canvas);
    canvas = cropped.canvas;
    perspectiveCorrected = cropped.cropped;
  }

  let shadowRemoved = false;
  if (options.removeShadow !== false) {
    const sCtx = canvas.getContext("2d", { willReadFrequently: true })!;
    const sImg = sCtx.getImageData(0, 0, canvas.width, canvas.height);
    shadowRemoved = removeShadowOnImageData(sImg.data, canvas.width, canvas.height);
    if (shadowRemoved) sCtx.putImageData(sImg, 0, 0);
  }

  let skewDeg = 0;
  if (options.autoDeskew !== false) {
    skewDeg = estimateSkewAngleDeg(canvas);
    if (Math.abs(skewDeg) >= 0.35) {
      canvas = rotateCanvasWhite(canvas, skewDeg);
    }
  }

  const ocrCanvas = buildSharpenedOcrCanvas(canvas);
  return { displayCanvas: canvas, ocrCanvas, skewDeg, shadowRemoved, perspectiveCorrected };
}

interface DetectedTableSpec {
  bbox: BoundingBox;
  xs: number[];
  ys: number[];
  borderColor: string;
  borderStyle: "all" | "horizontal";
}

interface VisualRegionSpec {
  bbox: BoundingBox;
  dataUrl: string;
  label: "stamp" | "logo";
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

function detectLayoutInCanvas(
  canvas: HTMLCanvasElement,
  data: Uint8ClampedArray,
  w: number,
  h: number
): { tables: DetectedTableSpec[]; dividers: { bbox: BoundingBox; color: string }[]; visualRegions: VisualRegionSpec[] } {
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
      if (dy > 16 || luma[idx] < 165) isEdgeH[idx] = 1;
      if (dx > 16 || luma[idx] < 165) isEdgeV[idx] = 1;
    }
  }

  const minHRun = Math.max(85, Math.round(w * 0.18));
  const hSegs: { x1: number; x2: number; y: number }[] = [];
  for (let y = 2; y < h - 2; y += 1) {
    const off = y * w;
    let runStart = -1;
    let gap = 0;
    for (let x = 0; x < w; x++) {
      const hit = isEdgeH[off + x] === 1 && luma[off + x] < 234;
      if (hit) {
        if (runStart < 0) runStart = x;
        gap = 0;
      } else if (runStart >= 0) {
        gap++;
        if (gap > 4) {
          if (x - gap - runStart >= minHRun) hSegs.push({ x1: runStart, x2: x - gap, y });
          runStart = -1;
        }
      }
    }
    if (runStart >= 0 && w - runStart >= minHRun) {
      hSegs.push({ x1: runStart, x2: w - 1, y });
    }
  }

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
        cand.y - group[group.length - 1].y <= Math.max(220, h * 0.16)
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
      const rawXs: number[] = [tx, tx2];
      for (let x = tx + 16; x < tx2 - 16; x++) {
        let hits = 0;
        for (let y = ty + 3; y < ty2 - 3; y += 2) {
          if (isEdgeV[y * w + x] === 1 && luma[y * w + x] < 230) hits++;
        }
        if (hits / Math.max(1, (ty2 - ty) / 2) >= 0.45) rawXs.push(x);
      }
      const xs = clusterCoords(rawXs, 12).filter((x, idx, arr) => idx === 0 || x - arr[idx - 1] >= 20);
      if (xs.length >= 3 && th >= 42) {
        tables.push({
          bbox: { x: xs[0], y: ys[0], w: xs[xs.length - 1] - xs[0], h: ys[ys.length - 1] - ys[0] },
          xs,
          ys,
          borderColor: "#334155",
          borderStyle: "all",
        });
      } else if (xs.length === 2 && th >= 60) {
        // Horizontal-only bordered minimalist table -> infer column gutters from ink sparsity
        const colGutters: number[] = [tx];
        const minGutW = Math.max(14, Math.round(tw * 0.018));
        let inGut = false;
        let gStart = 0;
        for (let x = tx + 16; x < tx2 - 16; x++) {
          let inkHits = 0;
          let tot = 0;
          for (let y = ty + 5; y < ty2 - 5; y += 2) {
            tot++;
            if (luma[y * w + x] < 190) inkHits++;
          }
          const isEmpty = tot > 0 && inkHits / tot < 0.025;
          if (isEmpty && !inGut) {
            inGut = true;
            gStart = x;
          } else if (!isEmpty && inGut) {
            if (x - gStart >= minGutW) colGutters.push(Math.round((gStart + x) / 2));
            inGut = false;
          }
        }
        colGutters.push(tx2);
        const hxs = colGutters.filter((x, idx, arr) => idx === 0 || x - arr[idx - 1] >= 28);
        if (hxs.length >= 3) {
          tables.push({
            bbox: { x: hxs[0], y: ys[0], w: hxs[hxs.length - 1] - hxs[0], h: ys[ys.length - 1] - ys[0] },
            xs: hxs,
            ys,
            borderColor: "#334155",
            borderStyle: "horizontal",
          });
        }
      }
    } else if (ys.length === 1 && tw >= w * 0.14) {
      dividers.push({
        bbox: { x: tx, y: ys[0], w: tw, h: 3 },
        color: "#334155",
      });
    }
  }

  // Colored logo / stamp detection outside tables
  const visualRegions: VisualRegionSpec[] = [];
  const step = 4;
  const sw = Math.floor(w / step);
  const sh = Math.floor(h / step);
  const satMask = new Uint8Array(sw * sh);
  for (let sy = 0; sy < sh; sy++) {
    const y = sy * step;
    for (let sx = 0; sx < sw; sx++) {
      const x = sx * step;
      const inTbl = tables.some((t) => x >= t.bbox.x - 4 && x <= t.bbox.x + t.bbox.w + 4 && y >= t.bbox.y - 4 && y <= t.bbox.y + t.bbox.h + 4);
      if (inTbl) continue;
      const p = (y * w + x) * 4;
      const r = data[p];
      const g = data[p + 1];
      const b = data[p + 2];
      const mx = Math.max(r, g, b);
      const mn = Math.min(r, g, b);
      const sat = mx > 45 ? (mx - mn) / mx : 0;
      if (sat >= 0.36 && mx < 245) satMask[sy * sw + sx] = 1;
    }
  }

  // Dilate + connected components on downsampled saturation mask for coherent stamps/logos
  const vis = new Uint8Array(sw * sh);
  const patchCanvas = document.createElement("canvas");
  const pCtx = patchCanvas.getContext("2d")!;
  for (let sy = 0; sy < sh; sy++) {
    for (let sx = 0; sx < sw; sx++) {
      const idx = sy * sw + sx;
      if (!satMask[idx] || vis[idx]) continue;
      const q: number[] = [sx, sy];
      vis[idx] = 1;
      let minX = sx;
      let maxX = sx;
      let minY = sy;
      let maxY = sy;
      let cnt = 0;
      let redCnt = 0;

      while (q.length > 0) {
        const cy = q.pop()!;
        const cx = q.pop()!;
        cnt++;
        const p = (cy * step * w + cx * step) * 4;
        if (data[p] > data[p + 1] * 1.35 && data[p] > data[p + 2] * 1.35) redCnt++;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        for (let dy = -3; dy <= 3; dy++) {
          const ny = cy + dy;
          if (ny < 0 || ny >= sh) continue;
          for (let dx = -3; dx <= 3; dx++) {
            const nx = cx + dx;
            if (nx < 0 || nx >= sw) continue;
            const ni = ny * sw + nx;
            if (satMask[ni] && !vis[ni]) {
              vis[ni] = 1;
              q.push(nx, ny);
            }
          }
        }
      }

      const bw = (maxX - minX + 1) * step;
      const bh = (maxY - minY + 1) * step;
      const aspect = bw / Math.max(1, bh);
      const minVisW = Math.max(72, Math.round(w * 0.036));
      const minVisH = Math.max(70, Math.round(h * 0.032));
      if (bw >= minVisW && bh >= minVisH && bw <= w * 0.35 && bh <= h * 0.25 && aspect >= 0.45 && aspect <= 2.4 && cnt >= 90) {
        const pad = 6;
        const rx = Math.max(0, minX * step - pad);
        const ry = Math.max(0, minY * step - pad);
        const rw = Math.min(w - rx, bw + pad * 2);
        const rh = Math.min(h - ry, bh + pad * 2);
        const outScale = Math.min(1, 360 / Math.max(rw, rh));
        const ow = Math.max(8, Math.round(rw * outScale));
        const oh = Math.max(8, Math.round(rh * outScale));
        patchCanvas.width = ow;
        patchCanvas.height = oh;
        pCtx.drawImage(canvas, rx, ry, rw, rh, 0, 0, ow, oh);
        const pImg = pCtx.getImageData(0, 0, ow, oh);
        const pd = pImg.data;
        for (let k = 0; k < pd.length; k += 4) {
          const lum = 0.299 * pd[k] + 0.587 * pd[k + 1] + 0.114 * pd[k + 2];
          const chr = Math.max(pd[k], pd[k + 1], pd[k + 2]) - Math.min(pd[k], pd[k + 1], pd[k + 2]);
          if (lum > 224 && chr < 24) pd[k + 3] = 0;
        }
        pCtx.putImageData(pImg, 0, 0);
        visualRegions.push({
          bbox: { x: rx, y: ry, w: rw, h: rh },
          dataUrl: patchCanvas.toDataURL("image/png"),
          label: redCnt / Math.max(1, cnt) > 0.35 ? "stamp" : "logo",
        });
      }
    }
  }

  return { tables, dividers, visualRegions };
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
    if (minLuma < 185) darkHits++;
  }
  return total > 0 && darkHits / total >= 0.48;
}

function hasHorizontalBorderBetween(
  data: Uint8ClampedArray,
  w: number,
  hy: number,
  x1: number,
  x2: number
): boolean {
  let darkHits = 0;
  let total = 0;
  for (let x = x1 + 4; x < x2 - 4; x += 2) {
    total++;
    let minLuma = 255;
    for (let dy = -3; dy <= 3; dy++) {
      const y = Math.max(0, hy + dy);
      const idx = (y * w + x) * 4;
      if (idx + 2 >= data.length) continue;
      const lum = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
      if (lum < minLuma) minLuma = lum;
    }
    if (minLuma < 185) darkHits++;
  }
  return total > 0 && darkHits / total >= 0.48;
}

function sampleCellBgHex(data: Uint8ClampedArray, imgW: number, bbox: BoundingBox): string | null {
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

interface DetailedCropMetrics {
  style: TextStyle;
  capHeightPx: number;
  massRatio: number;
  hrunRatio: number;
  serifFlare: number;
  narrowStemCount: number;
}

function measureGlyphComponents(
  mask: Uint8Array,
  cw: number,
  ch: number,
  text: string
): { capHeight: number; family: string; flare: number; stemCount: number; isItalic: boolean } {
  const visited = new Uint8Array(cw * ch);
  const heights: number[] = [];
  const widths: number[] = [];
  const botRatios: number[] = [];
  const slants: number[] = [];
  const queueX = new Int32Array(cw * ch);
  const queueY = new Int32Array(cw * ch);

  for (let sy = 0; sy < ch; sy++) {
    for (let sx = 0; sx < cw; sx++) {
      const startIdx = sy * cw + sx;
      if (!mask[startIdx] || visited[startIdx]) continue;
      let head = 0;
      let tail = 0;
      queueX[tail] = sx;
      queueY[tail] = sy;
      tail++;
      visited[startIdx] = 1;

      let minX = sx;
      let maxX = sx;
      let minY = sy;
      let maxY = sy;
      let area = 0;
      let sumX = 0;
      let sumY = 0;

      while (head < tail) {
        const cx = queueX[head];
        const cy = queueY[head];
        head++;
        area++;
        sumX += cx;
        sumY += cy;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        for (let dy = -1; dy <= 1; dy++) {
          const ny = cy + dy;
          if (ny < 0 || ny >= ch) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const nx = cx + dx;
            if (nx < 0 || nx >= cw) continue;
            const ni = ny * cw + nx;
            if (mask[ni] && !visited[ni]) {
              visited[ni] = 1;
              queueX[tail] = nx;
              queueY[tail] = ny;
              tail++;
            }
          }
        }
      }

      const gw = maxX - minX + 1;
      const gh = maxY - minY + 1;
      if (gh >= Math.max(6, Math.floor(ch * 0.3)) && gh <= Math.floor(ch * 0.96) && gw < cw * 0.65 && area >= 10) {
        heights.push(gh);
      }

      if (gw < cw * 0.5 && gh >= Math.max(11, Math.floor(ch * 0.35)) && gw >= 4 && area >= 20) {
        widths.push(gw);
        const rowInk = new Int32Array(gh);
        for (let k = 0; k < tail; k++) {
          rowInk[queueY[k] - minY]++;
        }
        const midStart = Math.floor(gh * 0.35);
        const midEnd = Math.max(midStart + 1, Math.floor(gh * 0.65));
        const botStart = Math.floor(gh * 0.82);
        const botEnd = Math.max(botStart + 1, gh);

        const midVals: number[] = [];
        for (let r = midStart; r < midEnd; r++) midVals.push(rowInk[r]);
        const midInk = medianNum(midVals);
        let botInk = 0;
        for (let r = botStart; r < botEnd; r++) {
          if (rowInk[r] > botInk) botInk = rowInk[r];
        }
        if (midInk >= 2) {
          const ratioB = botInk / midInk;
          if (ratioB >= 0.6 && ratioB <= 2.6) {
            botRatios.push(ratioB);
          }
        }
      }

      if (gh >= 12 && gw >= 4 && gh >= gw * 1.05 && area >= 24) {
        const mx = sumX / area;
        const my = sumY / area;
        let mu11 = 0;
        let mu02 = 0;
        for (let k = 0; k < tail; k++) {
          const dx = queueX[k] - mx;
          const dy = queueY[k] - my;
          mu11 += dx * dy;
          mu02 += dy * dy;
        }
        if (mu02 > 0.001) {
          const shear = -mu11 / mu02;
          if (shear >= -0.5 && shear <= 0.6) slants.push(shear);
        }
      }
    }
  }

  const capHeight = heights.length > 0 ? percentileNum(heights, 88) : ch * 0.72;

  const alphaCount = (text.match(/\p{L}/gu) || []).length;
  const digitCount = (text.match(/\d/g) || []).length;
  const n = botRatios.length;
  let family = "Arial";
  let p70Bot = n > 0 ? percentileNum(botRatios, 70) : 1.0;

  if (widths.length >= 10 && alphaCount >= 10 && alphaCount > digitCount * 2 && text.trim() !== text.trim().toUpperCase()) {
    const meanW = widths.reduce((a, b) => a + b, 0) / widths.length;
    const stdW = Math.sqrt(widths.reduce((a, b) => a + (b - meanW) * (b - meanW), 0) / widths.length);
    if (stdW / Math.max(meanW, 1) < 0.11) {
      family = "Courier New";
      p70Bot = 1.0;
    }
  }
  if (family === "Arial" && n > 0) {
    const serifFrac = botRatios.filter((r) => r >= 1.32).length / n;
    if (
      (n >= 8 && serifFrac >= 0.57) ||
      (n >= 30 && alphaCount > digitCount * 3 && serifFrac >= 0.52 && p70Bot >= 1.52) ||
      (n >= 3 && n < 8 && serifFrac >= 0.57 && p70Bot >= 1.45)
    ) {
      family = "Times New Roman";
    }
  }

  const isItalic = slants.length >= 5 && medianNum(slants) > 0.122;
  return { capHeight, family, flare: p70Bot, stemCount: n, isItalic };
}

function analyzeCropStyleDetailed(
  data: Uint8ClampedArray,
  imgW: number,
  imgH: number,
  bbox: BoundingBox,
  pageW: number,
  pageWPt: number,
  containerX: number,
  containerW: number,
  text: string,
  defaultFontFamily?: string
): DetailedCropMetrics {
  const pad = 3;
  const x1 = Math.max(0, bbox.x - pad);
  const y1 = Math.max(0, bbox.y - pad);
  const x2 = Math.min(imgW, bbox.x + bbox.w + pad);
  const y2 = Math.min(imgH, bbox.y + bbox.h + pad);
  const cw = x2 - x1;
  const ch = y2 - y1;

  if (cw < 4 || ch < 4) {
    return {
      style: {
        font_family: defaultFontFamily || "Times New Roman",
        font_size: 12,
        bold: false,
        italic: false,
        underline: false,
        color: "#111111",
        align: "left",
      },
      capHeightPx: 16,
      massRatio: 0.105,
      hrunRatio: 0.13,
      serifFlare: 1.0,
      narrowStemCount: 0,
    };
  }

  const cropLuma = new Uint8Array(cw * ch);
  const cropR = new Uint8Array(cw * ch);
  const cropG = new Uint8Array(cw * ch);
  const cropB = new Uint8Array(cw * ch);

  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const srcIdx = ((y1 + y) * imgW + (x1 + x)) * 4;
      const p = y * cw + x;
      cropR[p] = data[srcIdx];
      cropG[p] = data[srcIdx + 1];
      cropB[p] = data[srcIdx + 2];
      cropLuma[p] = Math.round(0.299 * data[srcIdx] + 0.587 * data[srcIdx + 1] + 0.114 * data[srcIdx + 2]);
    }
  }

  const borderLum: number[] = [];
  for (let x = 0; x < cw; x += 2) {
    borderLum.push(cropLuma[x], cropLuma[(ch - 1) * cw + x]);
  }
  for (let y = 0; y < ch; y += 2) {
    borderLum.push(cropLuma[y * cw], cropLuma[y * cw + cw - 1]);
  }
  const bgLuma = medianNum(borderLum);
  const isLightBg = bgLuma >= 128;

  const otsuT = otsuThreshold(cropLuma);
  const fgMask = new Uint8Array(cw * ch);
  const fgLumas: number[] = [];
  const fgIndices: number[] = [];

  for (let p = 0; p < cropLuma.length; p++) {
    const isInk = isLightBg ? cropLuma[p] < otsuT : cropLuma[p] > otsuT;
    if (isInk) {
      fgMask[p] = 1;
      fgLumas.push(cropLuma[p]);
      fgIndices.push(p);
    }
  }

  // Sample darkest 12% core ink pixels on light bg so ClearType/blurry edges never fade #111111 into #455555
  let color = isLightBg ? "#111111" : "#FFFFFF";
  if (fgIndices.length > 0) {
    const cutoff = percentileNum(fgLumas, isLightBg ? 12 : 88);
    const rs: number[] = [];
    const gs: number[] = [];
    const bs: number[] = [];
    for (const p of fgIndices) {
      if (isLightBg ? cropLuma[p] <= cutoff : cropLuma[p] >= cutoff) {
        rs.push(cropR[p]);
        gs.push(cropG[p]);
        bs.push(cropB[p]);
      }
    }
    const mr = medianNum(rs.length ? rs : fgIndices.map((p) => cropR[p]));
    const mg = medianNum(gs.length ? gs : fgIndices.map((p) => cropG[p]));
    const mb = medianNum(bs.length ? bs : fgIndices.map((p) => cropB[p]));
    const chroma = Math.max(mr, mg, mb) - Math.min(mr, mg, mb);
    const maxC = Math.max(mr, mg, mb);
    if (isLightBg && maxC < 105 && chroma < 21) color = "#111111";
    else if (!isLightBg && Math.min(mr, mg, mb) > 195 && chroma < 24) color = "#FFFFFF";
    else color = rgbToHex(mr, mg, mb);
  }

  const feats = measureGlyphComponents(fgMask, cw, ch, text);
  let serifFeats = feats;

  // Tight mask + Optical Ink Stroke Mass Ratio (2 * InkMass / borderPx / tightCapH)
  let tightCapH = feats.capHeight;
  let massRatio = 0.105;
  let hrunRatio = 0.13;

  if (fgLumas.length >= 16) {
    const core15 = percentileNum(fgLumas, isLightBg ? 15 : 85);
    const tightT = isLightBg
      ? core15 + 0.4 * Math.max(10, bgLuma - core15)
      : core15 - 0.4 * Math.max(10, core15 - bgLuma);

    const tight = new Uint8Array(cw * ch);
    let tightArea = 0;
    let inkMass = 0;
    for (let p = 0; p < cropLuma.length; p++) {
      if (fgMask[p]) {
        inkMass += isLightBg ? Math.max(0, bgLuma - cropLuma[p]) / Math.max(bgLuma, 1) : Math.max(0, cropLuma[p] - bgLuma) / Math.max(255 - bgLuma, 1);
      }
      const inTight = isLightBg ? cropLuma[p] <= tightT : cropLuma[p] >= tightT;
      if (inTight) {
        tight[p] = 1;
        tightArea++;
      }
    }

    if (tightArea >= 14) {
      const tightFeats = measureGlyphComponents(tight, cw, ch, text);
      if (tightFeats.capHeight >= 6) tightCapH = tightFeats.capHeight;
      if (tightFeats.stemCount >= 3) serifFeats = tightFeats;

      let borderPx = 0;
      for (let y = 0; y < ch; y++) {
        for (let x = 0; x < cw; x++) {
          const p = y * cw + x;
          if (!tight[p]) continue;
          if (y === 0 || y === ch - 1 || x === 0 || x === cw - 1 || !tight[p - cw] || !tight[p + cw] || !tight[p - 1] || !tight[p + 1]) {
            borderPx++;
          }
        }
      }
      massRatio = (2 * inkMass / Math.max(1, borderPx)) / Math.max(tightCapH, 1);

      const yS = Math.floor(ch * 0.3);
      const yE = Math.max(yS + 1, Math.floor(ch * 0.72));
      const hRuns: number[] = [];
      for (let y = yS; y < yE; y++) {
        let inR = false;
        let runS = 0;
        const off = y * cw;
        for (let x = 0; x < cw; x++) {
          if (tight[off + x]) {
            if (!inR) {
              inR = true;
              runS = x;
            }
          } else if (inR) {
            hRuns.push(x - runS);
            inR = false;
          }
        }
        if (inR) hRuns.push(cw - runS);
      }
      if (hRuns.length >= 4) hrunRatio = percentileNum(hRuns, 60) / Math.max(tightCapH, 1);
    }
  }

  let fontFamily = serifFeats.family;
  if (defaultFontFamily && (text.trim().length < 16 || serifFeats.stemCount < 5)) {
    if (fontFamily !== defaultFontFamily && serifFeats.flare < 1.35) {
      fontFamily = defaultFontFamily;
    }
  }

  const pxPerPt = Math.max(0.5, pageW / pageWPt);
  const capFactor = fontFamily === "Arial" ? 0.735 : 0.695;
  const rawPt = (tightCapH / pxPerPt) / capFactor;
  const fontSize = quantizeFontSize(rawPt);
  const bold = massRatio >= 0.128 || (massRatio >= 0.122 && hrunRatio >= 0.172);

  // Underline detection in bottom 15% of crop
  let underline = false;
  if (cw >= 30 && ch >= 14) {
    const uy0 = Math.floor(ch * 0.85);
    let maxFill = 0;
    for (let y = uy0; y < ch; y++) {
      let rowInk = 0;
      for (let x = 0; x < cw; x++) if (fgMask[y * cw + x]) rowInk++;
      maxFill = Math.max(maxFill, rowInk / cw);
    }
    underline = maxFill >= 0.82;
  }

  const contW = containerW > 0 ? containerW : pageW;
  const leftGap = Math.max(0, bbox.x - containerX);
  const rightGap = Math.max(0, containerX + contW - (bbox.x + bbox.w));
  const lineCenter = bbox.x + bbox.w / 2 - containerX;

  let align: TextStyle["align"] = "left";
  if (bbox.w / contW >= 0.86 && leftGap < contW * 0.08 && rightGap < contW * 0.08 && text.length > 45) {
    align = "justify";
  } else if (Math.abs(lineCenter - contW / 2) <= contW * 0.055 && leftGap > contW * 0.08 && rightGap > contW * 0.08) {
    align = "center";
  } else if (rightGap < contW * 0.09 && leftGap > contW * 0.25) {
    align = "right";
  }

  return {
    style: {
      font_family: fontFamily,
      font_size: fontSize,
      bold,
      italic: feats.isItalic,
      underline,
      color,
      align,
    },
    capHeightPx: tightCapH,
    massRatio,
    hrunRatio,
    serifFlare: serifFeats.flare,
    narrowStemCount: serifFeats.stemCount,
  };
}

interface RawWord {
  text: string;
  bbox: BoundingBox;
  conf: number;
}

interface LineSeg {
  text: string;
  words: RawWord[];
  bbox: BoundingBox;
  conf: number;
}

function isAllCapsTitle(text: string): boolean {
  const alphas = text.match(/\p{L}/gu) || [];
  if (alphas.length < 4) return false;
  const uppers = alphas.filter((c) => c === c.toUpperCase() && c !== c.toLowerCase()).length;
  return uppers / alphas.length >= 0.85;
}

const STRUCT_START_RE = /^\s*(?:[-•+*▪–—]|\d+[.)]|\(\d+\)|[A-Za-z][.)]|Chú\s+ý\s*:|Lưu\s+ý\s*:|Ghi\s+chú\s*:|Kính\s+gửi\b|CỘNG\s+HÒA\b|Độc\s+lập\b)/i;
const KEY_VAL_LINE_RE = /^[^:\n]{2,42}:\s+\S/;

function joinWrappedLines(lines: LineSeg[]): string {
  if (lines.length === 0) return "";
  let out = lines[0].text.trim();
  for (let i = 1; i < lines.length; i++) {
    const nxt = lines[i].text.trim();
    if (!nxt) continue;
    if (out.length >= 2 && out.endsWith("-") && /[a-zà-ỹ]$/.test(out.slice(-2, -1)) && /^[a-zà-ỹ]/.test(nxt)) {
      out = out.slice(0, -1) + nxt;
    } else {
      out = `${out} ${nxt}`;
    }
  }
  return out;
}

interface ProseEntry {
  ln: LineSeg;
  st: TextStyle;
  runs: TextRun[];
}

function shouldMergeProse(
  group: ProseEntry[],
  curr: ProseEntry,
  bodyLeftX: number,
  bodyRightX: number,
  bodyW: number,
  medianVGap: number
): boolean {
  const prev = group[group.length - 1];
  const pSt = prev.st;
  const cSt = curr.st;

  if (pSt.align === "center" || pSt.align === "right" || cSt.align === "center" || cSt.align === "right") return false;
  if ((pSt.font_size >= 14 && pSt.bold) || pSt.font_size >= 16) return false;
  if ((cSt.font_size >= 14 && cSt.bold) || cSt.font_size >= 16) return false;
  if (prev.runs.length > 1 || curr.runs.length > 1) return false;

  if (
    pSt.font_family !== cSt.font_family ||
    Math.abs(pSt.font_size - cSt.font_size) > 1 ||
    pSt.bold !== cSt.bold ||
    pSt.italic !== cSt.italic ||
    pSt.color !== cSt.color
  ) {
    return false;
  }

  const ptTxt = prev.ln.text.trim();
  const ctTxt = curr.ln.text.trim();
  if (!ptTxt || !ctTxt) return false;
  if (isAllCapsTitle(ptTxt) || isAllCapsTitle(ctTxt)) return false;
  if (STRUCT_START_RE.test(ctTxt) || STRUCT_START_RE.test(ptTxt)) return false;
  if (KEY_VAL_LINE_RE.test(ctTxt)) return false;
  if (KEY_VAL_LINE_RE.test(ptTxt) && (prev.ln.bbox.w < bodyW * 0.78 || ptTxt.includes(".."))) return false;

  const vgap = curr.ln.bbox.y - (prev.ln.bbox.y + prev.ln.bbox.h);
  if (vgap < -prev.ln.bbox.h * 0.35 || vgap > Math.max(16, prev.ln.bbox.h * 0.95)) return false;
  if (medianVGap > 2 && vgap > medianVGap * 1.48 + 4) return false;

  const refLeft =
    group.length >= 2 ? medianNum(group.slice(1).map((g) => g.ln.bbox.x)) : bodyLeftX;
  if (curr.ln.bbox.x - refLeft >= Math.max(12, prev.ln.bbox.h * 0.65)) return false;

  const firstW = curr.ln.words[0]?.bbox.w ?? Math.max(24, prev.ln.bbox.h * 2);
  const spaceRem = bodyRightX - (prev.ln.bbox.x + prev.ln.bbox.w);
  const maxRem = Math.max(firstW * 1.35 + prev.ln.bbox.h * 1.1, bodyW * 0.14);
  if (spaceRem > maxRem) return false;

  return true;
}

function flushProseGroup(
  group: ProseEntry[],
  bodyLeftX: number,
  bodyRightX: number,
  bodyW: number,
  contentX: number,
  pxPerPt: number
): DocumentBlock {
  if (group.length === 1) {
    const { ln, st, runs } = group[0];
    const isHeading =
      (st.font_size >= 14 && st.bold) ||
      st.font_size >= 16 ||
      (st.align === "center" && st.bold && ln.text.trim().length <= 65);
    const indentPx = Math.max(0, ln.bbox.x - contentX);
    let firstInd = 0;
    let leftInd = 0;
    if ((st.align === "left" || st.align === "justify") && indentPx > 14) {
      if (ln.text.trim().length > 38 && indentPx <= pxPerPt * 48 && bodyLeftX - contentX < 14) {
        firstInd = Math.round((indentPx / pxPerPt) * 10) / 10;
      } else {
        leftInd = Math.round((indentPx / pxPerPt) * 10) / 10;
      }
    }
    return {
      id: `blk_${Math.random().toString(36).slice(2, 10)}`,
      type: isHeading ? "heading" : "paragraph",
      bbox: ln.bbox,
      text: ln.text,
      runs,
      style: st,
      space_before_pt: 0,
      space_after_pt: isHeading ? 5 : 3.5,
      line_spacing: 1.15,
      indent_left_pt: leftInd,
      first_line_indent_pt: firstInd,
      line_color: "#222222",
      line_thickness_pt: 1,
      width_ratio: 1,
      columns: [],
      col_widths_ratio: [],
    };
  }

  const lns = group.map((g) => g.ln);
  const bx1 = Math.min(...lns.map((l) => l.bbox.x));
  const by1 = Math.min(...lns.map((l) => l.bbox.y));
  const bx2 = Math.max(...lns.map((l) => l.bbox.x + l.bbox.w));
  const by2 = Math.max(...lns.map((l) => l.bbox.y + l.bbox.h));
  const bbox: BoundingBox = { x: bx1, y: by1, w: bx2 - bx1, h: by2 - by1 };

  const contLefts = lns.slice(1).map((l) => l.bbox.x);
  const paraLeft = contLefts.length ? medianNum(contLefts) : lns[0].bbox.x;
  const leftInd = paraLeft - contentX >= 12 ? Math.max(0, Math.round(((paraLeft - contentX) / pxPerPt) * 10) / 10) : 0;
  const firstPx = lns[0].bbox.x - paraLeft;
  const firstInd = firstPx >= Math.max(10, lns[0].bbox.h * 0.55) ? Math.round((firstPx / pxPerPt) * 10) / 10 : 0;

  const nonFinal = lns.slice(0, -1);
  const flushRightHits = nonFinal.filter((l) => Math.abs(l.bbox.x + l.bbox.w - bodyRightX) <= Math.max(24, bodyW * 0.055)).length;
  const hasFullWidth = nonFinal.some((l) => l.bbox.x + l.bbox.w - paraLeft >= bodyW * 0.84);
  const alignVal: TextStyle["align"] =
    hasFullWidth && flushRightHits >= Math.max(1, nonFinal.length * 0.5) ? "justify" : "left";

  const baseSt: TextStyle = { ...group[0].st, align: alignVal };
  const mergedText = joinWrappedLines(lns);
  const avgConf = Math.round((lns.reduce((s, l) => s + l.conf, 0) / lns.length) * 10) / 10;

  const ySteps: number[] = [];
  for (let k = 0; k < lns.length - 1; k++) {
    if (lns[k + 1].bbox.y > lns[k].bbox.y) ySteps.push(lns[k + 1].bbox.y - lns[k].bbox.y);
  }
  let lineSp = 1.15;
  if (ySteps.length > 0) {
    const medStep = medianNum(ySteps);
    const emPx = Math.max(8, baseSt.font_size * pxPerPt * 1.16);
    lineSp = Math.round(Math.max(1.05, Math.min(1.38, medStep / emPx)) * 100) / 100;
  }

  return {
    id: `blk_${Math.random().toString(36).slice(2, 10)}`,
    type: "paragraph",
    bbox,
    text: mergedText,
    runs: [{ text: mergedText, style: baseSt, bbox, confidence: avgConf }],
    style: baseSt,
    space_before_pt: 0,
    space_after_pt: 4.5,
    line_spacing: lineSp,
    indent_left_pt: leftInd,
    first_line_indent_pt: firstInd,
    line_color: "#222222",
    line_thickness_pt: 1,
    width_ratio: 1,
    columns: [],
    col_widths_ratio: [],
  };
}

function buildInlineRuns(
  ln: LineSeg,
  lineStyle: TextStyle,
  data: Uint8ClampedArray,
  w: number,
  h: number,
  pageWPt: number,
  containerX: number,
  containerW: number
): TextRun[] {
  const text = ln.text;
  if (!text.includes(":") || ln.words.length < 2) {
    return [{ text, style: lineStyle, bbox: ln.bbox, confidence: ln.conf }];
  }
  const colonWordIdx = ln.words.findIndex((wd, idx) => wd.text.endsWith(":") && idx < ln.words.length - 1);
  if (colonWordIdx < 0) {
    return [{ text, style: lineStyle, bbox: ln.bbox, confidence: ln.conf }];
  }

  const leftWords = ln.words.slice(0, colonWordIdx + 1);
  const rightWords = ln.words.slice(colonWordIdx + 1);
  let leftTxt = leftWords.map((x) => x.text).join(" ");
  let rightTxt = rightWords.map((x) => x.text).join(" ");
  if (!leftTxt || !rightTxt) return [{ text, style: lineStyle, bbox: ln.bbox, confidence: ln.conf }];

  const cIdx = text.indexOf(":");
  if (cIdx > 0) {
    const pL = text.slice(0, cIdx).trim();
    const pR = text.slice(cIdx + 1).trim();
    if (pL && pR) {
      leftTxt = `${pL}:`;
      rightTxt = pR;
    }
  }

  const makeBox = (arr: RawWord[]): BoundingBox => {
    const bx1 = Math.min(...arr.map((a) => a.bbox.x));
    const by1 = Math.min(...arr.map((a) => a.bbox.y));
    const bx2 = Math.max(...arr.map((a) => a.bbox.x + a.bbox.w));
    const by2 = Math.max(...arr.map((a) => a.bbox.y + a.bbox.h));
    return { x: bx1, y: by1, w: bx2 - bx1, h: by2 - by1 };
  };

  const leftBox = makeBox(leftWords);
  const rightBox = makeBox(rightWords);
  const leftMet = analyzeCropStyleDetailed(data, w, h, leftBox, w, pageWPt, containerX, containerW, leftTxt, lineStyle.font_family);
  const rightMet = analyzeCropStyleDetailed(data, w, h, rightBox, w, pageWPt, containerX, containerW, rightTxt, lineStyle.font_family);

  const lStyle: TextStyle = {
    ...leftMet.style,
    font_family: lineStyle.font_family,
    align: lineStyle.align,
    font_size: lineStyle.font_size,
  };
  const rStyle: TextStyle = {
    ...rightMet.style,
    font_family: lineStyle.font_family,
    align: lineStyle.align,
    font_size: lineStyle.font_size,
  };

  return [
    {
      text: leftTxt,
      style: lStyle,
      bbox: leftBox,
      confidence: Math.round((leftWords.reduce((s, x) => s + x.conf, 0) / leftWords.length) * 10) / 10,
    },
    {
      text: rightTxt,
      style: rStyle,
      bbox: rightBox,
      confidence: Math.round((rightWords.reduce((s, x) => s + x.conf, 0) / rightWords.length) * 10) / 10,
    },
  ];
}

export async function analyzeImageInBrowser(
  file: File,
  options: AnalyzeOptions = {}
): Promise<DocumentLayout> {
  const { displayCanvas, ocrCanvas, skewDeg, shadowRemoved, perspectiveCorrected } = await prepareCanvases(
    file,
    options
  );
  const w = displayCanvas.width;
  const h = displayCanvas.height;
  const ctx = displayCanvas.getContext("2d", { willReadFrequently: true })!;
  const imgData = ctx.getImageData(0, 0, w, h);
  const data = imgData.data;

  const isLandscape = w > h * 1.15;
  const pageWPt = isLandscape ? 841.89 : 595.28;
  const pageHPt = isLandscape ? 595.28 : 841.89;
  const pxPerPt = w / pageWPt;

  // 1. Structural detection (tables with col/row merges, dividers, colored logos/stamps)
  const { tables: detTables, dividers, visualRegions } = detectLayoutInCanvas(displayCanvas, data, w, h);

  // 2. Mask tables and run sharpened 300-DPI full-page OCR
  const pageCanvas = document.createElement("canvas");
  pageCanvas.width = w;
  pageCanvas.height = h;
  const pCtx = pageCanvas.getContext("2d")!;
  pCtx.drawImage(ocrCanvas, 0, 0);
  pCtx.fillStyle = "#FFFFFF";
  for (const t of detTables) {
    pCtx.fillRect(t.bbox.x - 2, t.bbox.y - 2, t.bbox.w + 4, t.bbox.h + 4);
  }

  const worker = await getTesseractWorker(options.lang || "vie+eng");
  await worker.setParameters({ tessedit_pageseg_mode: PSM.AUTO, user_defined_dpi: "300" });
  const pageRes = await worker.recognize(pageCanvas, {}, { blocks: true });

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

  // Group into line segments
  words.sort((a, b) => a.bbox.y + a.bbox.h / 2 - (b.bbox.y + b.bbox.h / 2) || a.bbox.x - b.bbox.x);
  const rowBuckets: RawWord[][] = [];
  for (const wd of words) {
    const midY = wd.bbox.y + wd.bbox.h / 2;
    let placed = false;
    for (let i = rowBuckets.length - 1; i >= Math.max(0, rowBuckets.length - 5); i--) {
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

  const lineSegs: LineSeg[] = [];
  const lineCropCanvas = document.createElement("canvas");
  const lcCtx = lineCropCanvas.getContext("2d")!;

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
      let rawText = seg.map((s) => s.text).join(" ");
      let conf = seg.reduce((s, x) => s + x.conf, 0) / seg.length;

      // Focused single-line re-OCR on headings / short titles or <94% confidence lines
      const isShort = rawText.trim().length <= 45;
      if ((conf < 94 || (isShort && conf < 97)) && x2 - x1 >= 12 && y2 - y1 >= 8) {
        const px1 = Math.max(0, x1 - 12);
        const py1 = Math.max(0, y1 - 8);
        const px2 = Math.min(w, x2 + 12);
        const py2 = Math.min(h, y2 + 8);
        const cw = px2 - px1;
        const ch = py2 - py1;
        const pad = 16;
        const sc = ch < 75 ? 2.2 : 1.5;
        lineCropCanvas.width = Math.round(cw * sc + pad * 2);
        lineCropCanvas.height = Math.round(ch * sc + pad * 2);
        lcCtx.fillStyle = "#FFFFFF";
        lcCtx.fillRect(0, 0, lineCropCanvas.width, lineCropCanvas.height);
        lcCtx.imageSmoothingEnabled = true;
        lcCtx.imageSmoothingQuality = "high";
        lcCtx.drawImage(ocrCanvas, px1, py1, cw, ch, pad, pad, cw * sc, ch * sc);
        await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_LINE, user_defined_dpi: "300" });
        const reRes = await worker.recognize(lineCropCanvas);
        const reTxt = (reRes.data.text || "").trim().replace(/\n+/g, " ");
        const reConf = reRes.data.confidence || 0;
        if (reTxt && reConf > conf + 1.2) {
          rawText = reTxt;
          conf = reConf;
        }
      }

      lineSegs.push({
        text: postprocessVietnameseLine(rawText),
        words: seg,
        bbox: { x: x1, y: y1, w: x2 - x1, h: y2 - y1 },
        conf,
      });
    }
  }

  const allBoxes = [...lineSegs.map((l) => l.bbox), ...detTables.map((t) => t.bbox)];
  const contentX1 = allBoxes.length ? Math.min(...allBoxes.map((b) => b.x)) : Math.round(w * 0.07);
  const contentY1 = allBoxes.length ? Math.min(...allBoxes.map((b) => b.y)) : Math.round(h * 0.06);
  const contentX2 = allBoxes.length ? Math.max(...allBoxes.map((b) => b.x + b.w)) : Math.round(w * 0.93);
  const contentY2 = allBoxes.length ? Math.max(...allBoxes.map((b) => b.y + b.h)) : Math.round(h * 0.94);
  const contentW = Math.max(100, contentX2 - contentX1);

  // 3. Typography analysis + document-wide body baseline stabilization
  const initialMetrics: { ln: LineSeg; m: DetailedCropMetrics }[] = [];
  const familyVotes = new Map<string, number>();
  let timesProseLines = 0;
  const allConfs: number[] = [];

  for (const ln of lineSegs) {
    const m = analyzeCropStyleDetailed(data, w, h, ln.bbox, w, pageWPt, contentX1, contentW, ln.text);
    initialMetrics.push({ ln, m });
    const txtS = ln.text.trim();
    if (txtS.length >= 8) {
      familyVotes.set(m.style.font_family, (familyVotes.get(m.style.font_family) || 0) + txtS.length);
      const alphaC = (txtS.match(/\p{L}/gu) || []).length;
      const digitC = (txtS.match(/\d/g) || []).length;
      if (m.style.font_family === "Times New Roman" && !m.style.italic && txtS.length >= 45 && alphaC > digitC * 3) {
        timesProseLines++;
      }
    }
    allConfs.push(ln.conf);
  }

  let dominantFamily = "Times New Roman";
  let bestVotes = 0;
  let totalVotes = 0;
  familyVotes.forEach((v, k) => {
    totalVotes += v;
    if (v > bestVotes) {
      bestVotes = v;
      dominantFamily = k;
    }
  });
  const timesRatio = totalVotes > 0 ? (familyVotes.get("Times New Roman") || 0) / totalVotes : 0;
  if (dominantFamily === "Arial" && timesRatio >= 0.36 && timesProseLines >= 3) {
    dominantFamily = "Times New Roman";
  }
  const domRatio = totalVotes > 0 ? (familyVotes.get(dominantFamily) || 0) / totalVotes : 1;

  const bodyCandidates = initialMetrics.filter(
    ({ ln, m }) => ln.text.trim().length >= 14 && m.style.align !== "center" && !isAllCapsTitle(ln.text)
  );
  const domCapFactor = dominantFamily === "Arial" ? 0.735 : 0.695;
  let bodyCapH = 0;
  let bodyPt = 12;
  let bodyStrokeMed = 0.105;
  let bodyRawPxMed = 2.0;

  if (bodyCandidates.length > 0) {
    const weightedCaps: number[] = [];
    for (const { ln, m } of bodyCandidates) {
      const rep = Math.max(1, Math.floor(ln.text.length / 15));
      for (let r = 0; r < rep; r++) weightedCaps.push(m.capHeightPx);
    }
    bodyCapH = medianNum(weightedCaps);
    bodyPt = quantizeFontSize((bodyCapH / pxPerPt) / domCapFactor);
    const clusterStrokes = bodyCandidates
      .filter(({ m }) => Math.abs(m.capHeightPx - bodyCapH) <= bodyCapH * 0.18)
      .map(({ m }) => m.massRatio * (m.capHeightPx / Math.max(bodyCapH, 1)));
    bodyStrokeMed = clusterStrokes.length ? medianNum(clusterStrokes) : 0.105;
    bodyRawPxMed = medianNum(bodyCandidates.map(({ m }) => m.massRatio * m.capHeightPx));
  }

  const stabilized: ProseEntry[] = initialMetrics.map(({ ln, m }) => {
    const st: TextStyle = { ...m.style };
    const txtS = ln.text.trim();
    const isShortOrTitle = txtS.length < 28 || m.narrowStemCount < 8 || isAllCapsTitle(ln.text);
    if (st.font_family !== dominantFamily && st.font_family !== "Courier New" && isShortOrTitle) {
      if (dominantFamily === "Times New Roman") {
        if (txtS.length < 22 || domRatio >= 0.65 || timesProseLines >= 2 || isAllCapsTitle(ln.text)) {
          st.font_family = "Times New Roman";
        }
      } else if (m.serifFlare < 1.42 || m.narrowStemCount < 12) {
        st.font_family = dominantFamily;
      }
    }

    const hasUpper = /\p{Lu}/u.test(ln.text);
    const rawStrokePx = m.massRatio * m.capHeightPx;
    const isLowercaseWrap =
      !hasUpper &&
      bodyCapH > 0 &&
      m.capHeightPx >= 0.58 * bodyCapH &&
      m.capHeightPx <= 1.18 * bodyCapH &&
      rawStrokePx <= bodyRawPxMed * 1.24 &&
      st.align !== "center";

    if ((bodyCapH > 0 && Math.abs(m.capHeightPx - bodyCapH) <= bodyCapH * 0.18) || isLowercaseWrap) {
      st.font_size = bodyPt;
      if ((st.align === "left" || st.align === "justify") && st.font_family !== "Courier New") {
        st.font_family = dominantFamily;
      }
      const normMass = rawStrokePx / Math.max(bodyCapH, 1);
      const relCut = bodyStrokeMed < 0.12 ? bodyStrokeMed * 1.24 : 0.128;
      const boldCut = Math.max(0.128, relCut);
      st.bold = normMass >= boldCut || (normMass >= boldCut - 0.006 && m.hrunRatio >= 0.172);
    } else if (st.align === "center" && isAllCapsTitle(ln.text)) {
      if (m.massRatio >= Math.max(0.124, bodyStrokeMed * 1.15) || st.font_size >= bodyPt + 2) {
        st.bold = true;
      }
    }

    const runs = buildInlineRuns(ln, st, data, w, h, pageWPt, contentX1, contentW);
    return { ln, st, runs };
  });

  // 4. Pair 2-column horizontal rows + merge multi-line prose paragraphs cleanly
  const visualRows: ProseEntry[][] = [];
  for (const item of stabilized) {
    const last = visualRows[visualRows.length - 1];
    if (last) {
      const yMin = Math.min(...last.map((x) => x.ln.bbox.y));
      const yMax = Math.max(...last.map((x) => x.ln.bbox.y + x.ln.bbox.h));
      const overlap = Math.min(yMax, item.ln.bbox.y + item.ln.bbox.h) - Math.max(yMin, item.ln.bbox.y);
      if (overlap > Math.min(item.ln.bbox.h, yMax - yMin) * 0.35) {
        last.push(item);
        continue;
      }
    }
    visualRows.push([item]);
  }

  const singleLns = visualRows.filter((r) => r.length === 1 && r[0].ln.text.trim().length >= 12).map((r) => r[0].ln);
  const bodyLeftX = singleLns.length ? percentileNum(singleLns.map((l) => l.bbox.x), 20) : contentX1;
  const bodyRightX = singleLns.length ? percentileNum(singleLns.map((l) => l.bbox.x + l.bbox.w), 85) : contentX1 + contentW;
  const bodyW = Math.max(120, bodyRightX - bodyLeftX);

  const posVGaps: number[] = [];
  for (let k = 0; k < visualRows.length - 1; k++) {
    if (visualRows[k].length === 1 && visualRows[k + 1].length === 1) {
      const g = visualRows[k + 1][0].ln.bbox.y - (visualRows[k][0].ln.bbox.y + visualRows[k][0].ln.bbox.h);
      if (g >= 0 && g <= 40) posVGaps.push(g);
    }
  }
  const medianVGap = posVGaps.length ? medianNum(posVGaps) : 0;

  const blocks: DocumentBlock[] = [];
  const proseBuf: ProseEntry[] = [];
  const flushProse = () => {
    if (proseBuf.length > 0) {
      blocks.push(flushProseGroup(proseBuf, bodyLeftX, bodyRightX, bodyW, contentX1, pxPerPt));
      proseBuf.length = 0;
    }
  };

  let ri = 0;
  while (ri < visualRows.length) {
    const row = [...visualRows[ri]].sort((a, b) => a.ln.bbox.x - b.ln.bbox.x);
    if (row.length === 2) {
      flushProse();
      const leftItems = [row[0]];
      const rightItems = [row[1]];
      const splitX = (row[0].ln.bbox.x + row[0].ln.bbox.w + row[1].ln.bbox.x) / 2;
      let rj = ri + 1;
      while (rj < visualRows.length) {
        const nxt = [...visualRows[rj]].sort((a, b) => a.ln.bbox.x - b.ln.bbox.x);
        const prevBot = Math.max(
          ...leftItems.map((x) => x.ln.bbox.y + x.ln.bbox.h),
          ...rightItems.map((x) => x.ln.bbox.y + x.ln.bbox.h)
        );
        const nxtTop = Math.min(...nxt.map((x) => x.ln.bbox.y));
        if (nxtTop - prevBot > 48) break;
        if (nxt.length === 2 && nxt[0].ln.bbox.x + nxt[0].ln.bbox.w < splitX + 42 && nxt[1].ln.bbox.x > splitX - 42) {
          leftItems.push(nxt[0]);
          rightItems.push(nxt[1]);
          rj++;
        } else if (nxt.length === 1 && nxt[0].ln.bbox.x + nxt[0].ln.bbox.w <= splitX + 20) {
          leftItems.push(nxt[0]);
          rj++;
        } else if (nxt.length === 1 && nxt[0].ln.bbox.x >= splitX - 20) {
          rightItems.push(nxt[0]);
          rj++;
        } else {
          break;
        }
      }
      const leftRatio = Math.max(0.28, Math.min(0.72, (splitX - contentX1) / contentW));
      const colWL = Math.round(contentW * leftRatio);
      const makeColBlocks = (items: ProseEntry[], cx: number, cw: number): DocumentBlock[] =>
        items.map((it) => {
          const lc = it.ln.bbox.x + it.ln.bbox.w / 2 - cx;
          let newAlign: TextStyle["align"] = "left";
          if (Math.abs(lc - cw / 2) < cw * 0.14 && it.ln.bbox.w < cw * 0.88) newAlign = "center";
          else if (cx + cw - (it.ln.bbox.x + it.ln.bbox.w) < cw * 0.12 && it.ln.bbox.x - cx > cw * 0.28) newAlign = "right";
          const adjSt = { ...it.st, align: newAlign };
          const adjRuns = it.runs.map((r) => ({ ...r, style: { ...r.style, align: newAlign } }));
          return {
            id: `blk_${Math.random().toString(36).slice(2, 10)}`,
            type: "paragraph",
            bbox: it.ln.bbox,
            text: it.ln.text,
            runs: adjRuns,
            style: adjSt,
            space_before_pt: 0,
            space_after_pt: 2,
            line_spacing: 1.15,
            indent_left_pt: 0,
            first_line_indent_pt: 0,
            line_color: "#222222",
            line_thickness_pt: 1,
            width_ratio: 0.2,
            columns: [],
            col_widths_ratio: [],
          };
        });

      const allL = [...leftItems, ...rightItems];
      const bx1 = Math.min(...allL.map((x) => x.ln.bbox.x));
      const by1 = Math.min(...allL.map((x) => x.ln.bbox.y));
      const bx2 = Math.max(...allL.map((x) => x.ln.bbox.x + x.ln.bbox.w));
      const by2 = Math.max(...allL.map((x) => x.ln.bbox.y + x.ln.bbox.h));

      blocks.push({
        id: `col_${Math.random().toString(36).slice(2, 10)}`,
        type: "columns",
        bbox: { x: bx1, y: by1, w: bx2 - bx1, h: by2 - by1 },
        text: "",
        runs: [],
        style: {
          font_family: dominantFamily,
          font_size: 11,
          bold: false,
          italic: false,
          underline: false,
          color: "#111111",
          align: "left",
        },
        space_before_pt: 2,
        space_after_pt: 4,
        line_spacing: 1.15,
        indent_left_pt: 0,
        first_line_indent_pt: 0,
        line_color: "#222222",
        line_thickness_pt: 1,
        width_ratio: 1,
        columns: [
          makeColBlocks(leftItems, contentX1, colWL),
          makeColBlocks(rightItems, contentX1 + colWL, contentW - colWL),
        ],
        col_widths_ratio: [Number(leftRatio.toFixed(3)), Number((1 - leftRatio).toFixed(3))],
      });
      ri = rj;
      continue;
    }

    if (row.length === 1) {
      const entry = row[0];
      if (proseBuf.length === 0) proseBuf.push(entry);
      else if (shouldMergeProse(proseBuf, entry, bodyLeftX, bodyRightX, bodyW, medianVGap)) proseBuf.push(entry);
      else {
        flushProse();
        proseBuf.push(entry);
      }
      ri++;
      continue;
    }

    flushProse();
    const combinedText = row.map((x) => x.ln.text).join("    ");
    const cbox: BoundingBox = {
      x: Math.min(...row.map((x) => x.ln.bbox.x)),
      y: Math.min(...row.map((x) => x.ln.bbox.y)),
      w: Math.max(...row.map((x) => x.ln.bbox.x + x.ln.bbox.w)) - Math.min(...row.map((x) => x.ln.bbox.x)),
      h: Math.max(...row.map((x) => x.ln.bbox.y + x.ln.bbox.h)) - Math.min(...row.map((x) => x.ln.bbox.y)),
    };
    const st = row[0].st;
    const isHeading = (st.font_size >= 14 && st.bold) || st.font_size >= 16;
    const conf = Math.round((row.reduce((s, x) => s + x.ln.conf, 0) / row.length) * 10) / 10;
    blocks.push({
      id: `blk_${Math.random().toString(36).slice(2, 10)}`,
      type: isHeading ? "heading" : "paragraph",
      bbox: cbox,
      text: combinedText,
      runs: [{ text: combinedText, style: st, bbox: cbox, confidence: conf }],
      style: st,
      space_before_pt: 0,
      space_after_pt: isHeading ? 5 : 3.5,
      line_spacing: 1.15,
      indent_left_pt: 0,
      first_line_indent_pt: 0,
      line_color: "#222222",
      line_thickness_pt: 1,
      width_ratio: 1,
      columns: [],
      col_widths_ratio: [],
    });
    ri++;
  }
  flushProse();

  // 5. OCR every detected table cell (supports colspan + rowspan + dark headers + narrow digits)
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
    const checkMerges = dt.borderStyle === "all";

    for (let r = 0; r < nRows; r++) {
      for (let c = 0; c < nCols; c++) {
        if (visited[r][c]) continue;
        let colspan = 1;
        if (checkMerges) {
          while (c + colspan < nCols && !hasVerticalBorderBetween(data, w, dt.xs[c + colspan], dt.ys[r], dt.ys[r + 1])) {
            colspan++;
          }
        }
        let rowspan = 1;
        if (checkMerges) {
          while (r + rowspan < nRows) {
            let canMerge = true;
            for (let cc = c; cc < c + colspan; cc++) {
              if (
                visited[r + rowspan][cc] ||
                hasHorizontalBorderBetween(data, w, dt.ys[r + rowspan], dt.xs[cc], dt.xs[cc + 1])
              ) {
                canMerge = false;
                break;
              }
            }
            if (canMerge) rowspan++;
            else break;
          }
        }
        for (let rr = r; rr < r + rowspan; rr++) {
          for (let cc = c; cc < c + colspan; cc++) visited[rr][cc] = true;
        }

        const cbox: BoundingBox = {
          x: dt.xs[c],
          y: dt.ys[r],
          w: dt.xs[c + colspan] - dt.xs[c],
          h: dt.ys[r + rowspan] - dt.ys[r],
        };
        const bgHex = sampleCellBgHex(data, w, cbox);
        const pad = 16;
        const inset = Math.min(12, Math.max(7, Math.round(Math.min(cbox.w, cbox.h) * 0.11)));
        const sw = Math.max(4, cbox.w - inset * 2);
        const sh = Math.max(4, cbox.h - inset * 2);
        const scale = sh < 80 || sw < 190 ? 2.2 : 1.5;

        cellCanvas.width = Math.round(sw * scale + pad * 2);
        cellCanvas.height = Math.round(sh * scale + pad * 2);
        cCtx.fillStyle = "#FFFFFF";
        cCtx.fillRect(0, 0, cellCanvas.width, cellCanvas.height);
        cCtx.imageSmoothingEnabled = true;
        cCtx.imageSmoothingQuality = "high";
        // Check if dark cell bg strictly from interior pixels (excluding outer white pad)
        cCtx.drawImage(displayCanvas, cbox.x + inset, cbox.y + inset, sw, sh, pad, pad, sw * scale, sh * scale);
        const dispCell = cCtx.getImageData(0, 0, cellCanvas.width, cellCanvas.height);
        const dd = dispCell.data;
        const cw = cellCanvas.width;
        const ch = cellCanvas.height;
        const sampleLum: number[] = [];
        for (let py = pad + 2; py < ch - pad - 2; py += 3) {
          for (let px = pad + 2; px < cw - pad - 2; px += 3) {
            const k = (py * cw + px) * 4;
            sampleLum.push(0.299 * dd[k] + 0.587 * dd[k + 1] + 0.114 * dd[k + 2]);
          }
        }
        const isDarkBg = sampleLum.length > 0 && medianNum(sampleLum) < 135;

        if (isDarkBg) {
          const darkBgLum = percentileNum(sampleLum, 25);
          const inkCut = Math.min(165, Math.max(115, darkBgLum + 58));
          for (let py = pad; py < ch - pad; py++) {
            for (let px = pad; px < cw - pad; px++) {
              const k = (py * cw + px) * 4;
              const lum = 0.299 * dd[k] + 0.587 * dd[k + 1] + 0.114 * dd[k + 2];
              const v = lum >= inkCut ? 0 : 255;
              dd[k] = dd[k + 1] = dd[k + 2] = v;
            }
          }
          cCtx.putImageData(dispCell, 0, 0);
        } else {
          // Use contrast-sharpened ocrCanvas for light cells
          cCtx.drawImage(ocrCanvas, cbox.x + inset, cbox.y + inset, sw, sh, pad, pad, sw * scale, sh * scale);
        }

        await worker.setParameters({
          tessedit_pageseg_mode: isDarkBg || cbox.w < 190 ? PSM.SINGLE_LINE : PSM.SINGLE_BLOCK,
          user_defined_dpi: "300",
        });
        const cRes = await worker.recognize(cellCanvas);
        const rawTxt = (cRes.data.text || "").trim().replace(/\n+/g, "\n");
        const cleanTxt = postprocessTableCell(rawTxt, r === 0);
        const conf = cRes.data.confidence || 90;
        if (cleanTxt) allConfs.push(conf);

        const innerBox: BoundingBox = {
          x: cbox.x + inset,
          y: cbox.y + inset,
          w: sw,
          h: sh,
        };
        const cMet = analyzeCropStyleDetailed(data, w, h, innerBox, w, pageWPt, innerBox.x, innerBox.w, cleanTxt, dominantFamily);
        const cStyle = { ...cMet.style };
        if (r === 0) cStyle.bold = true;

        cells.push({
          row: r,
          col: c,
          rowspan,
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
      border_style: dt.borderStyle,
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
      style: {
        font_family: dominantFamily,
        font_size: 11,
        bold: false,
        italic: false,
        underline: false,
        color: "#111111",
        align: "left",
      },
      space_before_pt: 5,
      space_after_pt: 5,
      line_spacing: 1.15,
      indent_left_pt: 0,
      first_line_indent_pt: 0,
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
      style: {
        font_family: dominantFamily,
        font_size: 11,
        bold: false,
        italic: false,
        underline: false,
        color: "#111111",
        align: "left",
      },
      space_before_pt: 2,
      space_after_pt: 2,
      line_spacing: 1.15,
      indent_left_pt: 0,
      first_line_indent_pt: 0,
      line_color: dv.color,
      line_thickness_pt: 1.2,
      width_ratio: 1,
      columns: [],
      col_widths_ratio: [],
    });
  }

  for (const vr of visualRegions) {
    const vrArea = Math.max(1, vr.bbox.w * vr.bbox.h);
    const overlapsOcrText = lineSegs.some((ln) => {
      const ix1 = Math.max(vr.bbox.x, ln.bbox.x);
      const iy1 = Math.max(vr.bbox.y, ln.bbox.y);
      const ix2 = Math.min(vr.bbox.x + vr.bbox.w, ln.bbox.x + ln.bbox.w);
      const iy2 = Math.min(vr.bbox.y + vr.bbox.h, ln.bbox.y + ln.bbox.h);
      if (ix2 <= ix1 || iy2 <= iy1) return false;
      const interArea = (ix2 - ix1) * (iy2 - iy1);
      return interArea / vrArea >= (vr.label === "stamp" ? 0.55 : 0.16);
    });
    if (overlapsOcrText) continue;
    const cxRatio = (vr.bbox.x + vr.bbox.w / 2 - contentX1) / Math.max(contentW, 1);
    const alignHint: TextStyle["align"] = cxRatio >= 0.35 && cxRatio <= 0.65 ? "center" : cxRatio > 0.65 ? "right" : "left";
    blocks.push({
      id: `img_${Math.random().toString(36).slice(2, 10)}`,
      type: "image_region",
      bbox: vr.bbox,
      text: "",
      runs: [],
      style: {
        font_family: dominantFamily,
        font_size: 11,
        bold: false,
        italic: false,
        underline: false,
        color: "#111111",
        align: alignHint,
      },
      space_before_pt: 3,
      space_after_pt: 3,
      line_spacing: 1.15,
      indent_left_pt: 0,
      first_line_indent_pt: 0,
      image_base64: vr.dataUrl,
      region_label: vr.label,
      line_color: "#222222",
      line_thickness_pt: 1,
      width_ratio: Math.round((vr.bbox.w / Math.max(contentW, 1)) * 1000) / 1000,
      columns: [],
      col_widths_ratio: [],
    });
  }

  blocks.sort((a, b) => a.bbox.y - b.bbox.y || a.bbox.x - b.bbox.x);
  for (let i = 1; i < blocks.length; i++) {
    const gap = blocks[i].bbox.y - (blocks[i - 1].bbox.y + blocks[i - 1].bbox.h);
    if (gap > 6) blocks[i].space_before_pt = Math.min(22, Math.round(((gap / pxPerPt) * 0.55) * 10) / 10);
  }

  // Gentle vertical fit calibration
  const marginTopPt = Math.max(18, Math.min(85, Math.round((contentY1 / pxPerPt) * 10) / 10));
  const marginBotPt = Math.max(18, Math.min(85, Math.round(((h - contentY2) / pxPerPt) * 10) / 10));
  let estHeightPt = marginTopPt + marginBotPt;
  for (const b of blocks) {
    estHeightPt += b.space_before_pt + b.space_after_pt;
    if (b.type === "table" && b.table) estHeightPt += b.table.row_heights_pt.reduce((a, x) => a + x, 0);
    else if (b.type === "columns") estHeightPt += Math.max(...b.columns.map((c) => c.length), 1) * 16;
    else estHeightPt += Math.max(14, Math.round((b.bbox.h / pxPerPt) * 10) / 10);
  }
  if (estHeightPt > pageHPt * 0.96) {
    const squeeze = Math.max(0.75, (pageHPt * 0.92) / estHeightPt);
    for (const b of blocks) {
      b.space_before_pt = Math.round(b.space_before_pt * squeeze * 10) / 10;
      b.space_after_pt = Math.round(b.space_after_pt * squeeze * 10) / 10;
      b.line_spacing = Math.round(Math.max(1.02, (b.line_spacing || 1.15) * squeeze) * 100) / 100;
    }
  }

  const avgConf = allConfs.length ? Math.round((allConfs.reduce((a, b) => a + b, 0) / allConfs.length) * 10) / 10 : 88;
  const fidelityScore = Math.min(
    99.6,
    Math.round((avgConf * 0.4 + 58 + (mathChecks.length && mathChecks.every((m) => m.status === "verified") ? 2 : 0)) * 10) / 10
  );

  const rawLines: string[] = [];
  const fontsSet = new Set<string>();
  blocks.forEach((b) => {
    if (b.text) {
      rawLines.push(b.text);
      fontsSet.add(b.style.font_family);
    }
    b.columns.forEach((col) =>
      col.forEach((cb) => {
        if (cb.text) {
          rawLines.push(cb.text);
          fontsSet.add(cb.style.font_family);
        }
      })
    );
    if (b.table) {
      for (let r = 0; r < b.table.rows; r++) {
        const rowTxt = b.table.cells.filter((c) => c.row === r).map((c) => c.text.replace(/\n/g, " ")).join(" | ");
        if (rowTxt.trim()) rawLines.push(rowTxt);
      }
      b.table.cells.forEach((c) => c.text && fontsSet.add(c.style.font_family));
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
      margin_top_pt: marginTopPt,
      margin_bottom_pt: marginBotPt,
      margin_left_pt: Math.max(18, Math.min(85, Math.round((contentX1 / pxPerPt) * 10) / 10)),
      margin_right_pt: Math.max(18, Math.min(85, Math.round(((w - contentX2) / pxPerPt) * 10) / 10)),
      skew_angle_deg: skewDeg,
    },
    blocks,
    extracted_fields: [],
    extracted_tables: [],
    math_checks: mathChecks,
    raw_text: rawLines.join("\n"),
    avg_confidence: avgConf,
    fidelity_score: fidelityScore,
    detected_fonts: fontsSet.size ? Array.from(fontsSet) : [dominantFamily],
    processed_image_base64: displayCanvas.toDataURL("image/png"),
    stats: {
      paragraphs: blocks.filter((b) => b.type === "paragraph" || b.type === "heading").length,
      tables: detTables.length,
      columns_zones: blocks.filter((b) => b.type === "columns").length,
      visual_regions: blocks.filter((b) => b.type === "image_region").length,
      skew_corrected_deg: skewDeg,
      shadow_removed: shadowRemoved,
      perspective_corrected: perspectiveCorrected,
    },
  };

  layout.extracted_fields = extractStructuredFieldsFromLayout(layout);
  layout.extracted_tables = extractStructuredTablesFromLayout(layout);
  return layout;
}
