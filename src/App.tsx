import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Clock, Trash2, X } from "lucide-react";
import { TopBar, type AppMode } from "./components/TopBar";
import { UploadDropzone } from "./components/UploadDropzone";
import { ImageOverlayViewer } from "./components/ImageOverlayViewer";
import { DocumentPaperPreview } from "./components/DocumentPaperPreview";
import { StyleInspector } from "./components/StyleInspector";
import { TemplateAutoFillView } from "./components/TemplateAutoFillView";
import {
  analyzeImageFile,
  exportClonedDocument,
  fetchEngineHealth,
  loadSampleImageFile,
} from "./services/api";
import type {
  DocumentLayout,
  EngineHealth,
  HistoryItem,
  SelectionTarget,
  TextStyle,
} from "./types/document";

const HISTORY_STORAGE_KEY = "docclone_recent_history_v1";

function loadSavedHistory(): HistoryItem[] {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export default function App() {
  const [mode, setMode] = useState<AppMode>("clone");
  const [health, setHealth] = useState<EngineHealth | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);

  // Clone Mode State
  const [sourceFile, setSourceFile] = useState<File | null>(null);
  const [rotateDeg, setRotateDeg] = useState<number>(0);
  const [layout, setLayout] = useState<DocumentLayout | null>(null);
  const [selection, setSelection] = useState<SelectionTarget>(null);
  const [lang, setLang] = useState<string>("vie+eng");
  const [autoDeskew, setAutoDeskew] = useState<boolean>(true);
  const [removeShadow, setRemoveShadow] = useState<boolean>(true);
  const [autoPerspective, setAutoPerspective] = useState<boolean>(false);
  const [includeVisualRegions, setIncludeVisualRegions] = useState<boolean>(true);
  const [detectFormulas, setDetectFormulas] = useState<boolean>(true);

  // History Drawer
  const [history, setHistory] = useState<HistoryItem[]>(() => loadSavedHistory());
  const [showHistory, setShowHistory] = useState<boolean>(false);

  // Shared UI Feedback State
  const [busyMessage, setBusyMessage] = useState<string | null>(null);
  const [exporting, setExporting] = useState<boolean>(false);
  const [toast, setToast] = useState<{ text: string; type: "info" | "success" | "error" } | null>(null);

  const showToast = useCallback((text: string, type: "info" | "success" | "error" = "info") => {
    setToast({ text, type });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4500);
    return () => clearTimeout(t);
  }, [toast]);

  const pushHistory = useCallback((doc: DocumentLayout) => {
    const compact: DocumentLayout = {
      ...doc,
      processed_image_base64: doc.processed_image_base64?.slice(0, 350000) || null,
    };
    const item: HistoryItem = {
      id: doc.doc_id,
      savedAt: new Date().toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" }),
      layout: compact,
    };
    setHistory((prev) => {
      const next = [item, ...prev.filter((h) => h.id !== item.id)].slice(0, 8);
      try {
        localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore quota exceeded
      }
      return next;
    });
  }, []);

  useEffect(() => {
    let active = true;
    const check = async () => {
      try {
        const res = await fetchEngineHealth();
        if (active) {
          setHealth(res);
          setHealthError(null);
        }
      } catch (err) {
        if (active) {
          setHealthError(err instanceof Error ? err.message : "Engine chưa chạy");
        }
      }
    };
    check();
    const timer = setInterval(check, 6000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  const handleAnalyzeFile = useCallback(
    async (file: File, nextRotateDeg = 0) => {
      setSourceFile(file);
      setRotateDeg(nextRotateDeg);
      setBusyMessage(`Đang phân tích OpenCV & OCR tiếng Việt cho ${file.name}...`);
      try {
        const result = await analyzeImageFile(file, {
          lang,
          autoDeskew,
          removeShadow,
          autoPerspective,
          rotateDeg: nextRotateDeg,
        });
        setLayout(result);
        setSelection(null);
        pushHistory(result);
        showToast(
          `Đã tái tạo ${result.filename} · Độ chuẩn ${result.fidelity_score}% · ${result.stats.tables ?? 0} bảng`,
          "success"
        );
      } catch (err) {
        console.error("[DocClone] handleAnalyzeFile error:", err);
        const msg =
          err instanceof Error && err.message
            ? err.message
            : typeof err === "string" && err
              ? err
              : err && typeof err === "object" && "message" in err && (err as { message?: unknown }).message
                ? String((err as { message?: unknown }).message)
                : `Lỗi phân tích ảnh (${String(err)})`;
        showToast(msg, "error");
      } finally {
        setBusyMessage(null);
      }
    },
    [lang, autoDeskew, removeShadow, autoPerspective, pushHistory, showToast]
  );

  // Support Ctrl+V pasting screenshots directly into Clone Mode
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (mode !== "clone") return;
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            handleAnalyzeFile(new File([file], "anh_dan_clipboard.png", { type: file.type }), 0);
          }
          break;
        }
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [mode, handleAnalyzeFile]);

  const handleRunSample = async (sample: "invoice" | "leave_form") => {
    setBusyMessage("Đang tạo ảnh mẫu tiếng Việt & chạy OpenCV OCR...");
    try {
      const file = await loadSampleImageFile(sample);
      await handleAnalyzeFile(file, 0);
    } catch (err) {
      console.error("[DocClone] handleRunSample error:", err);
      const msg =
        err instanceof Error && err.message
          ? err.message
          : typeof err === "string" && err
            ? err
            : `Không thể chạy ảnh mẫu (${String(err)})`;
      showToast(msg, "error");
      setBusyMessage(null);
    }
  };

  const handleRotateReanalyze = () => {
    if (!sourceFile) return;
    const nextDeg = (rotateDeg + 90) % 360;
    handleAnalyzeFile(sourceFile, nextDeg);
  };

  const updateBlockText = (blockId: string, text: string) => {
    setLayout((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        blocks: prev.blocks.map((b) =>
          b.id === blockId
            ? {
                ...b,
                text,
                runs: b.runs.length > 0 ? [{ ...b.runs[0], text, style: b.style }] : [],
              }
            : b
        ),
      };
    });
  };

  const updateColumnItemText = (blockId: string, colIndex: number, itemId: string, text: string) => {
    setLayout((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        blocks: prev.blocks.map((b) => {
          if (b.id !== blockId) return b;
          return {
            ...b,
            columns: b.columns.map((col, cIdx) =>
              cIdx === colIndex
                ? col.map((item) =>
                    item.id === itemId
                      ? { ...item, text, runs: item.runs.length > 0 ? [{ ...item.runs[0], text, style: item.style }] : [] }
                      : item
                  )
                : col
            ),
          };
        }),
      };
    });
  };

  const updateCellText = (blockId: string, row: number, col: number, text: string) => {
    setLayout((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        blocks: prev.blocks.map((b) => {
          if (b.id !== blockId || !b.table) return b;
          const exists = b.table.cells.some((c) => c.row === row && c.col === col);
          const nextCells = exists
            ? b.table.cells.map((c) =>
                c.row === row && c.col === col ? { ...c, text, runs: [] } : c
              )
            : [
                ...b.table.cells,
                {
                  row,
                  col,
                  rowspan: 1,
                  colspan: 1,
                  text,
                  runs: [],
                  style: {
                    font_family: prev.detected_fonts[0] || "Times New Roman",
                    font_size: 11,
                    bold: false,
                    italic: false,
                    underline: false,
                    color: "#111111",
                    align: "left" as const,
                  },
                  bg_color: null,
                  border_color: b.table.border_color,
                  border_width: 0.75,
                  valign: "middle" as const,
                },
              ];
          return { ...b, table: { ...b.table, cells: nextCells } };
        }),
      };
    });
  };

  const deleteBlock = (blockId: string) => {
    setLayout((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        blocks: prev.blocks.filter((b) => b.id !== blockId),
      };
    });
  };

  const { selectedStyle, selectedCellBg } = useMemo(() => {
    if (!layout || !selection) return { selectedStyle: null, selectedCellBg: null };
    const blk = layout.blocks.find((b) => b.id === selection.blockId);
    if (!blk) return { selectedStyle: null, selectedCellBg: null };

    if (selection.kind === "block") {
      return { selectedStyle: blk.style, selectedCellBg: null };
    }
    if (selection.kind === "column-item") {
      const item = blk.columns[selection.colIndex]?.find((i) => i.id === selection.itemId);
      return { selectedStyle: item?.style ?? null, selectedCellBg: null };
    }
    if (selection.kind === "table-cell" && blk.table) {
      const cell = blk.table.cells.find((c) => c.row === selection.row && c.col === selection.col);
      return { selectedStyle: cell?.style ?? null, selectedCellBg: cell?.bg_color ?? null };
    }
    return { selectedStyle: null, selectedCellBg: null };
  }, [layout, selection]);

  const updateSelectedStyle = (patch: Partial<TextStyle>) => {
    if (!selection) return;
    setLayout((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        blocks: prev.blocks.map((b) => {
          if (b.id !== selection.blockId) return b;
          if (selection.kind === "block") {
            const nextStyle = { ...b.style, ...patch };
            return {
              ...b,
              style: nextStyle,
              runs: b.runs.map((r) => ({ ...r, style: { ...r.style, ...patch } })),
            };
          }
          if (selection.kind === "column-item") {
            return {
              ...b,
              columns: b.columns.map((col, cIdx) =>
                cIdx === selection.colIndex
                  ? col.map((item) =>
                      item.id === selection.itemId
                        ? {
                            ...item,
                            style: { ...item.style, ...patch },
                            runs: item.runs.map((r) => ({ ...r, style: { ...r.style, ...patch } })),
                          }
                        : item
                    )
                  : col
              ),
            };
          }
          if (selection.kind === "table-cell" && b.table) {
            return {
              ...b,
              table: {
                ...b.table,
                cells: b.table.cells.map((c) =>
                  c.row === selection.row && c.col === selection.col
                    ? {
                        ...c,
                        style: { ...c.style, ...patch },
                        runs: c.runs.map((r) => ({ ...r, style: { ...r.style, ...patch } })),
                      }
                    : c
                ),
              },
            };
          }
          return b;
        }),
      };
    });
  };

  const updateSelectedCellBg = (hex: string | null) => {
    if (!selection || selection.kind !== "table-cell") return;
    setLayout((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        blocks: prev.blocks.map((b) => {
          if (b.id !== selection.blockId || !b.table) return b;
          return {
            ...b,
            table: {
              ...b.table,
              cells: b.table.cells.map((c) =>
                c.row === selection.row && c.col === selection.col ? { ...c, bg_color: hex } : c
              ),
            },
          };
        }),
      };
    });
  };

  const applyGlobalFont = (fontFamily: string) => {
    setLayout((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        detected_fonts: [fontFamily],
        blocks: prev.blocks.map((b) => ({
          ...b,
          style: { ...b.style, font_family: fontFamily },
          runs: b.runs.map((r) => ({ ...r, style: { ...r.style, font_family: fontFamily } })),
          columns: b.columns.map((col) =>
            col.map((item) => ({
              ...item,
              style: { ...item.style, font_family: fontFamily },
              runs: item.runs.map((r) => ({ ...r, style: { ...r.style, font_family: fontFamily } })),
            }))
          ),
          table: b.table
            ? {
                ...b.table,
                cells: b.table.cells.map((c) => ({
                  ...c,
                  style: { ...c.style, font_family: fontFamily },
                  runs: c.runs.map((r) => ({ ...r, style: { ...r.style, font_family: fontFamily } })),
                })),
              }
            : b.table,
        })),
      };
    });
    showToast(`Đã đồng bộ font ${fontFamily} cho toàn tài liệu.`, "success");
  };

  const handleExportClone = async (format: "docx" | "xlsx" | "html" | "json") => {
    if (!layout) return;
    setExporting(true);
    setBusyMessage(`Đang tạo file ${format.toUpperCase()} chuẩn form & kiểu chữ...`);
    try {
      const res = await exportClonedDocument(layout, format, {
        includeVisualRegions,
        detectFormulas,
        outputFilename: layout.filename,
      });
      showToast(
        res.savedPath
          ? `Đã lưu file tại: ${res.savedPath}`
          : `Đã tải xuống file: ${res.filename}`,
        "success"
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Lỗi xuất file.", "error");
    } finally {
      setExporting(false);
      setBusyMessage(null);
    }
  };

  return (
    <div className="app-shell">
      <TopBar
        mode={mode}
        onChangeMode={setMode}
        health={health}
        healthError={healthError}
        hasActiveDoc={Boolean(layout)}
        onResetDoc={() => {
          setLayout(null);
          setSourceFile(null);
          setSelection(null);
        }}
        historyCount={history.length}
        onToggleHistory={() => setShowHistory((v) => !v)}
      />

      <main className="main-area">
        {mode === "clone" ? (
          !layout ? (
            <UploadDropzone
              lang={lang}
              autoDeskew={autoDeskew}
              removeShadow={removeShadow}
              autoPerspective={autoPerspective}
              onChangeLang={setLang}
              onChangeAutoDeskew={setAutoDeskew}
              onChangeRemoveShadow={setRemoveShadow}
              onChangeAutoPerspective={setAutoPerspective}
              onSelectFile={(f) => handleAnalyzeFile(f, 0)}
              onRunSample={handleRunSample}
              disabled={Boolean(busyMessage)}
            />
          ) : (
            <div className="studio-workspace">
              <ImageOverlayViewer
                layout={layout}
                selection={selection}
                onSelect={setSelection}
                canReanalyze={Boolean(sourceFile)}
                onRotateReanalyze={handleRotateReanalyze}
              />
              <DocumentPaperPreview
                layout={layout}
                selection={selection}
                onSelect={setSelection}
                onUpdateBlockText={updateBlockText}
                onUpdateColumnItemText={updateColumnItemText}
                onUpdateCellText={updateCellText}
                onDeleteBlock={deleteBlock}
              />
              <StyleInspector
                layout={layout}
                selection={selection}
                selectedStyle={selectedStyle}
                selectedCellBg={selectedCellBg}
                isTableCell={selection?.kind === "table-cell"}
                onUpdateStyle={updateSelectedStyle}
                onUpdateCellBg={updateSelectedCellBg}
                onApplyGlobalFont={applyGlobalFont}
                includeVisualRegions={includeVisualRegions}
                detectFormulas={detectFormulas}
                onChangeIncludeVisualRegions={setIncludeVisualRegions}
                onChangeDetectFormulas={setDetectFormulas}
                onExport={handleExportClone}
                exporting={exporting}
              />
            </div>
          )
        ) : (
          <TemplateAutoFillView
            lang={lang}
            autoDeskew={autoDeskew}
            activeCloneLayout={layout}
            onBusy={setBusyMessage}
            onToast={showToast}
          />
        )}
      </main>

      {showHistory && (
        <aside className="history-drawer" aria-label="Lịch sử tài liệu đã quét">
          <div className="pane-header">
            <span className="pane-title">
              <Clock size={14} />
              Tài liệu đã quét gần đây
            </span>
            <button type="button" className="btn btn-icon" onClick={() => setShowHistory(false)}>
              <X size={14} />
            </button>
          </div>
          <div style={{ padding: 12, overflowY: "auto", flex: 1, display: "flex", flexDirection: "column", gap: 8 }}>
            {history.length === 0 ? (
              <div className="empty-hint">Chưa có tài liệu nào trong lịch sử phiên làm việc.</div>
            ) : (
              history.map((h) => (
                <div
                  key={h.id}
                  className="file-pill"
                  style={{ cursor: "pointer" }}
                  onClick={() => {
                    setLayout(h.layout);
                    setSourceFile(null);
                    setSelection(null);
                    setMode("clone");
                    setShowHistory(false);
                    showToast(`Đã mở lại ${h.layout.filename}`, "info");
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div className="file-pill-name">{h.layout.filename}</div>
                    <div style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                      {h.savedAt} · Chuẩn {h.layout.fidelity_score ?? h.layout.avg_confidence}% ·{" "}
                      {h.layout.stats.tables ?? 0} bảng
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-icon"
                    title="Xóa khỏi lịch sử"
                    onClick={(e) => {
                      e.stopPropagation();
                      setHistory((prev) => {
                        const next = prev.filter((x) => x.id !== h.id);
                        localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(next));
                        return next;
                      });
                    }}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ))
            )}
          </div>
        </aside>
      )}

      {busyMessage && (
        <div className="loading-backdrop" role="status" aria-live="polite">
          <div className="loading-box">
            <div className="spinner" />
            <div style={{ fontWeight: 600, fontSize: 14 }}>{busyMessage}</div>
            <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>
              100% xử lý cục bộ bằng OpenCV &amp; Tesseract — không gửi dữ liệu lên mạng
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className={`toast-banner ${toast.type}`} role="status">
          {toast.text}
        </div>
      )}
    </div>
  );
}
