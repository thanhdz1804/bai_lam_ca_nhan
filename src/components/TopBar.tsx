import React from "react";
import {
  AlertTriangle,
  FileSpreadsheet,
  FileText,
  History,
  Layers,
  ShieldCheck,
} from "lucide-react";
import type { EngineHealth } from "../types/document";

export type AppMode = "clone" | "autofill";

interface TopBarProps {
  mode: AppMode;
  onChangeMode: (mode: AppMode) => void;
  health: EngineHealth | null;
  healthError: string | null;
  hasActiveDoc: boolean;
  onResetDoc: () => void;
  historyCount: number;
  onToggleHistory: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  mode,
  onChangeMode,
  health,
  healthError,
  hasActiveDoc,
  onResetDoc,
  historyCount,
  onToggleHistory,
}) => {
  const isReady = health?.status === "ok";

  return (
    <header className="topbar">
      <div className="brand">
        <img
          src="./app-logo.png"
          alt="DocClone Studio Logo"
          width={36}
          height={36}
          style={{ borderRadius: 9, flexShrink: 0, display: "block" }}
        />
        <div>
          <h2 className="brand-title">DocClone Studio</h2>
          <span className="brand-sub">Offline OpenCV · OCR Tiếng Việt · Word &amp; Excel</span>
        </div>
      </div>

      <nav className="mode-tabs" aria-label="Chế độ làm việc">
        <button
          id="tab-mode-clone"
          type="button"
          className={`mode-tab ${mode === "clone" ? "active" : ""}`}
          onClick={() => onChangeMode("clone")}
        >
          <Layers size={15} />
          Tái tạo y hệt (Form &amp; Chữ)
        </button>
        <button
          id="tab-mode-autofill"
          type="button"
          className={`mode-tab ${mode === "autofill" ? "active" : ""}`}
          onClick={() => onChangeMode("autofill")}
        >
          <FileSpreadsheet size={15} />
          Tự điền vào File Mẫu
        </button>
      </nav>

      <div className="topbar-right">
        <button
          id="btn-history-drawer"
          type="button"
          className="btn btn-sm"
          onClick={onToggleHistory}
          title="Xem lịch sử các tài liệu đã quét gần đây"
        >
          <History size={14} />
          Lịch sử ({historyCount})
        </button>

        {mode === "clone" && hasActiveDoc && (
          <button id="btn-new-image" type="button" className="btn btn-sm" onClick={onResetDoc}>
            <FileText size={14} />
            Ảnh mới
          </button>
        )}

        <div
          id="engine-status-badge"
          className={`engine-badge ${isReady ? "ready" : healthError ? "error" : ""}`}
          title={
            isReady
              ? `OpenCV ${health.opencv_version} · Tesseract ${health.tesseract_version} (${health.tesseract_languages.join(", ")})`
              : healthError || "Đang kết nối bộ máy OCR cục bộ..."
          }
        >
          {isReady ? <ShieldCheck size={14} /> : healthError ? <AlertTriangle size={14} /> : <span className="status-dot" />}
          <span>
            {isReady
              ? health.mode === "browser"
                ? "Web OCR sẵn sàng (Không cần cài đặt)"
                : `Desktop OCR sẵn sàng (${health.vietnamese_ready ? "VIE+ENG" : "ENG"})`
              : healthError
              ? "Chế độ Web OCR"
              : "Đang khởi tạo..."}
          </span>
        </div>
      </div>
    </header>
  );
};
