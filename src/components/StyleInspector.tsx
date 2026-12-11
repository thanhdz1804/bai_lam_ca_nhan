import React from "react";
import {
  AlertCircle,
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Bold,
  CheckCircle2,
  Download,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Italic,
  Printer,
  Sliders,
  Type,
  Underline,
  Wand2,
} from "lucide-react";
import type { DocumentLayout, SelectionTarget, TextAlign, TextStyle } from "../types/document";

interface StyleInspectorProps {
  layout: DocumentLayout;
  selection: SelectionTarget;
  selectedStyle: TextStyle | null;
  selectedCellBg: string | null | undefined;
  isTableCell: boolean;
  onUpdateStyle: (patch: Partial<TextStyle>) => void;
  onUpdateCellBg: (hex: string | null) => void;
  onApplyGlobalFont: (fontFamily: string) => void;
  includeVisualRegions: boolean;
  detectFormulas: boolean;
  onChangeIncludeVisualRegions: (v: boolean) => void;
  onChangeDetectFormulas: (v: boolean) => void;
  onExport: (format: "docx" | "xlsx" | "html" | "json") => void;
  exporting: boolean;
}

const FONT_OPTIONS = ["Times New Roman", "Arial", "Calibri", "Courier New"];
const SIZE_OPTIONS = [8, 9, 10, 11, 12, 13, 14, 16, 18, 20, 22, 24, 28, 32, 36];

export const StyleInspector: React.FC<StyleInspectorProps> = ({
  layout,
  selection,
  selectedStyle,
  selectedCellBg,
  isTableCell,
  onUpdateStyle,
  onUpdateCellBg,
  onApplyGlobalFont,
  includeVisualRegions,
  detectFormulas,
  onChangeIncludeVisualRegions,
  onChangeDetectFormulas,
  onExport,
  exporting,
}) => {
  const alignButtons: { val: TextAlign; icon: React.ReactNode; label: string }[] = [
    { val: "left", icon: <AlignLeft size={14} />, label: "Trái" },
    { val: "center", icon: <AlignCenter size={14} />, label: "Giữa" },
    { val: "right", icon: <AlignRight size={14} />, label: "Phải" },
    { val: "justify", icon: <AlignJustify size={14} />, label: "Đều" },
  ];

  const mathVerified = layout.math_checks?.filter((m) => m.status === "verified").length ?? 0;
  const mathMismatch = layout.math_checks?.filter((m) => m.status === "mismatch").length ?? 0;

  return (
    <aside className="pane pane-inspector">
      <div className="pane-header">
        <span className="pane-title">
          <Sliders size={14} />
          Kiểu chữ &amp; Xuất File
        </span>
      </div>

      <div className="inspector-body">
        <div className="inspector-section">
          <p className="section-label">Phân tích thông minh OpenCV</p>
          <div className="stat-grid">
            <div className="stat-item">
              <div className="stat-val">{layout.fidelity_score?.toFixed(1) ?? layout.avg_confidence.toFixed(1)}%</div>
              <div className="stat-key">Độ chuẩn Form</div>
            </div>
            <div className="stat-item">
              <div className="stat-val">{layout.avg_confidence.toFixed(1)}%</div>
              <div className="stat-key">Độ tin cậy OCR</div>
            </div>
            <div className="stat-item">
              <div className="stat-val">{layout.stats.tables ?? 0}</div>
              <div className="stat-key">Bảng biểu</div>
            </div>
            <div className="stat-item">
              <div className="stat-val">{layout.page.skew_angle_deg}°</div>
              <div className="stat-key">Góc cân thẳng</div>
            </div>
          </div>

          <div style={{ marginTop: 10 }}>
            <div style={{ fontSize: 11.5, color: "var(--ink-muted)", marginBottom: 6 }}>
              Đồng bộ 1 font toàn tài liệu:
            </div>
            <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
              {["Times New Roman", "Arial", "Calibri"].map((f) => (
                <button
                  key={f}
                  type="button"
                  className="btn btn-sm"
                  onClick={() => onApplyGlobalFont(f)}
                  title={`Áp dụng ${f} cho toàn bộ văn bản & bảng`}
                >
                  <Wand2 size={12} />
                  {f}
                </button>
              ))}
            </div>
          </div>
        </div>

        {layout.math_checks && layout.math_checks.length > 0 && (
          <div className="inspector-section">
            <p className="section-label">
              Kiểm toán số liệu bảng ({mathVerified} khớp · {mathMismatch} lệch)
            </p>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {layout.math_checks.map((mc, idx) => (
                <div
                  key={idx}
                  className={`math-check-pill ${mc.status}`}
                  title={`Kỳ vọng: ${mc.expected} | Đọc được: ${mc.actual}`}
                >
                  {mc.status === "verified" ? (
                    <CheckCircle2 size={13} style={{ flexShrink: 0 }} />
                  ) : (
                    <AlertCircle size={13} style={{ flexShrink: 0 }} />
                  )}
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {mc.description}: <strong>{mc.actual}</strong>
                    {mc.status === "mismatch" ? ` (Chuẩn: ${mc.expected})` : ""}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="inspector-section">
          <p className="section-label">
            <Type size={12} style={{ verticalAlign: "-2px", marginRight: 5 }} />
            Định dạng vùng đang chọn
          </p>

          {selectedStyle && selection ? (
            <>
              <div className="field-row">
                <label htmlFor="insp-font-family">Font chữ</label>
                <select
                  id="insp-font-family"
                  className="select-input"
                  value={selectedStyle.font_family}
                  onChange={(e) => onUpdateStyle({ font_family: e.target.value })}
                >
                  {FONT_OPTIONS.map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </select>
              </div>

              <div className="field-row">
                <label>Cỡ chữ (pt) &amp; Kiểu nét</label>
                <div className="inline-controls">
                  <select
                    id="insp-font-size"
                    className="select-input"
                    style={{ width: 82 }}
                    value={selectedStyle.font_size}
                    onChange={(e) => onUpdateStyle({ font_size: Number(e.target.value) })}
                  >
                    {SIZE_OPTIONS.map((sz) => (
                      <option key={sz} value={sz}>
                        {sz} pt
                      </option>
                    ))}
                  </select>

                  <button
                    type="button"
                    className={`btn btn-icon btn-toggle ${selectedStyle.bold ? "active" : ""}`}
                    onClick={() => onUpdateStyle({ bold: !selectedStyle.bold })}
                    title="Chữ đậm (Bold)"
                  >
                    <Bold size={14} />
                  </button>
                  <button
                    type="button"
                    className={`btn btn-icon btn-toggle ${selectedStyle.italic ? "active" : ""}`}
                    onClick={() => onUpdateStyle({ italic: !selectedStyle.italic })}
                    title="Chữ nghiêng (Italic)"
                  >
                    <Italic size={14} />
                  </button>
                  <button
                    type="button"
                    className={`btn btn-icon btn-toggle ${selectedStyle.underline ? "active" : ""}`}
                    onClick={() => onUpdateStyle({ underline: !selectedStyle.underline })}
                    title="Gạch chân (Underline)"
                  >
                    <Underline size={14} />
                  </button>
                </div>
              </div>

              <div className="field-row">
                <label>Căn lề</label>
                <div className="inline-controls">
                  {alignButtons.map((b) => (
                    <button
                      key={b.val}
                      type="button"
                      className={`btn btn-icon btn-toggle ${selectedStyle.align === b.val ? "active" : ""}`}
                      onClick={() => onUpdateStyle({ align: b.val })}
                      title={`Căn ${b.label}`}
                    >
                      {b.icon}
                    </button>
                  ))}
                </div>
              </div>

              <div className="field-row">
                <label>Màu chữ</label>
                <div className="inline-controls">
                  <div className="color-picker-wrap">
                    <input
                      type="color"
                      value={selectedStyle.color || "#111111"}
                      onChange={(e) => onUpdateStyle({ color: e.target.value.toUpperCase() })}
                    />
                    <span className="color-hex">{(selectedStyle.color || "#111111").toUpperCase()}</span>
                  </div>
                </div>
              </div>

              {isTableCell && (
                <div className="field-row">
                  <label>Màu nền ô bảng</label>
                  <div className="inline-controls">
                    <div className="color-picker-wrap">
                      <input
                        type="color"
                        value={selectedCellBg || "#FFFFFF"}
                        onChange={(e) => onUpdateCellBg(e.target.value.toUpperCase())}
                      />
                      <span className="color-hex">{selectedCellBg ? selectedCellBg.toUpperCase() : "Trong suốt"}</span>
                    </div>
                    {selectedCellBg && (
                      <button type="button" className="btn btn-sm" onClick={() => onUpdateCellBg(null)}>
                        Xóa nền
                      </button>
                    )}
                  </div>
                </div>
              )}
            </>
          ) : (
            <p style={{ fontSize: 12, color: "var(--ink-muted)", margin: 0 }}>
              Bấm vào dòng chữ hoặc ô bảng trên trang A4 để tùy chỉnh font, cỡ chữ (pt), đậm/nghiêng, căn lề và màu sắc.
            </p>
          )}
        </div>
      </div>

      <div className="export-panel">
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={includeVisualRegions}
            onChange={(e) => onChangeIncludeVisualRegions(e.target.checked)}
          />
          <span>Chèn logo / con dấu màu vào Word</span>
        </label>
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={detectFormulas}
            onChange={(e) => onChangeDetectFormulas(e.target.checked)}
          />
          <span>Tự tạo công thức =SUM() dòng Tổng (Excel)</span>
        </label>

        <button
          id="btn-export-docx"
          type="button"
          className="btn btn-word"
          disabled={exporting}
          onClick={() => onExport("docx")}
        >
          <FileText size={15} />
          <Download size={14} />
          Xuất Word giống hệt (.docx)
        </button>

        <button
          id="btn-export-xlsx"
          type="button"
          className="btn btn-excel"
          disabled={exporting}
          onClick={() => onExport("xlsx")}
        >
          <FileSpreadsheet size={15} />
          <Download size={14} />
          Xuất Excel giống hệt (.xlsx)
        </button>

        <div style={{ display: "flex", gap: 6 }}>
          <button
            id="btn-export-html"
            type="button"
            className="btn btn-sm"
            style={{ flex: 1 }}
            disabled={exporting}
            onClick={() => onExport("html")}
            title="Xuất bản in A4 / HTML"
          >
            <Printer size={13} />
            Bản in HTML
          </button>
          <button
            id="btn-export-json"
            type="button"
            className="btn btn-sm"
            style={{ flex: 1 }}
            disabled={exporting}
            onClick={() => onExport("json")}
            title="Xuất dữ liệu có cấu trúc JSON"
          >
            <FileCode2 size={13} />
            Dữ liệu JSON
          </button>
        </div>
      </div>
    </aside>
  );
};
