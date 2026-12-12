import type {
  AnalyzeOptions,
  AutoMatchResponse,
  DocumentLayout,
  EngineHealth,
  ExtractedField,
  ExtractedTable,
  FieldMapping,
  TemplateInspectResponse,
  TemplateSlot,
} from "../types/document";
import { analyzeImageInBrowser } from "../browserEngine/browserVision";
import { generateCloneDocxInBrowser } from "../browserEngine/browserWordGen";
import { generateCloneXlsxInBrowser } from "../browserEngine/browserExcelGen";
import { generateCloneHtmlInBrowser } from "../browserEngine/browserHtmlGen";
import {
  fillTemplateInBrowser,
  inspectTemplateInBrowser,
} from "../browserEngine/browserTemplateFiller";
import {
  generateSampleImageInBrowser,
  generateSampleTemplateInBrowser,
} from "../browserEngine/browserSamples";
import {
  matchFieldsToSlotsLocal,
  matchTableRowsToColumnsLocal,
} from "../browserEngine/viTextUtils";

let cachedBaseUrl: string | null = null;
let detectedMode: "desktop" | "browser" = "browser";

async function getBaseUrl(): Promise<string> {
  if (cachedBaseUrl !== null) return cachedBaseUrl;
  if (window.desktopAPI?.isElectron) {
    cachedBaseUrl = await window.desktopAPI.getEngineUrl();
    return cachedBaseUrl;
  }
  cachedBaseUrl = "";
  return cachedBaseUrl;
}

async function ensureModeDetected(): Promise<"desktop" | "browser"> {
  await fetchEngineHealth();
  return detectedMode;
}

async function parseError(res: Response): Promise<string> {
  try {
    const data = await res.json();
    if (data?.detail) return String(data.detail);
  } catch {
    // ignore
  }
  return `Lỗi máy chủ cục bộ (${res.status})`;
}

export async function fetchEngineHealth(): Promise<EngineHealth> {
  const isElectron = typeof window !== "undefined" && Boolean(window.desktopAPI?.isElectron);
  const port = typeof window !== "undefined" ? window.location.port : "";
  const canHaveBackend = isElectron || port === "5173" || port === "18421";

  if (canHaveBackend) {
    const base = await getBaseUrl();
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 1400);
      const res = await fetch(`${base}/api/health`, { signal: controller.signal });
      clearTimeout(timer);
      if (res.ok) {
        const data: EngineHealth = await res.json();
        if (data.status === "ok") {
          detectedMode = "desktop";
          return { ...data, mode: "desktop" };
        }
      }
    } catch {
      // No backend server -> Zero-Server Browser Mode!
    }
  }

  detectedMode = "browser";
  return {
    status: "ok",
    mode: "browser",
    offline: true,
    opencv_version: "WebCanvas",
    tesseract_version: "Tesseract.js WASM",
    tesseract_languages: ["vie", "eng"],
    vietnamese_ready: true,
  };
}

export async function analyzeImageFile(
  file: File,
  options: AnalyzeOptions = {}
): Promise<DocumentLayout> {
  const mode = await ensureModeDetected();
  if (mode === "browser") {
    return analyzeImageInBrowser(file, options);
  }

  const base = await getBaseUrl();
  const form = new FormData();
  form.append("file", file);
  form.append("lang", options.lang || "vie+eng");
  form.append("auto_deskew", String(options.autoDeskew ?? true));
  form.append("remove_shadow", String(options.removeShadow ?? true));
  form.append("auto_perspective", String(options.autoPerspective ?? false));
  form.append("rotate_deg", String(options.rotateDeg ?? 0));

  const res = await fetch(`${base}/api/analyze`, {
    method: "POST",
    body: form,
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function loadSampleImageFile(sampleName: "invoice" | "leave_form"): Promise<File> {
  const mode = await ensureModeDetected();
  if (mode === "browser") {
    return generateSampleImageInBrowser(sampleName);
  }

  const base = await getBaseUrl();
  const res = await fetch(`${base}/api/samples/image/${sampleName}`);
  if (!res.ok) throw new Error(await parseError(res));
  const blob = await res.blob();
  const fname = sampleName === "invoice" ? "mau_hoa_don_gtgt.png" : "mau_don_xin_nghi_phep.png";
  return new File([blob], fname, { type: "image/png" });
}

export async function exportClonedDocument(
  layout: DocumentLayout,
  format: "docx" | "xlsx" | "html" | "json",
  options: { includeVisualRegions?: boolean; detectFormulas?: boolean; outputFilename?: string } = {}
): Promise<{ savedPath?: string; filename: string }> {
  const mode = await ensureModeDetected();
  const stem = (options.outputFilename || layout.filename || "tai_lieu").replace(/\.[^.]+$/, "");
  const suffix = format === "json" ? "data" : "cloned";
  const defaultName = `${stem}_${suffix}.${format}`;

  if (mode === "browser") {
    let bytes: Uint8Array;
    if (format === "docx") {
      bytes = await generateCloneDocxInBrowser(layout, options.includeVisualRegions ?? true);
    } else if (format === "xlsx") {
      bytes = await generateCloneXlsxInBrowser(layout, options.detectFormulas ?? true);
    } else if (format === "html") {
      bytes = generateCloneHtmlInBrowser(layout);
    } else {
      const payload = {
        filename: layout.filename,
        avg_confidence: layout.avg_confidence,
        fidelity_score: layout.fidelity_score,
        detected_fonts: layout.detected_fonts,
        extracted_fields: layout.extracted_fields,
        extracted_tables: layout.extracted_tables,
        math_checks: layout.math_checks,
        raw_text: layout.raw_text,
      };
      bytes = new TextEncoder().encode(JSON.stringify(payload, null, 2));
    }
    return saveOrDownloadBytes(bytes.buffer as ArrayBuffer, defaultName, format);
  }

  const base = await getBaseUrl();
  const res = await fetch(`${base}/api/export-clone`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      layout,
      format,
      include_visual_regions: options.includeVisualRegions ?? true,
      detect_formulas: options.detectFormulas ?? true,
      output_filename: options.outputFilename || layout.filename,
    }),
  });
  if (!res.ok) throw new Error(await parseError(res));

  const arrayBuf = await res.arrayBuffer();
  return saveOrDownloadBytes(arrayBuf, defaultName, format);
}

export async function inspectTemplateFile(file: File): Promise<TemplateInspectResponse> {
  const mode = await ensureModeDetected();
  if (mode === "browser") {
    return inspectTemplateInBrowser(file);
  }

  const base = await getBaseUrl();
  const form = new FormData();
  form.append("file", file);
  const res = await fetch(`${base}/api/template/inspect`, {
    method: "POST",
    body: form,
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function loadSampleTemplate(sampleType: "docx" | "xlsx"): Promise<TemplateInspectResponse> {
  const mode = await ensureModeDetected();
  if (mode === "browser") {
    return generateSampleTemplateInBrowser(sampleType);
  }

  const base = await getBaseUrl();
  const res = await fetch(`${base}/api/samples/load-template/${sampleType}`, {
    method: "POST",
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function autoMatchFields(
  fields: ExtractedField[],
  extractedTables: ExtractedTable[],
  slots: TemplateSlot[]
): Promise<AutoMatchResponse> {
  const mode = await ensureModeDetected();
  if (mode === "browser") {
    return {
      mappings: matchFieldsToSlotsLocal(fields, slots),
      table_append_rows: matchTableRowsToColumnsLocal(extractedTables, slots, fields),
    };
  }

  const base = await getBaseUrl();
  const res = await fetch(`${base}/api/template/auto-match`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fields, extracted_tables: extractedTables, slots }),
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function fillAndExportTemplate(params: {
  templateId: string;
  fileType: "docx" | "xlsx";
  templateFilename: string;
  mappings: FieldMapping[];
  batchRows?: Record<string, string>[];
  tableRows?: string[][];
}): Promise<{ savedPath?: string; filename: string }> {
  const mode = await ensureModeDetected();
  const stem = params.templateFilename.replace(/\.[^.]+$/, "");
  const defaultName = `${stem}_filled.${params.fileType}`;

  if (mode === "browser") {
    const bytes = await fillTemplateInBrowser({
      templateId: params.templateId,
      mappings: params.mappings,
      batchRows: params.batchRows,
    });
    return saveOrDownloadBytes(bytes.buffer as ArrayBuffer, defaultName, params.fileType);
  }

  const base = await getBaseUrl();
  const res = await fetch(`${base}/api/template/fill`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      template_id: params.templateId,
      mappings: params.mappings,
      batch_rows: params.batchRows || [],
      table_rows: params.tableRows || [],
      output_filename: params.templateFilename,
    }),
  });
  if (!res.ok) throw new Error(await parseError(res));

  const arrayBuf = await res.arrayBuffer();
  return saveOrDownloadBytes(arrayBuf, defaultName, params.fileType);
}

async function saveOrDownloadBytes(
  arrayBuf: ArrayBuffer,
  defaultName: string,
  ext: "docx" | "xlsx" | "html" | "json"
): Promise<{ savedPath?: string; filename: string }> {
  const bytes = new Uint8Array(arrayBuf);
  const labelMap: Record<typeof ext, string> = {
    docx: "Word Document (*.docx)",
    xlsx: "Excel Workbook (*.xlsx)",
    html: "Web / Print Document (*.html)",
    json: "JSON Data (*.json)",
  };
  const mimeMap: Record<typeof ext, string> = {
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    html: "text/html; charset=utf-8",
    json: "application/json; charset=utf-8",
  };

  if (window.desktopAPI?.isElectron) {
    const result = await window.desktopAPI.saveFile(defaultName, bytes, [
      { name: labelMap[ext], extensions: [ext] },
    ]);
    if (result.canceled) {
      throw new Error("Đã hủy lưu tệp.");
    }
    return { savedPath: result.filePath, filename: defaultName };
  }

  const blob = new Blob([bytes], { type: mimeMap[ext] });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = defaultName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return { filename: defaultName };
}
