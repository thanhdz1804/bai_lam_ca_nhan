import React, { useRef, useState } from "react";
import {
  CheckCircle2,
  Download,
  FileSpreadsheet,
  FileText,
  ImagePlus,
  Plus,
  Sparkles,
  Table2,
  Trash2,
  Upload,
  Wand2,
} from "lucide-react";
import type {
  DocumentLayout,
  ExtractedField,
  FieldMapping,
  TemplateInspectResponse,
  TemplateSlot,
} from "../types/document";
import {
  analyzeImageFile,
  autoMatchFields,
  fillAndExportTemplate,
  inspectTemplateFile,
  loadSampleImageFile,
  loadSampleTemplate,
} from "../services/api";

interface TemplateAutoFillViewProps {
  lang: string;
  autoDeskew: boolean;
  activeCloneLayout: DocumentLayout | null;
  onBusy: (message: string | null) => void;
  onToast: (msg: string, type?: "info" | "success" | "error") => void;
}

interface ScannedSourceItem {
  id: string;
  filename: string;
  layout: DocumentLayout;
  mappings: FieldMapping[];
  tableAppendRows: Record<string, string>[];
}

const LOCATION_LABELS: Record<TemplateSlot["location_type"], string> = {
  docx_placeholder: "Tag {{...}}",
  docx_dotted_line: "Dòng chấm ....",
  docx_blank_colon: "Nhãn trống :",
  docx_table_cell: "Ô bảng Word",
  docx_table_column: "Cột bảng Word",
  xlsx_placeholder: "Tag Excel",
  xlsx_key_cell: "Ô cạnh nhãn",
  xlsx_table_column: "Cột bảng Excel",
};

export const TemplateAutoFillView: React.FC<TemplateAutoFillViewProps> = ({
  lang,
  autoDeskew,
  activeCloneLayout,
  onBusy,
  onToast,
}) => {
  const tplInputRef = useRef<HTMLInputElement | null>(null);
  const imgInputRef = useRef<HTMLInputElement | null>(null);

  const [template, setTemplate] = useState<TemplateInspectResponse | null>(null);
  const [sources, setSources] = useState<ScannedSourceItem[]>([]);
  const [activeSourceIdx, setActiveSourceIdx] = useState<number>(0);

  const activeSource = sources[activeSourceIdx] ?? null;

  const rematchSource = async (
    layout: DocumentLayout,
    tpl: TemplateInspectResponse
  ): Promise<{ mappings: FieldMapping[]; tableAppendRows: Record<string, string>[] }> => {
    const res = await autoMatchFields(
      layout.extracted_fields,
      layout.extracted_tables || [],
      tpl.slots
    );
    return {
      mappings: res.mappings,
      tableAppendRows: res.table_append_rows || [],
    };
  };

  const handleTemplateUpload = async (file: File) => {
    onBusy(`Đang đọc cấu trúc tên trường & cột trong ${file.name}...`);
    try {
      const info = await inspectTemplateFile(file);
      setTemplate(info);

      if (sources.length > 0) {
        const rematched = await Promise.all(
          sources.map(async (src) => {
            const m = await rematchSource(src.layout, info);
            return { ...src, ...m };
          })
        );
        setSources(rematched);
      }
      onToast(
        info.next_append_row
          ? `Đã đọc ${info.filename}: ${info.slots.length} cột/vị trí · Sẽ ghi tiếp vào dòng ${info.next_append_row}`
          : `Đã nhận diện ${info.slots.length} trường/cột có thể tự điền trong ${info.filename}`,
        "success"
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Không thể đọc file mẫu.", "error");
    } finally {
      onBusy(null);
    }
  };

  const handleLoadSampleTemplate = async (type: "docx" | "xlsx") => {
    onBusy(`Đang nạp file mẫu ${type.toUpperCase()} tiếng Việt...`);
    try {
      const info = await loadSampleTemplate(type);
      setTemplate(info);
      if (sources.length > 0) {
        const rematched = await Promise.all(
          sources.map(async (src) => {
            const m = await rematchSource(src.layout, info);
            return { ...src, ...m };
          })
        );
        setSources(rematched);
      }
      onToast(`Đã nạp mẫu ${info.filename} (${info.slots.length} trường/cột)`, "success");
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Lỗi nạp file mẫu.", "error");
    } finally {
      onBusy(null);
    }
  };

  const processImages = async (files: File[]) => {
    if (files.length === 0) return;
    onBusy(`Đang chạy OCR Offline cho ${files.length} ảnh nguồn...`);
    try {
      const newItems: ScannedSourceItem[] = [];
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        onBusy(`Đang đọc ảnh ${i + 1}/${files.length}: ${f.name}...`);
        const layout = await analyzeImageFile(f, { lang, autoDeskew });
        const matched = template
          ? await rematchSource(layout, template)
          : { mappings: [], tableAppendRows: [] };
        newItems.push({
          id: layout.doc_id,
          filename: f.name,
          layout,
          mappings: matched.mappings,
          tableAppendRows: matched.tableAppendRows,
        });
      }
      setSources((prev) => {
        const next = [...prev, ...newItems];
        setActiveSourceIdx(prev.length);
        return next;
      });
      const totalMatched = newItems[0]?.mappings.filter((m) => m.value.trim() !== "").length ?? 0;
      const tblCnt = newItems[0]?.tableAppendRows.length ?? 0;
      onToast(
        template
          ? tblCnt > 0
            ? `Đã đọc ${files.length} ảnh · Tự khớp ${totalMatched} trường & ${tblCnt} dòng bảng vào cột tương ứng!`
            : `Đã đọc ${files.length} ảnh · Tự khớp ${totalMatched}/${template.slots.length} tên/cột tương ứng!`
          : `Đã tách ${newItems[0]?.layout.extracted_fields.length ?? 0} trường từ ảnh. Hãy chọn File Đích ở Bước 1!`,
        "success"
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Lỗi OCR ảnh nguồn.", "error");
    } finally {
      onBusy(null);
    }
  };

  const handleImportActiveCloneDoc = async () => {
    if (!activeCloneLayout) return;
    const matched = template
      ? await rematchSource(activeCloneLayout, template)
      : { mappings: [], tableAppendRows: [] };
    setSources((prev) => {
      const idx = prev.findIndex((s) => s.id === activeCloneLayout.doc_id);
      const item: ScannedSourceItem = {
        id: activeCloneLayout.doc_id,
        filename: activeCloneLayout.filename,
        layout: activeCloneLayout,
        mappings: matched.mappings,
        tableAppendRows: matched.tableAppendRows,
      };
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = item;
        setActiveSourceIdx(idx);
        return copy;
      }
      setActiveSourceIdx(prev.length);
      return [...prev, item];
    });
    onToast(`Đã lấy dữ liệu từ ảnh ${activeCloneLayout.filename}`, "success");
  };

  const handleLoadSampleImage = async (sample: "invoice" | "leave_form") => {
    onBusy("Đang tạo ảnh mẫu tiếng Việt...");
    try {
      const file = await loadSampleImageFile(sample);
      await processImages([file]);
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Không thể tải ảnh mẫu.", "error");
      onBusy(null);
    }
  };

  const updateMappingValue = (slotId: string, newVal: string) => {
    setSources((prev) =>
      prev.map((src, idx) => {
        if (idx !== activeSourceIdx) return src;
        return {
          ...src,
          mappings: src.mappings.map((m) => (m.slot_id === slotId ? { ...m, value: newVal } : m)),
        };
      })
    );
  };

  const updateTableAppendCell = (rowIdx: number, slotId: string, newVal: string) => {
    setSources((prev) =>
      prev.map((src, idx) => {
        if (idx !== activeSourceIdx) return src;
        const nextRows = src.tableAppendRows.map((r, rI) =>
          rI === rowIdx ? { ...r, [slotId]: newVal } : r
        );
        return { ...src, tableAppendRows: nextRows };
      })
    );
  };

  const removeTableAppendRow = (rowIdx: number) => {
    setSources((prev) =>
      prev.map((src, idx) => {
        if (idx !== activeSourceIdx) return src;
        return {
          ...src,
          tableAppendRows: src.tableAppendRows.filter((_, rI) => rI !== rowIdx),
        };
      })
    );
  };

  const handleExportFilled = async () => {
    if (!template || !activeSource) return;
    onBusy(`Đang điền thông tin theo đúng tên & cột vào ${template.filename}...`);
    try {
      const hasTableColSlots = template.slots.some(
        (s) => s.location_type === "xlsx_table_column" || s.location_type === "docx_table_column"
      );

      let batchRows: Record<string, string>[] = [];
      if (hasTableColSlots) {
        if (sources.length > 1) {
          // Multi-image batch: combine rows from all images!
          for (const src of sources) {
            if (src.tableAppendRows.length > 0) {
              batchRows.push(...src.tableAppendRows);
            } else {
              const rowObj: Record<string, string> = {};
              for (const m of src.mappings) {
                if (m.value) rowObj[m.slot_id] = m.value;
              }
              if (Object.keys(rowObj).length > 0) batchRows.push(rowObj);
            }
          }
        } else if (activeSource.tableAppendRows.length > 0) {
          batchRows = activeSource.tableAppendRows;
        }
      }

      const res = await fillAndExportTemplate({
        templateId: template.template_id,
        fileType: template.file_type,
        templateFilename: template.filename,
        mappings: activeSource.mappings,
        batchRows,
      });

      onToast(
        res.savedPath
          ? `Đã điền và lưu tại: ${res.savedPath}`
          : `Đã xuất file hoàn chỉnh: ${res.filename}`,
        "success"
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Lỗi xuất file đã điền.", "error");
    } finally {
      onBusy(null);
    }
  };

  const tableColumnSlots = template
    ? template.slots.filter(
        (s) => s.location_type === "xlsx_table_column" || s.location_type === "docx_table_column"
      )
    : [];

  const filledCount = activeSource
    ? activeSource.mappings.filter((m) => m.value.trim() !== "").length
    : 0;

  return (
    <section className="autofill-workspace">
      <div className="autofill-sidebar">
        {/* Step 1: Select Destination File */}
        <div className="step-card">
          <div className="step-head">
            <h3 className="step-title">
              <span className="step-num">1</span>
              Chọn File Đích (.docx / .xlsx)
            </h3>
          </div>

          <div
            id="autofill-template-dropzone"
            className="mini-dropzone"
            role="button"
            tabIndex={0}
            onClick={() => tplInputRef.current?.click()}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") tplInputRef.current?.click();
            }}
          >
            <input
              ref={tplInputRef}
              type="file"
              accept=".docx,.xlsx"
              style={{ display: "none" }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleTemplateUpload(f);
                e.target.value = "";
              }}
            />
            <Upload size={18} style={{ color: "var(--accent-primary)", marginBottom: 6 }} />
            <div style={{ fontWeight: 600, fontSize: 13 }}>Chọn file Word hoặc Excel có sẵn</div>
            <div style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 3 }}>
              Không cần sửa file: tự nhận diện tên trường, dòng chấm (....), nhãn (:), và tiêu đề cột bảng!
            </div>
          </div>

          <div style={{ display: "flex", gap: 6, marginTop: 10, flexWrap: "wrap" }}>
            <button
              id="btn-sample-tpl-docx"
              type="button"
              className="btn btn-sm"
              style={{ flex: 1 }}
              onClick={() => handleLoadSampleTemplate("docx")}
            >
              <FileText size={13} />
              Mẫu Word (.docx)
            </button>
            <button
              id="btn-sample-tpl-xlsx"
              type="button"
              className="btn btn-sm"
              style={{ flex: 1 }}
              onClick={() => handleLoadSampleTemplate("xlsx")}
            >
              <FileSpreadsheet size={13} />
              Mẫu Excel (.xlsx)
            </button>
          </div>

          {template && (
            <div className="file-pill" style={{ marginTop: 12 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                <span className={`tag-badge ${template.file_type}`}>{template.file_type.toUpperCase()}</span>
                <div style={{ minWidth: 0 }}>
                  <div className="file-pill-name" title={template.filename}>
                    {template.filename}
                  </div>
                  {template.next_append_row && (
                    <div style={{ fontSize: 11, color: "var(--accent-primary)" }}>
                      {template.existing_data_rows > 0
                        ? `Đã có ${template.existing_data_rows} dòng · Ghi tiếp dòng ${template.next_append_row}`
                        : `Ghi tiếp từ dòng ${template.next_append_row}`}
                    </div>
                  )}
                </div>
              </div>
              <span className="tag-badge matched">{template.slots.length} vị trí</span>
            </div>
          )}
        </div>

        {/* Step 2: Source Images */}
        <div className="step-card">
          <div className="step-head">
            <h3 className="step-title">
              <span className="step-num">2</span>
              Gửi ảnh chứa dữ liệu
            </h3>
          </div>

          <div
            id="autofill-image-dropzone"
            className="mini-dropzone"
            role="button"
            tabIndex={0}
            onClick={() => imgInputRef.current?.click()}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") imgInputRef.current?.click();
            }}
          >
            <input
              ref={imgInputRef}
              type="file"
              accept="image/*"
              multiple
              style={{ display: "none" }}
              onChange={(e) => {
                if (e.target.files) processImages(Array.from(e.target.files));
                e.target.value = "";
              }}
            />
            <ImagePlus size={18} style={{ color: "var(--accent-primary)", marginBottom: 6 }} />
            <div style={{ fontWeight: 600, fontSize: 13 }}>Chọn 1 hoặc nhiều ảnh nguồn</div>
            <div style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 3 }}>
              Tự ghép theo tên trường hoặc tiêu đề cột tương ứng (hỗ trợ cả bảng nhiều dòng trong ảnh)
            </div>
          </div>

          {activeCloneLayout && (
            <button
              type="button"
              className="btn btn-sm"
              style={{
                width: "100%",
                marginTop: 8,
                overflow: "hidden",
                justifyContent: "flex-start",
              }}
              title={`Lấy dữ liệu từ ảnh đang mở (${activeCloneLayout.filename})`}
              onClick={handleImportActiveCloneDoc}
            >
              <Plus size={13} style={{ flexShrink: 0 }} />
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                Lấy từ ảnh đang mở ({activeCloneLayout.filename})
              </span>
            </button>
          )}

          <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
            <button
              id="btn-autofill-sample-inv"
              type="button"
              className="btn btn-sm"
              style={{ flex: 1 }}
              onClick={() => handleLoadSampleImage("invoice")}
            >
              <Sparkles size={13} />
              Ảnh Hóa đơn
            </button>
            <button
              id="btn-autofill-sample-leave"
              type="button"
              className="btn btn-sm"
              style={{ flex: 1 }}
              onClick={() => handleLoadSampleImage("leave_form")}
            >
              <Sparkles size={13} />
              Ảnh Đơn phép
            </button>
          </div>

          {sources.length > 0 && (
            <div className="batch-list">
              {sources.map((src, idx) => (
                <div
                  key={src.id}
                  className="file-pill"
                  style={{
                    cursor: "pointer",
                    borderColor: idx === activeSourceIdx ? "var(--accent-primary)" : undefined,
                    background: idx === activeSourceIdx ? "var(--accent-primary-soft)" : undefined,
                  }}
                  onClick={() => setActiveSourceIdx(idx)}
                >
                  <div style={{ minWidth: 0 }}>
                    <div className="file-pill-name">
                      #{idx + 1} · {src.filename}
                    </div>
                    <div style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                      {src.layout.extracted_fields.length} trường · {src.layout.extracted_tables?.length ?? 0} bảng ·{" "}
                      {src.layout.avg_confidence}% tin cậy
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-icon"
                    title="Xóa ảnh này"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSources((prev) => prev.filter((_, i) => i !== idx));
                      setActiveSourceIdx(0);
                    }}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Right Panel: Step 3 Smart Mapping */}
      <div className="autofill-main">
        <div className="step-card">
          <div className="step-head" style={{ flexWrap: "wrap" }}>
            <div>
              <h3 className="step-title">
                <span className="step-num">3</span>
                Tự thêm thông minh vào File Đích theo Tên &amp; Cột tương ứng
              </h3>
              <p style={{ margin: "4px 0 0 30px", fontSize: 12.5, color: "var(--ink-muted)" }}>
                Giữ nguyên 100% bố cục, font chữ, công thức và dữ liệu cũ của file — tự ghi tiếp đúng tên trường &amp; cột bảng.
              </p>
            </div>

            <button
              id="btn-export-filled-template"
              type="button"
              className={`btn ${template?.file_type === "xlsx" ? "btn-excel" : "btn-word"}`}
              disabled={!template || !activeSource}
              onClick={handleExportFilled}
            >
              <Download size={15} />
              {activeSource && activeSource.tableAppendRows.length > 0 && tableColumnSlots.length > 0
                ? `Ghi tiếp ${activeSource.tableAppendRows.length} dòng vào .${template?.file_type}`
                : template?.file_type === "xlsx" && sources.length > 1
                ? `Ghi ${sources.length} ảnh vào Excel (.xlsx)`
                : `Điền & Xuất ${template ? `.${template.file_type}` : "File Đích"}`}
            </button>
          </div>

          {!template ? (
            <div className="empty-hint">
              Chọn file Word (`.docx`) hoặc Excel (`.xlsx`) có sẵn ở <strong>Bước 1</strong> để hệ thống tự đọc tên trường và tiêu đề cột.
            </div>
          ) : !activeSource ? (
            <div className="empty-hint">
              Đã phát hiện <strong>{template.slots.length} vị trí/cột</strong> trong <code>{template.filename}</code>.
              Hãy gửi 1 hoặc nhiều ảnh ở <strong>Bước 2</strong> để tự khớp thông minh theo tên &amp; cột.
            </div>
          ) : (
            <>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "10px 12px",
                  background: "var(--accent-primary-soft)",
                  border: "1px solid #b7dcd4",
                  borderRadius: 8,
                  marginBottom: 14,
                  fontSize: 12.5,
                  color: "var(--accent-primary)",
                }}
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: 7, fontWeight: 600 }}>
                  <CheckCircle2 size={15} />
                  Đã tự khớp {filledCount}/{template.slots.length} tên/cột từ ảnh {activeSource.filename}
                  {activeSource.tableAppendRows.length > 0 &&
                    ` (+${activeSource.tableAppendRows.length} dòng bảng khớp cột)`}
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={async () => {
                    const m = await rematchSource(activeSource.layout, template);
                    setSources((prev) =>
                      prev.map((s, idx) => (idx === activeSourceIdx ? { ...s, ...m } : s))
                    );
                    onToast("Đã chạy lại bộ khớp tên & cột thông minh.", "info");
                  }}
                >
                  <Wand2 size={13} />
                  Khớp lại tự động
                </button>
              </div>

              {/* Multi-row image table -> template column mapping preview */}
              {activeSource.tableAppendRows.length > 0 && tableColumnSlots.length > 0 && (
                <div
                  style={{
                    marginBottom: 18,
                    padding: 12,
                    border: "1px solid #b7dcd4",
                    borderRadius: 10,
                    background: "#f7fcfa",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 7, fontWeight: 600, marginBottom: 8, color: "var(--accent-primary)" }}>
                    <Table2 size={15} />
                    Phát hiện bảng dữ liệu trong ảnh khớp {tableColumnSlots.length} cột của file đích ({activeSource.tableAppendRows.length} dòng sẽ được ghi tiếp):
                  </div>
                  <div style={{ overflowX: "auto" }}>
                    <table className="mapping-table">
                      <thead>
                        <tr>
                          <th style={{ width: 42 }}>#</th>
                          {tableColumnSlots.map((cs) => (
                            <th key={cs.id}>{cs.label}</th>
                          ))}
                          <th style={{ width: 40 }} />
                        </tr>
                      </thead>
                      <tbody>
                        {activeSource.tableAppendRows.map((rowObj, rIdx) => (
                          <tr key={rIdx}>
                            <td style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}>{rIdx + 1}</td>
                            {tableColumnSlots.map((cs) => (
                              <td key={cs.id}>
                                <input
                                  type="text"
                                  className={`mapping-input ${rowObj[cs.id] ? "filled" : ""}`}
                                  value={rowObj[cs.id] || ""}
                                  onChange={(e) => updateTableAppendCell(rIdx, cs.id, e.target.value)}
                                />
                              </td>
                            ))}
                            <td>
                              <button
                                type="button"
                                className="btn btn-icon"
                                title="Bỏ dòng này"
                                onClick={() => removeTableAppendRow(rIdx)}
                              >
                                <Trash2 size={13} />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Standard slot-by-slot mapping */}
              <div style={{ overflowX: "auto" }}>
                <table className="mapping-table">
                  <thead>
                    <tr>
                      <th style={{ width: "26%" }}>Tên trường / Cột trong File Đích</th>
                      <th style={{ width: "16%" }}>Vị trí</th>
                      <th style={{ width: "36%" }}>Giá trị tự điền (Sửa trực tiếp)</th>
                      <th style={{ width: "22%" }}>Đổi từ trường khác</th>
                    </tr>
                  </thead>
                  <tbody>
                    {template.slots.map((slot) => {
                      const mapping = activeSource.mappings.find((m) => m.slot_id === slot.id);
                      const val = mapping?.value ?? "";
                      return (
                        <tr key={slot.id}>
                          <td>
                            <div style={{ fontWeight: 600 }}>{slot.label}</div>
                            <div style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                              {mapping?.matched_from
                                ? `Khớp từ "${mapping.matched_from}" (${mapping.confidence}%)`
                                : slot.cell_ref || slot.col_letter || slot.sample_context}
                            </div>
                          </td>
                          <td>
                            <span className="tag-badge">{LOCATION_LABELS[slot.location_type]}</span>
                          </td>
                          <td>
                            <input
                              type="text"
                              className={`mapping-input ${val.trim() ? "filled" : ""}`}
                              value={val}
                              placeholder="Chưa khớp — nhập hoặc chọn bên phải..."
                              onChange={(e) => updateMappingValue(slot.id, e.target.value)}
                            />
                          </td>
                          <td>
                            <select
                              className="select-input"
                              style={{ width: "100%" }}
                              value=""
                              onChange={(e) => {
                                if (e.target.value) updateMappingValue(slot.id, e.target.value);
                              }}
                            >
                              <option value="">-- Chọn từ ảnh --</option>
                              {activeSource.layout.extracted_fields.map((fld: ExtractedField) => (
                                <option key={fld.id} value={fld.value}>
                                  {fld.key}: {fld.value}
                                </option>
                              ))}
                            </select>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>

        {activeSource && (
          <div className="step-card">
            <div className="step-head">
              <h4 style={{ margin: 0, fontSize: 13.5, fontWeight: 600 }}>
                Toàn bộ thông tin đã đọc từ ảnh ({activeSource.layout.extracted_fields.length} trường)
              </h4>
            </div>
            <div className="extracted-chips">
              {activeSource.layout.extracted_fields.map((fld) => (
                <span key={fld.id} className="extracted-chip">
                  <strong>{fld.key}:</strong> {fld.value}
                </span>
              ))}
            </div>
          </div>
        )}
      </div>
    </section>
  );
};
