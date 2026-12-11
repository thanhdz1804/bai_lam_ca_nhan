import ExcelJS from "exceljs";
import JSZip from "jszip";
import type { FieldMapping, TemplateInspectResponse, TemplateSlot } from "../types/document";
import { normalizeVi } from "./viTextUtils";

const PLACEHOLDER_RE = /\{\{\s*([^{}]+?)\s*\}\}|\[\[\s*([^\[\]]+?)\s*\]\]/g;
const INLINE_DOTTED_RE = /([A-Za-zÀ-Ỹà-ỹ0-9][^:.\n]{1,42}?)\s*:\s*([._…\-–]{3,})/g;
const TRAILING_COLON_RE = /^([A-Za-zÀ-Ỹà-ỹ][^:\n]{1,48}?)\s*:\s*$/;
const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

interface StoredTemplate {
  bytes: ArrayBuffer;
  filename: string;
  fileType: "docx" | "xlsx";
}

const BROWSER_TEMPLATE_STORE = new Map<string, StoredTemplate>();

function isSttLabel(lbl: string): boolean {
  return ["stt", "tt", "so tt", "no", "so thu tu"].includes(normalizeVi(lbl));
}

function colNumberToLetter(col: number): string {
  let s = "";
  let x = col;
  while (x > 0) {
    const r = (x - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    x = Math.floor((x - 1) / 26);
  }
  return s;
}

function colLetterToNumber(col: string): number {
  let num = 0;
  for (const ch of col.toUpperCase()) {
    num = num * 26 + (ch.charCodeAt(0) - 64);
  }
  return num;
}

function getParagraphText(pEl: Element): string {
  const ts = Array.from(pEl.getElementsByTagNameNS(W_NS, "t"));
  return ts.map((t) => t.textContent || "").join("");
}

function getDirectCells(rowEl: Element): Element[] {
  return Array.from(rowEl.children).filter((el) => el.localName === "tc");
}

function getDirectRows(tblEl: Element): Element[] {
  return Array.from(tblEl.children).filter((el) => el.localName === "tr");
}

function getCellText(tcEl: Element): string {
  const ps = Array.from(tcEl.getElementsByTagNameNS(W_NS, "p"));
  return ps.map(getParagraphText).join("\n");
}

function parseExcelCellValue(val: string): { value: number | string; numFmt?: string } {
  const raw = val.trim();
  if (!raw) return { value: raw };
  if (raw.startsWith("0") && raw.length > 1 && !raw.startsWith("0.") && !raw.startsWith("0,")) {
    return { value: raw };
  }
  if (/^[1-9]\d{0,2}(?:\.\d{3})+$/.test(raw)) {
    return { value: Number(raw.replace(/\./g, "")), numFmt: "#,##0" };
  }
  if (/^[1-9]\d{0,2}(?:,\d{3})+$/.test(raw)) {
    return { value: Number(raw.replace(/,/g, "")), numFmt: "#,##0" };
  }
  if (/^[1-9]\d{0,7}$/.test(raw)) {
    return { value: Number(raw), numFmt: "#,##0" };
  }
  return { value: raw };
}

async function inspectDocxBrowser(buf: ArrayBuffer, filename: string, templateId: string): Promise<TemplateInspectResponse> {
  const zip = await JSZip.loadAsync(buf);
  const xmlStr = await zip.file("word/document.xml")?.async("string");
  if (!xmlStr) throw new Error("Tệp .docx không hợp lệ (thiếu document.xml).");

  const doc = new DOMParser().parseFromString(xmlStr, "application/xml");
  const body = doc.getElementsByTagNameNS(W_NS, "body")[0];
  const slots: TemplateSlot[] = [];
  const seen = new Set<string>();
  const previewLines: string[] = [];

  const addSlot = (
    label: string,
    placeholder: string,
    locType: TemplateSlot["location_type"],
    context: string,
    extra: Partial<TemplateSlot> = {}
  ) => {
    const key = `${locType}:${placeholder}`;
    if (seen.has(key)) return;
    seen.add(key);
    slots.push({
      id: `slot_${Math.random().toString(36).slice(2, 10)}`,
      label: label.trim(),
      normalized_label: normalizeVi(label),
      placeholder,
      location_type: locType,
      sample_context: context.slice(0, 90),
      ...extra,
    });
  };

  const scanPara = (text: string, pIdx: number, prefix = "") => {
    const s = text.trim();
    if (!s) return;
    if (previewLines.length < 40) previewLines.push(s);

    for (const m of s.matchAll(PLACEHOLDER_RE)) {
      const inner = (m[1] || m[2] || "").trim();
      addSlot(inner.replace(/[_-]/g, " "), m[0], "docx_placeholder", s);
    }

    let foundDotted = false;
    for (const dm of s.matchAll(INLINE_DOTTED_RE)) {
      foundDotted = true;
      let lbl = dm[1].trim();
      if (lbl.length > 36 && lbl.includes(",")) lbl = lbl.split(",").pop()!.trim();
      addSlot(lbl, `DOTLINE::${prefix}${pIdx}::${lbl}`, "docx_dotted_line", s, { row_index: pIdx });
    }

    if (!foundDotted && !PLACEHOLDER_RE.test(s)) {
      PLACEHOLDER_RE.lastIndex = 0;
      const tm = s.match(TRAILING_COLON_RE);
      if (tm) {
        const lbl = tm[1].trim();
        addSlot(lbl, `BLANKCOLON::${prefix}${pIdx}::${lbl}`, "docx_blank_colon", s, { row_index: pIdx });
      }
    }
    PLACEHOLDER_RE.lastIndex = 0;
  };

  if (body) {
    const topParas = Array.from(body.children).filter((el) => el.localName === "p");
    topParas.forEach((p, idx) => scanPara(getParagraphText(p), idx));

    const tables = Array.from(body.children).filter((el) => el.localName === "tbl");
    tables.forEach((tbl, tIdx) => {
      const rows = getDirectRows(tbl);
      if (rows.length >= 1) {
        const firstCells = getDirectCells(rows[0]);
        if (firstCells.length >= 3) {
          const shortHeaders = firstCells
            .map((c, cIdx) => ({ cIdx, txt: getCellText(c).trim() }))
            .filter((x) => x.txt && x.txt.length <= 32 && !x.txt.endsWith(":") && !/\{\{|\[\[/.test(x.txt));
          if (shortHeaders.length >= 3) {
            for (const h of shortHeaders) {
              if (isSttLabel(h.txt)) continue;
              addSlot(h.txt, `DOCXTBLCOL::${tIdx}:${h.cIdx}`, "docx_table_column", `Bảng Word ${tIdx + 1} · Cột ${h.cIdx + 1}`, {
                row_index: 0,
                table_index: tIdx,
                col_index: h.cIdx,
              });
            }
          }
        }
      }

      rows.forEach((row, rIdx) => {
        const cells = getDirectCells(row);
        cells.forEach((cell, cIdx) => {
          const ps = Array.from(cell.getElementsByTagNameNS(W_NS, "p"));
          ps.forEach((p, cpIdx) => scanPara(getParagraphText(p), cpIdx, `T${tIdx}R${rIdx}C${cIdx}_`));
          if (cIdx + 1 < cells.length) {
            const lbl = getCellText(cell).replace(/^[\s:\n\t]+|[\s:\n\t]+$/g, "");
            const nxt = getCellText(cells[cIdx + 1]).trim();
            if (lbl && lbl.length <= 45 && (!nxt || /^[._…\-\s]+$/.test(nxt)) && !/\{\{|\[\[/.test(lbl)) {
              if (rIdx > 0 || cells.length === 2) {
                addSlot(lbl, `TBLCELL::${tIdx}:${rIdx}:${cIdx + 1}`, "docx_table_cell", `Bảng ${tIdx + 1} · Dòng ${rIdx + 1}`, {
                  row_index: rIdx,
                  table_index: tIdx,
                  col_index: cIdx + 1,
                });
              }
            }
          }
        });
      });
    });
  }

  return {
    template_id: templateId,
    filename,
    file_type: "docx",
    slots,
    preview_lines: previewLines,
    sheet_names: [],
    existing_data_rows: 0,
  };
}

function findNextEmptyExcelRow(ws: ExcelJS.Worksheet, headerRow: number, colIndices: number[]): number {
  let r = headerRow + 1;
  const maxScan = Math.max(ws.rowCount + 1, headerRow + 1);
  while (r <= maxScan) {
    const empty = colIndices.every((c) => {
      const v = ws.getCell(r, c).value;
      return v === null || v === undefined || String(v).trim() === "";
    });
    if (empty) return r;
    r++;
  }
  return r;
}

async function inspectXlsxBrowser(buf: ArrayBuffer, filename: string, templateId: string): Promise<TemplateInspectResponse> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  const slots: TemplateSlot[] = [];
  const seen = new Set<string>();
  const previewLines: string[] = [];
  let nextAppendRow: number | null = null;
  let existingDataRows = 0;

  wb.eachSheet((ws) => {
    const maxR = Math.min(Math.max(ws.rowCount, 25), 120);
    const maxC = Math.min(Math.max(ws.columnCount, 12), 30);
    let headerFound = false;

    for (let r = 1; r <= maxR; r++) {
      const rowVals: unknown[] = [];
      for (let c = 1; c <= maxC; c++) {
        rowVals.push(ws.getCell(r, c).value);
      }
      const nonEmpty = rowVals
        .map((v) => (v === null || v === undefined ? "" : String(v).trim()))
        .filter(Boolean);
      if (nonEmpty.length && previewLines.length < 40) {
        previewLines.push(`[${ws.name} R${r}] ${nonEmpty.slice(0, 8).join(" | ")}`);
      }

      // 1. {{tag}} placeholders
      for (let c = 1; c <= maxC; c++) {
        const val = rowVals[c - 1];
        if (typeof val !== "string") continue;
        for (const m of val.matchAll(PLACEHOLDER_RE)) {
          const inner = (m[1] || m[2] || "").trim();
          const ref = `${colNumberToLetter(c)}${r}`;
          const sig = `xlsx_ph:${ws.name}:${ref}:${m[0]}`;
          if (!seen.has(sig)) {
            seen.add(sig);
            slots.push({
              id: `slot_${Math.random().toString(36).slice(2, 10)}`,
              label: inner.replace(/[_-]/g, " "),
              normalized_label: normalizeVi(inner.replace(/[_-]/g, " ")),
              placeholder: m[0],
              location_type: "xlsx_placeholder",
              sample_context: `${ws.name}!${ref}`,
              sheet_name: ws.name,
              cell_ref: ref,
              col_letter: colNumberToLetter(c),
              row_index: r,
            });
          }
        }
      }

      // 2. Label: followed by empty adjacent cell
      for (let c = 1; c < maxC; c++) {
        const val = rowVals[c - 1];
        const nxt = rowVals[c];
        if (typeof val === "string" && val.trim().endsWith(":") && (nxt === null || nxt === undefined || String(nxt).trim() === "")) {
          const lbl = val.trim().replace(/:+$/, "").trim();
          if (lbl.length >= 2 && lbl.length <= 45) {
            const ref = `${colNumberToLetter(c + 1)}${r}`;
            const sig = `xlsx_kv:${ws.name}:${ref}`;
            if (!seen.has(sig)) {
              seen.add(sig);
              slots.push({
                id: `slot_${Math.random().toString(36).slice(2, 10)}`,
                label: lbl,
                normalized_label: normalizeVi(lbl),
                placeholder: `${ws.name}!${ref}`,
                location_type: "xlsx_key_cell",
                sample_context: `${ws.name}!${ref}`,
                sheet_name: ws.name,
                cell_ref: ref,
                col_letter: colNumberToLetter(c + 1),
                row_index: r,
              });
            }
          }
        }
      }

      // 3. Header row detection
      if (!headerFound && nonEmpty.length >= 3) {
        const headerCells: { c: number; label: string }[] = [];
        for (let c = 1; c <= maxC; c++) {
          const val = rowVals[c - 1];
          if (typeof val === "string") {
            const t = val.trim();
            if (t.length >= 1 && t.length <= 36 && !t.endsWith(":") && !/\{\{|\[\[/.test(t)) {
              headerCells.push({ c, label: t });
            }
          }
        }
        if (headerCells.length >= 3) {
          headerFound = true;
          const colIndices = headerCells.map((h) => h.c);
          const nextR = findNextEmptyExcelRow(ws, r, colIndices);
          if (nextAppendRow === null) {
            nextAppendRow = nextR;
            existingDataRows = Math.max(0, nextR - r - 1);
          }
          for (const hc of headerCells) {
            if (isSttLabel(hc.label)) continue;
            const colL = colNumberToLetter(hc.c);
            const sig = `xlsx_col:${ws.name}:${colL}:${r}`;
            if (!seen.has(sig)) {
              seen.add(sig);
              slots.push({
                id: `slot_${Math.random().toString(36).slice(2, 10)}`,
                label: hc.label,
                normalized_label: normalizeVi(hc.label),
                placeholder: `${ws.name}!COL:${colL}@${r}`,
                location_type: "xlsx_table_column",
                sample_context: `Cột ${colL} (${hc.label}) · Ghi tiếp dòng ${nextR}`,
                sheet_name: ws.name,
                col_letter: colL,
                row_index: r,
                col_index: hc.c,
              });
            }
          }
        }
      }
    }
  });

  return {
    template_id: templateId,
    filename,
    file_type: "xlsx",
    slots,
    preview_lines: previewLines,
    sheet_names: wb.worksheets.map((s) => s.name),
    next_append_row: nextAppendRow,
    existing_data_rows: existingDataRows,
  };
}

export async function inspectTemplateInBrowser(file: File): Promise<TemplateInspectResponse> {
  const buf = await file.arrayBuffer();
  return inspectTemplateBytesInBrowser(buf, file.name);
}

export async function inspectTemplateBytesInBrowser(
  buf: ArrayBuffer,
  filename: string
): Promise<TemplateInspectResponse> {
  const ext = filename.toLowerCase().split(".").pop() || "";
  const tid = `tpl_${Math.random().toString(36).slice(2, 12)}`;
  if (ext === "docx") {
    const info = await inspectDocxBrowser(buf, filename, tid);
    BROWSER_TEMPLATE_STORE.set(tid, { bytes: buf, filename, fileType: "docx" });
    return info;
  }
  if (ext === "xlsx" || ext === "xlsm") {
    const info = await inspectXlsxBrowser(buf, filename, tid);
    BROWSER_TEMPLATE_STORE.set(tid, { bytes: buf, filename, fileType: "xlsx" });
    return info;
  }
  throw new Error("Chỉ hỗ trợ file Word (.docx) hoặc Excel (.xlsx).");
}

function replaceTextInWordParagraphXml(pEl: Element, matcher: (full: string) => { start: number; end: number; replacement: string } | null): boolean {
  const tEls = Array.from(pEl.getElementsByTagNameNS(W_NS, "t"));
  if (tEls.length === 0) return false;
  const full = tEls.map((t) => t.textContent || "").join("");
  const match = matcher(full);
  if (!match) return false;

  let pos = 0;
  let wrote = false;
  for (const tEl of tEls) {
    const txt = tEl.textContent || "";
    const rStart = pos;
    const rEnd = pos + txt.length;
    pos = rEnd;
    if (rEnd <= match.start || rStart >= match.end) continue;
    const localA = Math.max(0, match.start - rStart);
    const localB = Math.min(txt.length, match.end - rStart);
    if (!wrote) {
      tEl.textContent = txt.slice(0, localA) + match.replacement + txt.slice(localB);
      tEl.setAttribute("xml:space", "preserve");
      wrote = true;
    } else {
      tEl.textContent = txt.slice(0, localA) + txt.slice(localB);
    }
  }
  return wrote;
}

async function fillDocxInBrowser(
  buf: ArrayBuffer,
  mappings: FieldMapping[],
  batchRows: Record<string, string>[]
): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(buf);
  const xmlStr = await zip.file("word/document.xml")?.async("string");
  if (!xmlStr) throw new Error("Tệp .docx không hợp lệ.");

  const doc = new DOMParser().parseFromString(xmlStr, "application/xml");
  const allParas = Array.from(doc.getElementsByTagNameNS(W_NS, "p"));

  const phs = mappings.filter((m) => m.location_type === "docx_placeholder" && m.value);
  const dots = mappings.filter((m) => m.location_type === "docx_dotted_line" && m.value);
  const colons = mappings.filter((m) => m.location_type === "docx_blank_colon" && m.value);
  const cells = mappings.filter((m) => m.location_type === "docx_table_cell" && m.value);
  const tblCols = mappings.filter((m) => m.location_type === "docx_table_column");

  for (const p of allParas) {
    for (const m of phs) {
      replaceTextInWordParagraphXml(p, (full) => {
        const idx = full.indexOf(m.placeholder);
        return idx >= 0 ? { start: idx, end: idx + m.placeholder.length, replacement: m.value } : null;
      });
    }
    for (const m of dots) {
      const lbl = m.placeholder.split("::").pop() || "";
      const escaped = lbl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(`(${escaped}\\s*:\\s*)([._…\\-–]{3,})`);
      replaceTextInWordParagraphXml(p, (full) => {
        const match = full.match(re);
        if (!match || match.index === undefined) return null;
        const start = match.index + match[1].length;
        return { start, end: start + match[2].length, replacement: m.value };
      });
    }
    for (const m of colons) {
      const lbl = m.placeholder.split("::").pop() || "";
      replaceTextInWordParagraphXml(p, (full) => {
        const tm = full.trim().match(TRAILING_COLON_RE);
        if (!tm || tm[1].trim() !== lbl) return null;
        const cIdx = full.lastIndexOf(":");
        return cIdx >= 0 ? { start: cIdx + 1, end: full.length, replacement: ` ${m.value}` } : null;
      });
    }
  }

  const body = doc.getElementsByTagNameNS(W_NS, "body")[0];
  const tables = body ? Array.from(body.children).filter((el) => el.localName === "tbl") : [];

  for (const m of cells) {
    const parts = m.placeholder.replace("TBLCELL::", "").split(":").map(Number);
    if (parts.length !== 3) continue;
    const [tIdx, rIdx, cIdx] = parts;
    const tbl = tables[tIdx];
    if (!tbl) continue;
    const row = getDirectRows(tbl)[rIdx];
    const cell = row ? getDirectCells(row)[cIdx] : undefined;
    const p = cell?.getElementsByTagNameNS(W_NS, "p")[0];
    if (p) {
      const t = p.getElementsByTagNameNS(W_NS, "t")[0];
      if (t) t.textContent = m.value;
      else {
        const rEl = doc.createElementNS(W_NS, "w:r");
        const tEl = doc.createElementNS(W_NS, "w:t");
        tEl.textContent = m.value;
        rEl.appendChild(tEl);
        p.appendChild(rEl);
      }
    }
  }

  // Append matched table rows to Word tables
  if (tblCols.length > 0) {
    const byTbl = new Map<number, FieldMapping[]>();
    tblCols.forEach((cm) => {
      const ti = cm.table_index ?? 0;
      if (!byTbl.has(ti)) byTbl.set(ti, []);
      byTbl.get(ti)!.push(cm);
    });

    byTbl.forEach((colsList, tIdx) => {
      const tbl = tables[tIdx];
      if (!tbl) return;
      const rows = getDirectRows(tbl);
      if (rows.length === 0) return;

      const rowsToWrite =
        batchRows.length > 0
          ? batchRows
          : colsList.some((c) => c.value)
          ? [Object.fromEntries(colsList.map((c) => [c.slot_id, c.value]))]
          : [];
      if (rowsToWrite.length === 0) return;

      const headerCells = getDirectCells(rows[0]);
      const sttIdx = headerCells.findIndex((c) => isSttLabel(getCellText(c).trim()));
      const templateRow = rows[rows.length - 1];
      const existingData = Math.max(0, rows.length - 1);

      rowsToWrite.forEach((rowObj, rOff) => {
        const clonedRow = templateRow.cloneNode(true) as Element;
        const dstCells = getDirectCells(clonedRow);
        dstCells.forEach((dc) => {
          const ts = Array.from(dc.getElementsByTagNameNS(W_NS, "t"));
          ts.forEach((t, idx) => (t.textContent = idx === 0 ? "" : ""));
        });

        const setCellTxt = (cIdx: number, val: string) => {
          const dc = dstCells[cIdx];
          if (!dc) return;
          const p = dc.getElementsByTagNameNS(W_NS, "p")[0];
          if (!p) return;
          const t = p.getElementsByTagNameNS(W_NS, "t")[0];
          if (t) {
            t.textContent = val;
            t.setAttribute("xml:space", "preserve");
          } else {
            const rEl = doc.createElementNS(W_NS, "w:r");
            const tEl = doc.createElementNS(W_NS, "w:t");
            tEl.textContent = val;
            rEl.appendChild(tEl);
            p.appendChild(rEl);
          }
        };

        if (sttIdx >= 0) setCellTxt(sttIdx, String(existingData + rOff + 1));
        colsList.forEach((cm) => {
          if (cm.col_index !== null && cm.col_index !== undefined && rowObj[cm.slot_id]) {
            setCellTxt(cm.col_index, rowObj[cm.slot_id]);
          }
        });
        tbl.appendChild(clonedRow);
      });
    });
  }

  const outXml = new XMLSerializer().serializeToString(doc);
  zip.file("word/document.xml", outXml);
  return zip.generateAsync({ type: "uint8array" });
}

async function fillXlsxInBrowser(
  buf: ArrayBuffer,
  mappings: FieldMapping[],
  batchRows: Record<string, string>[]
): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);

  for (const m of mappings) {
    if (!m.value) continue;
    const ws = m.sheet_name ? wb.getWorksheet(m.sheet_name) : wb.worksheets[0];
    if (!ws) continue;
    if (m.location_type === "xlsx_placeholder" && m.cell_ref) {
      const cell = ws.getCell(m.cell_ref);
      if (typeof cell.value === "string" && cell.value.includes(m.placeholder)) {
        cell.value = cell.value.replace(m.placeholder, m.value);
      } else {
        const parsed = parseExcelCellValue(m.value);
        cell.value = parsed.value;
        if (parsed.numFmt) cell.numFmt = parsed.numFmt;
      }
    } else if (m.location_type === "xlsx_key_cell" && m.cell_ref) {
      const cell = ws.getCell(m.cell_ref);
      const parsed = parseExcelCellValue(m.value);
      cell.value = parsed.value;
      if (parsed.numFmt) cell.numFmt = parsed.numFmt;
    }
  }

  const colMappings = mappings.filter((m) => m.location_type === "xlsx_table_column");
  if (colMappings.length > 0) {
    const bySheet = new Map<string, FieldMapping[]>();
    colMappings.forEach((cm) => {
      const key = `${cm.sheet_name || wb.worksheets[0]?.name}:::${cm.row_index || 1}`;
      if (!bySheet.has(key)) bySheet.set(key, []);
      bySheet.get(key)!.push(cm);
    });

    bySheet.forEach((colsList, key) => {
      const [sname, hrStr] = key.split(":::");
      const headerR = Number(hrStr) || 1;
      const ws = wb.getWorksheet(sname);
      if (!ws) return;

      const colIndices = colsList.filter((c) => c.col_letter).map((c) => colLetterToNumber(c.col_letter!));
      if (colIndices.length === 0) return;

      let sttColIdx: number | null = null;
      for (let ci = 1; ci <= Math.min(ws.columnCount + 1, 30); ci++) {
        const hv = ws.getCell(headerR, ci).value;
        if (typeof hv === "string" && isSttLabel(hv.trim())) {
          sttColIdx = ci;
          break;
        }
      }

      const rowsToWrite =
        batchRows.length > 0
          ? batchRows
          : colsList.some((c) => c.value)
          ? [Object.fromEntries(colsList.map((c) => [c.slot_id, c.value]))]
          : [];
      if (rowsToWrite.length === 0) return;

      const scanCols = sttColIdx && !colIndices.includes(sttColIdx) ? [...colIndices, sttColIdx] : colIndices;
      let targetR = findNextEmptyExcelRow(ws, headerR, scanCols);
      const styleTemplateR = targetR > headerR + 1 ? targetR - 1 : headerR;

      let nextStt = 1;
      if (sttColIdx && targetR > headerR + 1) {
        const prevVal = Number(ws.getCell(targetR - 1, sttColIdx).value);
        nextStt = Number.isFinite(prevVal) && prevVal > 0 ? prevVal + 1 : targetR - headerR;
      }

      for (const rowObj of rowsToWrite) {
        if (sttColIdx !== null) {
          const sttCell = ws.getCell(targetR, sttColIdx);
          sttCell.value = nextStt++;
          const srcStyle = ws.getCell(styleTemplateR, sttColIdx);
          if (styleTemplateR > headerR) sttCell.style = { ...srcStyle.style };
          else if (srcStyle.border) sttCell.border = srcStyle.border;
        }
        for (const cm of colsList) {
          if (!cm.col_letter) continue;
          const ci = colLetterToNumber(cm.col_letter);
          const val = rowObj[cm.slot_id] || "";
          if (!val) continue;
          const dst = ws.getCell(targetR, ci);
          const srcStyle = ws.getCell(styleTemplateR, ci);
          if (styleTemplateR > headerR) dst.style = { ...srcStyle.style };
          else if (srcStyle.border) dst.border = srcStyle.border;

          const parsed = parseExcelCellValue(val);
          dst.value = parsed.value;
          if (parsed.numFmt) dst.numFmt = parsed.numFmt;
        }
        targetR++;
      }
    });
  }

  const outBuf = await wb.xlsx.writeBuffer();
  return new Uint8Array(outBuf);
}

export async function fillTemplateInBrowser(params: {
  templateId: string;
  mappings: FieldMapping[];
  batchRows?: Record<string, string>[];
}): Promise<Uint8Array> {
  const tpl = BROWSER_TEMPLATE_STORE.get(params.templateId);
  if (!tpl) {
    throw new Error("Không tìm thấy file đích trong phiên trình duyệt. Vui lòng chọn lại file.");
  }
  if (tpl.fileType === "docx") {
    return fillDocxInBrowser(tpl.bytes, params.mappings, params.batchRows || []);
  }
  return fillXlsxInBrowser(tpl.bytes, params.mappings, params.batchRows || []);
}
