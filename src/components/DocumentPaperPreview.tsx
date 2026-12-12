import React, { useEffect, useRef, useState } from "react";
import { CheckCircle2, FileEdit, Layers, Trash2 } from "lucide-react";
import type { DocumentBlock, DocumentLayout, SelectionTarget, TableCellModel, TextStyle } from "../types/document";

interface AutoTextareaProps {
  value: string;
  lineHeight: number | string;
  onChange: (val: string) => void;
  autoFocus?: boolean;
  textIndentPx?: number;
}

const AutoSizingTextarea: React.FC<AutoTextareaProps> = ({
  value,
  lineHeight,
  onChange,
  autoFocus,
  textIndentPx = 0,
}) => {
  const ref = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.max(18, el.scrollHeight)}px`;
  }, [value, lineHeight, textIndentPx]);

  useEffect(() => {
    if (autoFocus && ref.current) {
      ref.current.focus();
    }
  }, [autoFocus]);

  return (
    <textarea
      ref={ref}
      className="editable-textarea"
      rows={1}
      value={value}
      style={{ lineHeight, textIndent: textIndentPx > 0 ? `${textIndentPx}px` : undefined }}
      onChange={(e) => onChange(e.target.value)}
    />
  );
};

function cssFontFamily(family: string): string {
  switch (family) {
    case "Times New Roman":
      return '"Times New Roman", "Liberation Serif", Georgia, serif';
    case "Arial":
      return 'Arial, "Liberation Sans", Helvetica, sans-serif';
    case "Calibri":
      return 'Calibri, "Liberation Sans", "Segoe UI", sans-serif';
    case "Courier New":
      return '"Courier New", "Liberation Mono", monospace';
    default:
      return `"${family}", Arial, sans-serif`;
  }
}

function styleToCss(style: TextStyle, scale: number): React.CSSProperties {
  return {
    fontFamily: cssFontFamily(style.font_family),
    fontSize: `${Math.max(8, style.font_size * scale)}px`,
    fontWeight: style.bold ? 700 : 400,
    fontStyle: style.italic ? "italic" : "normal",
    textDecoration: style.underline ? "underline" : "none",
    color: style.color || "#111111",
    textAlign: style.align || "left",
  };
}

interface DocumentPaperPreviewProps {
  layout: DocumentLayout;
  selection: SelectionTarget;
  onSelect: (sel: SelectionTarget) => void;
  onUpdateBlockText: (blockId: string, text: string) => void;
  onUpdateColumnItemText: (blockId: string, colIndex: number, itemId: string, text: string) => void;
  onUpdateCellText: (blockId: string, row: number, col: number, text: string) => void;
  onDeleteBlock?: (blockId: string) => void;
}

export const DocumentPaperPreview: React.FC<DocumentPaperPreviewProps> = ({
  layout,
  selection,
  onSelect,
  onUpdateBlockText,
  onUpdateColumnItemText,
  onUpdateCellText,
  onDeleteBlock,
}) => {
  const [overlayCompare, setOverlayCompare] = useState(false);
  const [overlayOpacity, setOverlayOpacity] = useState(0.28);

  const isLandscape = layout.page.orientation === "landscape";
  const paperWidthPx = isLandscape ? 740 : 580;
  const ptScale = paperWidthPx / (layout.page.width_pt || 595.28);

  const padTop = Math.max(20, Math.round(layout.page.margin_top_pt * ptScale));
  const padBottom = Math.max(20, Math.round(layout.page.margin_bottom_pt * ptScale));
  const padLeft = Math.max(22, Math.round(layout.page.margin_left_pt * ptScale));
  const padRight = Math.max(22, Math.round(layout.page.margin_right_pt * ptScale));

  const renderEditableTextOrRuns = (
    block: DocumentBlock,
    isSelected: boolean,
    onChange: (val: string) => void
  ) => {
    const canIndent = block.style.align === "left" || block.style.align === "justify";
    const firstIndentPx = canIndent ? Math.max(0, (block.first_line_indent_pt || 0) * ptScale) : 0;

    if (!isSelected) {
      if (block.runs && block.runs.length > 1) {
        return (
          <div
            style={{
              lineHeight: block.line_spacing || 1.2,
              textAlign: block.style.align,
              textIndent: firstIndentPx > 0 ? `${firstIndentPx}px` : undefined,
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
            }}
          >
            {block.runs.map((r, idx) => (
              <span key={idx} style={styleToCss(r.style, ptScale)}>
                {idx > 0 ? " " : ""}
                {r.text}
              </span>
            ))}
          </div>
        );
      }
      return (
        <div
          style={{
            lineHeight: block.line_spacing || 1.2,
            textAlign: block.style.align,
            textIndent: firstIndentPx > 0 ? `${firstIndentPx}px` : undefined,
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
          }}
        >
          {block.text || "\u00A0"}
        </div>
      );
    }

    return (
      <AutoSizingTextarea
        value={block.text}
        lineHeight={block.line_spacing || 1.2}
        textIndentPx={firstIndentPx}
        autoFocus={isSelected}
        onChange={onChange}
      />
    );
  };

  const renderTable = (block: DocumentBlock) => {
    const tbl = block.table;
    if (!tbl) return null;

    const cellMap = new Map<string, TableCellModel>();
    const covered = new Set<string>();
    for (const c of tbl.cells) {
      cellMap.set(`${c.row}:${c.col}`, c);
      for (let rr = c.row; rr < c.row + (c.rowspan || 1); rr++) {
        for (let cc = c.col; cc < c.col + (c.colspan || 1); cc++) {
          if (rr !== c.row || cc !== c.col) {
            covered.add(`${rr}:${cc}`);
          }
        }
      }
    }

    const totalRatio = tbl.col_widths_ratio.reduce((a, b) => a + b, 0) || 1;

    return (
      <div key={block.id} className="paper-table-wrap" style={{ marginTop: Math.max(4, block.space_before_pt * ptScale) }}>
        <table className="paper-table">
          <colgroup>
            {Array.from({ length: tbl.cols }).map((_, cIdx) => {
              const pct = ((tbl.col_widths_ratio[cIdx] ?? 1 / tbl.cols) / totalRatio) * 100;
              return <col key={cIdx} style={{ width: `${pct.toFixed(2)}%` }} />;
            })}
          </colgroup>
          <tbody>
            {Array.from({ length: tbl.rows }).map((_, rIdx) => (
              <tr key={rIdx} style={{ height: `${Math.max(24, (tbl.row_heights_pt[rIdx] || 22) * ptScale)}px` }}>
                {Array.from({ length: tbl.cols }).map((__, cIdx) => {
                  const key = `${rIdx}:${cIdx}`;
                  if (covered.has(key)) return null;
                  const cell = cellMap.get(key);
                  const isSel =
                    selection?.kind === "table-cell" &&
                    selection.blockId === block.id &&
                    selection.row === rIdx &&
                    selection.col === cIdx;

                  const cellStyle: TextStyle = cell?.style || {
                    font_family: "Times New Roman",
                    font_size: 11,
                    bold: false,
                    italic: false,
                    underline: false,
                    color: "#111111",
                    align: "left",
                  };

                  const bCol = tbl.border_color || "#333333";
                  const cellBorderCss =
                    !tbl.has_borders || tbl.border_style === "none"
                      ? "none"
                      : tbl.border_style === "horizontal"
                      ? undefined
                      : `1px solid ${bCol}`;

                  return (
                    <td
                      key={key}
                      rowSpan={cell?.rowspan || 1}
                      colSpan={cell?.colspan || 1}
                      className={isSel ? "selected-cell" : ""}
                      style={{
                        border: cellBorderCss,
                        borderTop: tbl.border_style === "horizontal" ? `1px solid ${bCol}` : undefined,
                        borderBottom: tbl.border_style === "horizontal" ? `1px solid ${bCol}` : undefined,
                        borderLeft: tbl.border_style === "horizontal" ? "none" : undefined,
                        borderRight: tbl.border_style === "horizontal" ? "none" : undefined,
                        backgroundColor: cell?.bg_color || "transparent",
                        verticalAlign: cell?.valign === "top" ? "top" : cell?.valign === "bottom" ? "bottom" : "middle",
                        ...styleToCss(cellStyle, ptScale),
                      }}
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelect({ kind: "table-cell", blockId: block.id, row: rIdx, col: cIdx });
                      }}
                    >
                      <textarea
                        className="editable-textarea"
                        rows={Math.max(1, (cell?.text || "").split("\n").length)}
                        value={cell?.text || ""}
                        onFocus={() => onSelect({ kind: "table-cell", blockId: block.id, row: rIdx, col: cIdx })}
                        onChange={(e) => onUpdateCellText(block.id, rIdx, cIdx, e.target.value)}
                      />
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  };

  return (
    <div className="pane">
      <div className="pane-header">
        <span className="pane-title">
          <FileEdit size={14} />
          Bản sao A4 trực tiếp
          <span className="tag-badge matched" style={{ textTransform: "none", letterSpacing: 0 }}>
            <CheckCircle2 size={11} style={{ marginRight: 4 }} />
            Chuẩn {layout.fidelity_score?.toFixed(1) ?? layout.avg_confidence.toFixed(1)}%
          </span>
        </span>
        <div className="pane-tools">
          {layout.processed_image_base64 && (
            <>
              <button
                id="btn-compare-overlay"
                type="button"
                className={`btn btn-sm btn-toggle ${overlayCompare ? "active" : ""}`}
                onClick={() => setOverlayCompare((v) => !v)}
                title="Phủ mờ ảnh gốc lên trang A4 để đối chiếu độ chuẩn 1:1"
              >
                <Layers size={13} />
                So sánh 1:1
              </button>
              {overlayCompare && (
                <input
                  type="range"
                  min={0.1}
                  max={0.75}
                  step={0.05}
                  value={overlayOpacity}
                  onChange={(e) => setOverlayOpacity(Number(e.target.value))}
                  style={{ width: 64 }}
                  title="Độ mờ ảnh đối chiếu"
                />
              )}
            </>
          )}
        </div>
      </div>

      <div className="pane-scroll">
        <div className="paper-container">
          <article
            id="live-paper-preview"
            className="paper-sheet"
            onClick={() => onSelect(null)}
            style={{
              width: `${paperWidthPx}px`,
              minHeight: `${Math.round(layout.page.height_pt * ptScale)}px`,
              padding: `${padTop}px ${padRight}px ${padBottom}px ${padLeft}px`,
            }}
          >
            {overlayCompare && layout.processed_image_base64 && (
              <img
                src={layout.processed_image_base64}
                alt="Đối chiếu ảnh gốc"
                style={{
                  position: "absolute",
                  inset: 0,
                  width: "100%",
                  height: "100%",
                  objectFit: "fill",
                  opacity: overlayOpacity,
                  pointerEvents: "none",
                  zIndex: 5,
                }}
              />
            )}

            {layout.blocks.map((block) => {
              if (block.type === "table") {
                return renderTable(block);
              }

              if (block.type === "divider") {
                return (
                  <hr
                    key={block.id}
                    className="paper-divider"
                    style={{
                      border: "none",
                      borderBottom: `${Math.max(1, block.line_thickness_pt * ptScale)}px solid ${block.line_color || "#222"}`,
                    }}
                  />
                );
              }

              if (block.type === "image_region" && block.image_base64) {
                return (
                  <div
                    key={block.id}
                    className="editable-block"
                    style={{
                      margin: "6px 0",
                      textAlign: block.style.align,
                      position: "relative",
                    }}
                  >
                    <img
                      src={block.image_base64}
                      alt="Logo / Con dấu / Chữ ký"
                      style={{ maxWidth: `${Math.min(45, Math.max(12, block.width_ratio * 100))}%`, height: "auto" }}
                    />
                    {onDeleteBlock && (
                      <button
                        type="button"
                        className="btn btn-icon"
                        style={{ position: "absolute", top: 4, right: 4 }}
                        title="Xóa vùng ảnh/con dấu này"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeleteBlock(block.id);
                        }}
                      >
                        <Trash2 size={12} />
                      </button>
                    )}
                  </div>
                );
              }

              if (block.type === "columns") {
                const ratios =
                  block.col_widths_ratio.length === block.columns.length
                    ? block.col_widths_ratio
                    : block.columns.map(() => 1 / Math.max(1, block.columns.length));
                const gridTemplateColumns = ratios.map((r) => `${(r * 100).toFixed(1)}%`).join(" ");

                return (
                  <div
                    key={block.id}
                    className="paper-columns"
                    style={{
                      gridTemplateColumns,
                      marginTop: Math.max(2, block.space_before_pt * ptScale),
                      marginBottom: Math.max(4, block.space_after_pt * ptScale),
                    }}
                  >
                    {block.columns.map((colItems, colIdx) => (
                      <div key={colIdx}>
                        {colItems.map((item) => {
                          const isSel =
                            selection?.kind === "column-item" &&
                            selection.blockId === block.id &&
                            selection.itemId === item.id;
                          return (
                            <div
                              key={item.id}
                              className={`editable-block ${isSel ? "selected" : ""}`}
                              style={{
                                marginBottom: 3,
                                ...styleToCss(item.style, ptScale),
                              }}
                              onClick={(e) => {
                                e.stopPropagation();
                                onSelect({
                                  kind: "column-item",
                                  blockId: block.id,
                                  colIndex: colIdx,
                                  itemId: item.id,
                                });
                              }}
                            >
                              {renderEditableTextOrRuns(
                                item,
                                isSel,
                                (val) => onUpdateColumnItemText(block.id, colIdx, item.id, val)
                              )}
                            </div>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                );
              }

              const isSel = selection?.kind === "block" && selection.blockId === block.id;
              return (
                <div
                  key={block.id}
                  className={`editable-block ${isSel ? "selected" : ""}`}
                  style={{
                    marginTop: Math.max(0, block.space_before_pt * ptScale),
                    marginBottom: Math.max(2, block.space_after_pt * ptScale),
                    paddingLeft:
                      block.style.align === "left" || block.style.align === "justify"
                        ? block.indent_left_pt * ptScale
                        : 0,
                    ...styleToCss(block.style, ptScale),
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelect({ kind: "block", blockId: block.id });
                  }}
                >
                  {renderEditableTextOrRuns(
                    block,
                    isSel,
                    (val) => onUpdateBlockText(block.id, val)
                  )}
                </div>
              );
            })}
          </article>
        </div>
      </div>
    </div>
  );
};
