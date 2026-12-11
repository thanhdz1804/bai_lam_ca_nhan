import React, { useState } from "react";
import { Eye, EyeOff, RotateCw, Scan, ZoomIn, ZoomOut } from "lucide-react";
import type { DocumentLayout, SelectionTarget } from "../types/document";

interface ImageOverlayViewerProps {
  layout: DocumentLayout;
  selection: SelectionTarget;
  onSelect: (sel: SelectionTarget) => void;
  canReanalyze: boolean;
  onRotateReanalyze: () => void;
}

export const ImageOverlayViewer: React.FC<ImageOverlayViewerProps> = ({
  layout,
  selection,
  onSelect,
  canReanalyze,
  onRotateReanalyze,
}) => {
  const [showOverlay, setShowOverlay] = useState(true);
  const [zoom, setZoom] = useState(100);

  const imgW = layout.page.width_px || 1200;
  const imgH = layout.page.height_px || 1700;

  return (
    <div className="pane">
      <div className="pane-header">
        <span className="pane-title" style={{ whiteSpace: "nowrap" }}>
          <Scan size={14} />
          Ảnh gốc
        </span>
        <div className="pane-tools">
          {canReanalyze && (
            <button
              id="btn-rotate-reocr"
              type="button"
              className="btn btn-sm"
              onClick={onRotateReanalyze}
              title="Xoay ảnh 90° và quét lại OCR"
            >
              <RotateCw size={13} />
              Xoay
            </button>
          )}
          <button
            id="btn-toggle-overlay"
            type="button"
            className={`btn btn-sm btn-toggle ${showOverlay ? "active" : ""}`}
            onClick={() => setShowOverlay((v) => !v)}
            title="Ẩn/hiện khung nhận diện OpenCV"
          >
            {showOverlay ? <Eye size={13} /> : <EyeOff size={13} />}
            Khung
          </button>
          <button
            type="button"
            className="btn btn-icon"
            onClick={() => setZoom((z) => Math.max(50, z - 15))}
            title="Thu nhỏ"
          >
            <ZoomOut size={13} />
          </button>
          <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, minWidth: 32, textAlign: "center" }}>
            {zoom}%
          </span>
          <button
            type="button"
            className="btn btn-icon"
            onClick={() => setZoom((z) => Math.min(200, z + 15))}
            title="Phóng to"
          >
            <ZoomIn size={13} />
          </button>
        </div>
      </div>

      <div className="pane-scroll">
        {layout.processed_image_base64 ? (
          <div className="image-stage" style={{ width: `${zoom}%`, minWidth: 240 }}>
            <img src={layout.processed_image_base64} alt={layout.filename} draggable={false} />
            {showOverlay && (
              <svg className="overlay-svg" viewBox={`0 0 ${imgW} ${imgH}`} preserveAspectRatio="none">
                {layout.blocks.map((blk) => {
                  if (blk.type === "table" && blk.table) {
                    const isTableSel = selection?.blockId === blk.id;
                    return (
                      <g key={blk.id}>
                        <rect
                          x={blk.bbox.x}
                          y={blk.bbox.y}
                          width={blk.bbox.w}
                          height={blk.bbox.h}
                          fill="#0F5C52"
                          fillOpacity={isTableSel ? 0.08 : 0.03}
                          stroke="#0F5C52"
                          strokeWidth={isTableSel ? 4 : 2.5}
                          strokeDasharray="10 5"
                        />
                        {blk.table.cells.map((cell) => {
                          if (!cell.bbox) return null;
                          const isCellSel =
                            selection?.kind === "table-cell" &&
                            selection.blockId === blk.id &&
                            selection.row === cell.row &&
                            selection.col === cell.col;
                          return (
                            <rect
                              key={`${blk.id}-${cell.row}-${cell.col}`}
                              className="overlay-rect"
                              x={cell.bbox.x}
                              y={cell.bbox.y}
                              width={cell.bbox.w}
                              height={cell.bbox.h}
                              fill={isCellSel ? "#0F5C52" : "#1D4ED8"}
                              fillOpacity={isCellSel ? 0.22 : 0.04}
                              stroke={isCellSel ? "#0F5C52" : "#1D4ED8"}
                              strokeWidth={isCellSel ? 3.5 : 1.5}
                              onClick={() =>
                                onSelect({ kind: "table-cell", blockId: blk.id, row: cell.row, col: cell.col })
                              }
                            />
                          );
                        })}
                      </g>
                    );
                  }

                  if (blk.type === "columns") {
                    return (
                      <g key={blk.id}>
                        {blk.columns.map((col, colIdx) =>
                          col.map((item) => {
                            const isSel =
                              selection?.kind === "column-item" &&
                              selection.blockId === blk.id &&
                              selection.itemId === item.id;
                            return (
                              <rect
                                key={item.id}
                                className="overlay-rect"
                                x={item.bbox.x}
                                y={item.bbox.y}
                                width={item.bbox.w}
                                height={item.bbox.h}
                                fill={isSel ? "#0F5C52" : "#D97706"}
                                fillOpacity={isSel ? 0.22 : 0.08}
                                stroke={isSel ? "#0F5C52" : "#D97706"}
                                strokeWidth={isSel ? 3.5 : 1.8}
                                onClick={() =>
                                  onSelect({
                                    kind: "column-item",
                                    blockId: blk.id,
                                    colIndex: colIdx,
                                    itemId: item.id,
                                  })
                                }
                              />
                            );
                          })
                        )}
                      </g>
                    );
                  }

                  if (blk.type === "divider") return null;

                  const isSel = selection?.kind === "block" && selection.blockId === blk.id;
                  const lowConf = blk.runs[0]?.confidence !== undefined && blk.runs[0].confidence < 75;
                  const strokeCol = isSel ? "#0F5C52" : lowConf ? "#D97706" : "#0F5C52";

                  return (
                    <rect
                      key={blk.id}
                      className="overlay-rect"
                      x={blk.bbox.x}
                      y={blk.bbox.y}
                      width={blk.bbox.w}
                      height={blk.bbox.h}
                      fill={strokeCol}
                      fillOpacity={isSel ? 0.2 : 0.06}
                      stroke={strokeCol}
                      strokeWidth={isSel ? 3.5 : 1.8}
                      onClick={() => onSelect({ kind: "block", blockId: blk.id })}
                    />
                  );
                })}
              </svg>
            )}
          </div>
        ) : (
          <div className="empty-hint">Không có ảnh xem trước.</div>
        )}
      </div>
    </div>
  );
};
