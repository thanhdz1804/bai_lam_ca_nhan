import React, { useRef, useState } from "react";
import { FileCheck2, FileSpreadsheet, ImagePlus, Sparkles } from "lucide-react";

interface UploadDropzoneProps {
  lang: string;
  autoDeskew: boolean;
  removeShadow: boolean;
  autoPerspective: boolean;
  onChangeLang: (lang: string) => void;
  onChangeAutoDeskew: (v: boolean) => void;
  onChangeRemoveShadow: (v: boolean) => void;
  onChangeAutoPerspective: (v: boolean) => void;
  onSelectFile: (file: File) => void;
  onRunSample: (sample: "invoice" | "leave_form") => void;
  disabled?: boolean;
}

export const UploadDropzone: React.FC<UploadDropzoneProps> = ({
  lang,
  autoDeskew,
  removeShadow,
  autoPerspective,
  onChangeLang,
  onChangeAutoDeskew,
  onChangeRemoveShadow,
  onChangeAutoPerspective,
  onSelectFile,
  onRunSample,
  disabled,
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);

  const handleFiles = (files: FileList | null) => {
    if (!files || files.length === 0 || disabled) return;
    const f = files[0];
    if (f.type.startsWith("image/") || /\.(png|jpe?g|webp|bmp|tiff?)$/i.test(f.name)) {
      onSelectFile(f);
    }
  };

  return (
    <section className="landing-stage">
      <div className="landing-card">
        <div className="landing-header">
          <h1>Chuyển ảnh tài liệu thành Word &amp; Excel chuẩn 99–100%</h1>
          <p>
            Xử lý hoàn toàn <strong>Offline trên máy</strong> bằng OpenCV + Tesseract OCR tiếng Việt:
            tự khử bóng tối ảnh chụp điện thoại, làm phẳng góc nghiêng, tách bảng biểu (viền đầy đủ &amp; kẻ ngang),
            ô gộp, màu nền, đậm/nghiêng từng đoạn và kiểm toán công thức số liệu.
          </p>
        </div>

        <div
          id="clone-upload-dropzone"
          className={`dropzone ${dragging ? "dragging" : ""}`}
          role="button"
          tabIndex={0}
          onClick={() => !disabled && inputRef.current?.click()}
          onKeyDown={(e) => {
            if ((e.key === "Enter" || e.key === " ") && !disabled) inputRef.current?.click();
          }}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            handleFiles(e.dataTransfer.files);
          }}
        >
          <input
            ref={inputRef}
            id="clone-file-input"
            type="file"
            accept="image/png,image/jpeg,image/webp,image/bmp,image/tiff"
            style={{ display: "none" }}
            onChange={(e) => {
              handleFiles(e.target.files);
              e.target.value = "";
            }}
          />
          <div className="dropzone-icon">
            <ImagePlus size={24} />
          </div>
          <p className="dropzone-title">Kéo thả ảnh vào đây, bấm để chọn tệp, hoặc dán trực tiếp (Ctrl+V)</p>
          <p className="dropzone-hint">Hỗ trợ ảnh chụp điện thoại, ảnh scan, ảnh chụp màn hình Excel/Word (PNG, JPG, WEBP, BMP)</p>
        </div>

        <div className="ocr-options-row">
          <div className="option-group">
            <label className="checkbox-label">
              <span>Ngôn ngữ OCR:</span>
              <select
                id="select-ocr-lang"
                className="select-input"
                value={lang}
                onChange={(e) => onChangeLang(e.target.value)}
              >
                <option value="vie+eng">Tiếng Việt + Tiếng Anh (Khuyên dùng)</option>
                <option value="vie">Chỉ Tiếng Việt</option>
                <option value="eng">Chỉ Tiếng Anh</option>
              </select>
            </label>

            <label className="checkbox-label">
              <input
                id="chk-auto-deskew"
                type="checkbox"
                checked={autoDeskew}
                onChange={(e) => onChangeAutoDeskew(e.target.checked)}
              />
              <span>Tự cân thẳng ảnh nghiêng</span>
            </label>

            <label className="checkbox-label">
              <input
                id="chk-remove-shadow"
                type="checkbox"
                checked={removeShadow}
                onChange={(e) => onChangeRemoveShadow(e.target.checked)}
              />
              <span>Khử bóng tối ảnh chụp</span>
            </label>

            <label className="checkbox-label">
              <input
                id="chk-auto-perspective"
                type="checkbox"
                checked={autoPerspective}
                onChange={(e) => onChangeAutoPerspective(e.target.checked)}
              />
              <span>Làm phẳng 4 góc giấy</span>
            </label>
          </div>
        </div>

        <div className="samples-bar">
          <span className="samples-label">
            <Sparkles size={14} style={{ verticalAlign: "-2px", marginRight: 6 }} />
            Thử ngay bộ mẫu tiếng Việt Offline chuẩn 99%:
          </span>
          <div className="samples-actions">
            <button
              id="btn-sample-invoice"
              type="button"
              className="btn btn-sm"
              disabled={disabled}
              onClick={() => onRunSample("invoice")}
            >
              <FileSpreadsheet size={14} />
              Thử Hóa đơn GTGT (Bảng + Màu)
            </button>
            <button
              id="btn-sample-leave"
              type="button"
              className="btn btn-sm"
              disabled={disabled}
              onClick={() => onRunSample("leave_form")}
            >
              <FileCheck2 size={14} />
              Thử Đơn xin nghỉ phép (Serif)
            </button>
          </div>
        </div>
      </div>
    </section>
  );
};
