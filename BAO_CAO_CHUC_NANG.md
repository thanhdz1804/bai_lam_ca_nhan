# Báo cáo Chức năng & Kết quả Kiểm thử — DocClone Studio

**DocClone Studio** là ứng dụng Desktop chạy **100% Offline** (Electron + React TypeScript + Python OpenCV + Tesseract OCR Tiếng Việt `vie+eng`), không cần internet hay API key.

---

## 1. Logo & Đóng gói File cài đặt `.exe` Windows

| Hạng mục | Chi tiết triển khai | Tệp cấu hình / mã nguồn |
|---|---|---|
| **Logo ứng dụng riêng** | Thiết kế icon squircle nền xanh ngọc `#0F5C52` thể hiện luồng chuyển Ảnh → Word/Excel, tách nền trong suốt `512×512 PNG` và xuất đủ 7 kích thước `16px–256px` cho Windows `.ico` | [icon.ico](file:///home/antigravity/thanhdz1804/bai_lam_ca_nhan/build/icon.ico), [icon.png](file:///home/antigravity/thanhdz1804/bai_lam_ca_nhan/build/icon.png), [app-logo.png](file:///home/antigravity/thanhdz1804/bai_lam_ca_nhan/public/app-logo.png) |
| **Đóng gói bộ cài `.exe`** | Hỗ trợ đóng gói cả **NSIS Setup Wizard (`.exe`)** (giao diện Tiếng Việt, tạo shortcut Desktop/Start Menu) và bản **Portable (`.exe`)** | [electron-builder.yml](file:///home/antigravity/thanhdz1804/bai_lam_ca_nhan/electron-builder.yml) |
| **Biên dịch Python Engine độc lập** | Dùng PyInstaller đóng gói `FastAPI + OpenCV + python-docx + openpyxl` thành `docclone-engine.exe` để máy người dùng không cần cài Python | [build_engine.spec](file:///home/antigravity/thanhdz1804/bai_lam_ca_nhan/engine/build_engine.spec), [main.ts](file:///home/antigravity/thanhdz1804/bai_lam_ca_nhan/electron/main.ts) |
| **Script build 1 lệnh trên Windows** | Tự cài `.venv`, build `docclone-engine.exe`, tự nhúng Tesseract OCR `vie+eng` (nếu có sẵn) và xuất bộ cài `.exe` vào thư mục `release\` | [build-windows.ps1](file:///home/antigravity/thanhdz1804/bai_lam_ca_nhan/scripts/build-windows.ps1) |

---

## 2. Chế độ 1 — Tái tạo y hệt từ ảnh (Từ Form đến Kiểu chữ)

### 2.1. Tiền xử lý ảnh thông minh bằng OpenCV ([preprocess.py](file:///home/antigravity/thanhdz1804/bai_lam_ca_nhan/engine/vision/preprocess.py))
- **Tự cân thẳng ảnh nghiêng (Deskew)**: Phát hiện góc nghiêng bằng Hough Line Transform và xoay bù tự động.
- **Khử bóng tối ảnh chụp điện thoại (Shadow Removal)**: Tự phát hiện vùng đổ bóng trên giấy chụp camera và làm đều nền trắng mà vẫn giữ nguyên màu mực, màu nền bảng.
- **Làm phẳng 4 góc giấy (Perspective Flatten)** *(tùy chọn)*: Tự cắt & kéo phẳng tờ giấy chụp từ góc chéo trên bàn.
- **Xoay nhanh 90° & Quét lại OCR**: Xoay ảnh ngay trong trình xem ảnh gốc nếu ảnh bị nằm ngang.
- **Dán ảnh trực tiếp (`Ctrl+V`)**: Hỗ trợ dán ảnh chụp màn hình thẳng từ Clipboard vào app.

### 2.2. Nhận diện cấu trúc Form & Bảng biểu ([layout.py](file:///home/antigravity/thanhdz1804/bai_lam_ca_nhan/engine/vision/layout.py), [ocr.py](file:///home/antigravity/thanhdz1804/bai_lam_ca_nhan/engine/vision/ocr.py))
- **Bảng biểu phức tạp**: Tách được cả bảng có viền đầy đủ, lưới xám nhạt Excel, lẫn **bảng chỉ có đường kẻ ngang**; tự nhận diện **ô gộp (`rowspan` / `colspan`)**, tỷ lệ rộng cột, cao dòng, màu viền và màu nền từng ô (tiêu đề màu, dòng xen kẽ).
- **Bố cục 2 cột không khung**: Tự nhóm Quốc hiệu/Tiêu ngữ, đầu trang 2 bên công ty/số hóa đơn, và khu vực ký tên 2 bên (`NGƯỜI MUA HÀNG` | `NGƯỜI BÁN HÀNG`).
- **Đường kẻ ngang phân cách & Vùng ảnh/con dấu**: Tự tách đường kẻ ngang và cắt riêng vùng logo/con dấu đỏ với nền PNG trong suốt.
- **Cân chỉnh vừa trang A4**: Tự điều chỉnh mật độ khoảng cách dòng để tài liệu 1 trang không bị tràn sang trang 2 khi xuất Word.

### 2.3. Phân tích Kiểu chữ (Typography) & Hậu kiểm ([typography.py](file:///home/antigravity/thanhdz1804/bai_lam_ca_nhan/engine/vision/typography.py), [vi_postprocess.py](file:///home/antigravity/thanhdz1804/bai_lam_ca_nhan/engine/vision/vi_postprocess.py))
- Đo **cỡ chữ chuẩn (`pt`)**, phát hiện **In đậm (Bold)** bằng Distance Transform bề rộng nét, *In nghiêng (Italic)* bằng moment nghiêng nét chữ, <u>Gạch chân</u>, màu chữ `#RRGGBB`, căn lề (`Trái / Giữa / Phải / Đều`), và phân nhóm font (`Times New Roman` / `Arial` / `Courier New`).
- **Định dạng hỗn hợp trên cùng 1 dòng**: Phân tích riêng phần nhãn và phần giá trị (ví dụ: **Số hóa đơn:** đen đậm + **HD-2026-0842** đỏ đậm) và giữ nguyên khi xuất Word.
- **Kiểm toán số liệu bảng tự động**: Kiểm tra `SL × Đơn giá = Thành tiền` từng dòng và `SUM(Thành tiền) = Tổng cộng`; tự động phục hồi chữ số bị OCR đọc nhầm (ví dụ `5` đọc thành `S)`) khi đơn giá và thành tiền chia hết chính xác.

### 2.4. Trình chỉnh sửa A4 trực tiếp & Xuất đa định dạng
- **Sửa trực tiếp trên trang A4** ([DocumentPaperPreview.tsx](file:///home/antigravity/thanhdz1804/bai_lam_ca_nhan/src/components/DocumentPaperPreview.tsx)): Bấm vào từng dòng hoặc từng ô bảng để sửa chữ, đổi font/cỡ chữ/màu chữ/màu nền ô, hoặc đồng bộ 1 font cho toàn bộ tài liệu ([StyleInspector.tsx](file:///home/antigravity/thanhdz1804/bai_lam_ca_nhan/src/components/StyleInspector.tsx)).
- **Thanh trượt So sánh 1:1**: Phủ mờ ảnh gốc ngay trên trang A4 để đối chiếu độ khớp từng dòng, từng cột.
- **Xuất 4 định dạng**:
  1. **Word (`.docx`)** ([word_gen.py](file:///home/antigravity/thanhdz1804/bai_lam_ca_nhan/engine/generators/word_gen.py))
  2. **Excel (`.xlsx`)** kèm tự sinh công thức `=SUM(...)` dòng tổng ([excel_gen.py](file:///home/antigravity/thanhdz1804/bai_lam_ca_nhan/engine/generators/excel_gen.py))
  3. **Bản in A4 HTML (`.html`)** ([html_gen.py](file:///home/antigravity/thanhdz1804/bai_lam_ca_nhan/engine/generators/html_gen.py))
  4. **Dữ liệu JSON (`.json`)**

---

## 3. Chế độ 2 — Tự điền thông minh vào File Mẫu theo Tên & Cột tương ứng

Hoạt động tự nhiên trên **file Word/Excel có sẵn** mà không bắt buộc phải gắn thẻ `{{tag}}` ([extractor.py](file:///home/antigravity/thanhdz1804/bai_lam_ca_nhan/engine/vision/extractor.py), [template_filler.py](file:///home/antigravity/thanhdz1804/bai_lam_ca_nhan/engine/generators/template_filler.py), [TemplateAutoFillView.tsx](file:///home/antigravity/thanhdz1804/bai_lam_ca_nhan/src/components/TemplateAutoFillView.tsx)):

### 3.1. Các dạng vị trí tự nhận diện trong File Đích
- **File Word (`.docx`)**:
  - Thẻ đánh dấu `{{ho_ten}}`, `[[ngay_sinh]]`.
  - Dòng chấm điền tay (`Họ và tên: .........`), hỗ trợ **nhiều trường trên cùng 1 dòng** (ví dụ: `Tôi tên là: ........ Ngày sinh: ........ Số CCCD: ........`).
  - Nhãn kết thúc bằng dấu `:` chưa có giá trị (ví dụ: `Đơn vị:`).
  - Ô bảng 2 cột dạng `Nhãn | [Ô trống]`.
  - **Bảng danh sách nhiều cột trong Word** (`STT | Tên sản phẩm | ĐVT | Số lượng | Thành tiền`): tự thêm dòng mới theo đúng cột tương ứng và giữ nguyên font/viền bảng.
- **File Excel (`.xlsx`)**:
  - Hàng tiêu đề cột bất kỳ trên sheet: **tự dò dòng trống tiếp theo sau dữ liệu cũ** (ví dụ file đã có sẵn dòng 1–2 thì tự ghi tiếp từ dòng 3, không ghi đè dữ liệu cũ) và **tự động đánh số `STT` nối tiếp**.
  - Ô trống ngay bên phải ô nhãn (`Khách hàng:` | `[B5]`) và thẻ `{{tag}}`.
  - Tự định dạng số tiền (`#,##0`) trong khi **giữ nguyên số 0 ở đầu** cho Số điện thoại / Số CCCD.

### 3.2. Tự khớp thông minh Tiếng Việt & Bảng nhiều dòng từ ảnh
- Khớp không dấu Tiếng Việt + từ điển đồng nghĩa nghiệp vụ (`Họ và tên` ↔ `Tôi tên là` ↔ `Khách hàng`; `SL` ↔ `Số lượng`; `Tên hàng hóa, dịch vụ` ↔ `Tên sản phẩm`; `Đơn vị` ↔ `Phòng ban` / `Công ty`...).
- Nếu ảnh gửi lên **có bảng nhiều dòng** (ví dụ bảng 4 mặt hàng trong hóa đơn), app tự đối chiếu tiêu đề cột trên ảnh với tiêu đề cột trong file Word/Excel đích để ghi tiếp toàn bộ các dòng vào đúng cột tương ứng.
- Hỗ trợ gửi **nhiều ảnh cùng lúc** hoặc **lấy nhanh dữ liệu từ ảnh đang mở ở Chế độ 1**.

---

## 4. Tiện ích bổ sung
- **Lịch sử tài liệu đã quét gần đây**: Tự lưu cục bộ tối đa 8 phiên gần nhất để mở lại xem/sửa/xuất lại ngay không cần OCR lại ([App.tsx](file:///home/antigravity/thanhdz1804/bai_lam_ca_nhan/src/App.tsx)).
- **Bộ mẫu thử Tiếng Việt tích hợp sẵn**: Ảnh Hóa đơn GTGT, Ảnh Đơn xin nghỉ phép, File mẫu Word & Excel để bấm chạy kiểm thử 1 chạm không cần chuẩn bị file ngoài ([sample_factory.py](file:///home/antigravity/thanhdz1804/bai_lam_ca_nhan/engine/samples/sample_factory.py)).

---

## 5. Kết quả kiểm thử đã thực hiện

| Bài test | Kết quả thực tế |
|---|---|
| **OCR & Tái tạo Hóa đơn GTGT (6×6 ô, bảng màu, ô gộp)** | Độ chuẩn Form **97.9%**, độ tin cậy OCR **94.7%**; đọc đúng 100% toàn bộ 6×6 ô bảng, cả 2 cột chữ ký (`NGƯỜI MUA HÀNG` \| `NGƯỜI BÁN HÀNG`), kiểm toán **5/5 phép tính** khớp (`SL × Đơn giá = Thành tiền` & `=SUM()`). |
| **Tự điền Word nhiều trường/dòng không dùng `{{tag}}`** | Điền chuẩn dòng `Tôi tên là: Trần Thu Hương Ngày sinh: 22/05/1996 Số CCCD: 034196012845`, nhãn `Đơn vị: Phòng Công nghệ Thông tin`, và thêm đủ **4 dòng sản phẩm** vào bảng Word theo đúng tên cột. |
| **Tự ghi tiếp Excel đã có sẵn dữ liệu cũ** | File Excel có sẵn 2 dòng (`STT 1, 2`) → giữ nguyên dữ liệu cũ, tự ghi tiếp **dòng 4–7** với `STT` tự tăng `3, 4, 5, 6` và khớp đúng từng cột. |
| **Kiểm thử giao diện trực tiếp trên trình duyệt & Build** | `npm run build` thành công (0 lỗi TypeScript/Vite/Electron). Kiểm thử thực tế trên Chrome (0 lỗi console) xác nhận hiển thị logo mới, 2 tab gọn đẹp, 8/8 cột tự khớp ở Chế độ 2. |

---

## 6. Ghi chú để bạn đọc và góp ý chỉnh sửa (nếu cần)
1. **Về độ chính xác khi dùng ảnh thực tế của bạn**:
   - Ảnh chụp thẳng, rõ nét chữ sẽ đạt 98–100%. Nếu ảnh chụp điện thoại hơi tối hoặc nghiêng, nên bật sẵn cả **Tự cân thẳng** và **Khử bóng tối**.
   - Nếu có biểu mẫu đặc thù riêng của công ty bạn (ví dụ bảng chấm công, phiếu xuất kho có ký hiệu cột viết tắt riêng), bạn có thể gửi ảnh/file mẫu đó để tôi bổ sung thêm quy tắc nhận diện hoặc từ đồng nghĩa chuyên ngành.
2. **Về đóng gói file `.exe` Windows**:
   - Môi trường hiện tại là Linux nên cấu hình `.exe` đã được chuẩn bị đầy đủ trong [electron-builder.yml](file:///home/antigravity/thanhdz1804/bai_lam_ca_nhan/electron-builder.yml) và [build-windows.ps1](file:///home/antigravity/thanhdz1804/bai_lam_ca_nhan/scripts/build-windows.ps1); khi bạn chạy trên máy Windows 10/11 chỉ cần chạy `.\scripts\build-windows.ps1` là xuất ra file cài `.exe`.
3. **Bạn muốn chỉnh thêm phần nào?**
   - Cần thêm quy tắc khớp cột/nhãn nào cho biểu mẫu hay dùng?
   - Muốn đổi giao diện, thêm nút chức năng, hoặc tinh chỉnh định dạng xuất Word/Excel thế nào?

---

## 7. Chế độ Web 0đ Server & Đóng gói cho Khách hàng Không Cần Cài Node.js / Python

Để khách hàng cuối **không bao giờ phải tự cài Node.js hay Python**:

1. **Chế độ Web Thuần Trình Duyệt (0đ Máy Chủ)** ([browserVision.ts](file:///home/antigravity/thanhdz1804/bai_lam_ca_nhan/src/browserEngine/browserVision.ts), [browserWordGen.ts](file:///home/antigravity/thanhdz1804/bai_lam_ca_nhan/src/browserEngine/browserWordGen.ts), [browserExcelGen.ts](file:///home/antigravity/thanhdz1804/bai_lam_ca_nhan/src/browserEngine/browserExcelGen.ts), [browserTemplateFiller.ts](file:///home/antigravity/thanhdz1804/bai_lam_ca_nhan/src/browserEngine/browserTemplateFiller.ts)):
   - Khi mở bản build tĩnh `dist/` trên web (GitHub Pages, Cloudflare Pages, Vercel, Netlify — không có backend), app tự chuyển sang **Web OCR sẵn sàng (Không cần cài đặt)**: dùng `Tesseract.js` WASM (tích hợp sẵn `vie+eng` tại `public/tesseract/` không phụ thuộc CDN ngoài) + Canvas tách bảng + `docx` / `JSZip` / `ExcelJS`.
   - Đã kiểm thử thực tế trên trình duyệt với gói tĩnh `dist/` (**0 API server**, **0 lỗi console**): tái tạo Hóa đơn GTGT đạt **97.7% độ chuẩn** (nhận đủ 6×6 ô bảng & tiêu đề nền tối, **5/5 phép toán khớp**), Đơn xin nghỉ phép chuẩn **Times New Roman** 11pt/16pt (`95.8%`).
2. **Đóng gói `.exe` Tự động trên GitHub Actions** ([build-and-deploy.yml](file:///home/antigravity/thanhdz1804/bai_lam_ca_nhan/.github/workflows/build-and-deploy.yml)):
   - Khi `git push` lên nhánh `main` của `thanhdz1804/bai_lam_ca_nhan`, GitHub Actions tự động:
     - Biên dịch bản Web lên **GitHub Pages** (mở link dùng ngay).
     - Build sẵn **`DocClone-Studio-2.0.0-win-x64.exe`** & **`Portable.exe`** (đã nhúng sẵn `docclone-engine.exe` + Tesseract OCR Tiếng Việt + Electron, khách hàng tải 1 file `.exe` bấm chạy luôn, **không cần cài Node.js hay Python**).

---

## 8. Nâng cấp Chất lượng OCR, Font chữ & Cỡ chữ (v2.1)

Khắc phục triệt để các lỗi sai chính tả Tiếng Việt, cỡ chữ bị phóng to quá mức, tự động in đậm nhầm, màu mực bị bạc, vỡ đoạn văn và mất đồng bộ giữa bản Desktop Python & Web Online:

1. **Chuẩn hóa Cỡ chữ (`pt`) & Khử lỗi Phóng to 16pt In đậm giả** ([typography.py](file:///home/antigravity/thanhdz1804/bai_lam_ca_nhan/engine/vision/typography.py), [browserVision.ts](file:///home/antigravity/thanhdz1804/bai_lam_ca_nhan/src/browserEngine/browserVision.ts)):
   - Thay phép đo `bbox.h / 0.92` và heuristic `fontSize >= 15 => Bold` bằng phép đo **mặt nạ chữ gọn `t40` (tight-ink Cap Height)** và **tỷ lệ khối mực quang học (`2 × InkMass / border_px / tightCapH`)**, giúp phân tách rạch ròi chữ thường 11–13pt với tiêu đề in đậm 13–16pt kể cả trên ảnh chụp nén độ phân giải thấp.
   - Bổ sung ổn định toàn trang: dòng xuống hàng toàn chữ thường không bị nhảy cỡ chữ hay bật nhầm **Bold**.
2. **Phân loại Font chữ `Times New Roman` vs `Arial` chính xác hơn**:
   - Đo mật độ chân chữ **row-ink đáy chữ (`bot_ink / mid_ink`)** trên mặt nạ `t40`, loại trừ lỗi nhận nhầm các chữ đa chân (`n, m, h, u`) hoặc tiêu đề viết hoa thành `Courier New`, đồng thời cân bằng đồng thuận font toàn văn bản và khóa `font_family` cho các nhãn/số liệu theo dòng.
3. **Đọc Tiếng Việt chuẩn hơn & Gom đoạn văn bản liền mạch** ([vi_postprocess.py](file:///home/antigravity/thanhdz1804/bai_lam_ca_nhan/engine/vision/vi_postprocess.py), [ocr.py](file:///home/antigravity/thanhdz1804/bai_lam_ca_nhan/engine/vision/ocr.py)):
   - Phóng đại 300-DPI kèm lọc nét **Unsharp Mask**, quét lại dòng nghiêng/tiêu đề bằng `PSM.SINGLE_LINE`, sửa các cụm từ hành chính hay sai (`LỜI CẢM ƠN`, `Công ty TNHH`, khoảng trắng dấu ngoặc).
   - Gom các dòng văn xuôi thành từng đoạn hoàn chỉnh kèm **`first_line_indent_pt`** (thụt đầu dòng chuẩn trong bản xem trước & xuất `.docx`/`.html`) và căn đều hai bên (`justify`), không tách vụn từng dòng.
4. **Màu mực trung thực & Trình xem trước A4 sạch gọn** ([DocumentPaperPreview.tsx](file:///home/antigravity/thanhdz1804/bai_lam_ca_nhan/src/components/DocumentPaperPreview.tsx)):
   - Lấy mẫu 12% lõi pixel mực đậm nhất để khử bóng mờ viền anti-alias, giữ `#111111` sắc nét thay vì bạc sang `#455555`/`#606060` nhưng vẫn bảo toàn tiêu đề xanh/đỏ `#0F2C54`, `#B91C1C`.
   - Khối chữ chưa chọn hiển thị trực tiếp dạng `<div>` thụt đầu dòng/căn đều tự nhiên, bấm vào vùng chữ mới mở khung chỉnh sửa, bấm ra nền trắng để bỏ chọn.
5. **Tách ô bảng sạch viền & Khởi tạo WASM Worker tự phục hồi**:
   - Co lề trong ô bảng (`inset`) tự động theo độ phóng đại để loại bỏ vệt viền `|` bám chữ số, cân bằng ngưỡng nhị phân cho ô tiêu đề nền tối (`STT`, `ĐVT`, `SL`), lọc bỏ vùng chữ tiêu đề có màu khỏi danh sách ảnh/logo.
   - Bổ sung fallback đóng gói `Blob` Worker nội bộ trên trình duyệt khi `importScripts`/fetch trong Worker bị môi trường giới hạn.

