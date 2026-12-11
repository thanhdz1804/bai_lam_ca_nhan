# DocClone Studio v2.1 — Desktop App Offline (Ảnh → Word/Excel & Tự Điền File Mẫu)

Ứng dụng Desktop đa nền tảng (**Electron + React TypeScript**) tích hợp bộ máy xử lý ảnh **100% Offline** bằng **OpenCV + Tesseract OCR tiếng Việt (`vie+eng`)**, hỗ trợ đóng gói thành file cài đặt **Windows `.exe` (NSIS Setup & Portable `.exe`)**.

---

## Hai chế độ chính

### 1. Tái tạo y hệt từ ảnh (Form & Kiểu chữ → Word `.docx` / Excel `.xlsx`)
- **Tiền xử lý ảnh thông minh**:
  - Tự cân thẳng ảnh bị nghiêng (**Hough Line Deskew**).
  - Tự **khử bóng tối ảnh chụp điện thoại** (Shadow Removal) và tùy chọn **làm phẳng 4 góc trang giấy** (Perspective Flatten).
  - Xoay nhanh 90° & quét lại OCR trực tiếp trên ảnh.
- **Nhận diện chính xác bố cục & bảng biểu**:
  - Tách cả bảng viền đầy đủ (kể cả lưới xám nhạt Excel) lẫn **bảng chỉ có đường kẻ ngang**, **ô gộp (`rowspan` / `colspan`)**, màu nền ô, viền bảng.
  - Nhận diện bố cục **2 cột không khung** (Quốc hiệu/Tiêu ngữ, đầu trang hóa đơn, chữ ký), đường kẻ phân cách, vùng logo/con dấu tách nền trong suốt.
- **Tái tạo đúng kiểu chữ & định dạng hỗn hợp**:
  - Phân tích cỡ chữ (`pt`), **Bold** (Distance Transform), *Italic*, <u>Underline</u>, màu chữ `#RRGGBB`, căn lề, phân nhóm font (`Times New Roman` / `Arial` / `Courier New`).
  - Hỗ trợ **định dạng hỗn hợp trên cùng 1 dòng** (ví dụ: **Số hóa đơn:** đen đậm + **HD-2026-0842** đỏ đậm).
- **Kiểm toán số liệu thông minh & So sánh 1:1**:
  - Tự kiểm tra `SL × Đơn giá = Thành tiền` và `SUM(Thành tiền) = Tổng cộng`, tự phục hồi lỗi đọc nhầm chữ số khi phép tính khớp chính xác.
  - Thanh trượt **So sánh 1:1** phủ mờ ảnh gốc trực tiếp lên trang A4 để đối chiếu.
- **Xuất đa định dạng**: Word (`.docx`), Excel (`.xlsx` kèm công thức `=SUM(...)`), Bản in HTML/A4 (`.html`), và Dữ liệu JSON (`.json`).

### 2. Tự điền thông minh vào File Mẫu có sẵn (Theo Tên trường & Tiêu đề cột)
- Không cần sửa file trước hay gắn thẻ đặc biệt — nhận diện tự nhiên nhiều dạng file Word/Excel có sẵn:
  - **Word (`.docx`)**: Thẻ `{{tag}}` / `[[tag]]`, dòng chấm điền tay (`Họ và tên: .........` — hỗ trợ **nhiều trường trên cùng 1 dòng**), nhãn kết thúc bằng `:` (`Đơn vị:`), ô bảng 2 cột trống, và **bảng danh sách nhiều cột** (tự thêm dòng vào bảng Word & tự đánh `STT`).
  - **Excel (`.xlsx`)**: Hàng tiêu đề cột (tự tìm dòng trống tiếp theo **sau dữ liệu cũ**, giữ nguyên dữ liệu & định dạng sẵn có, tự tăng `STT`), ô cạnh nhãn (`Khách hàng:`), và thẻ `{{tag}}`.
- **Tự khớp cả bảng nhiều dòng từ ảnh**: Nếu ảnh chụp có bảng sản phẩm/danh sách (ví dụ 4 dòng hàng hóa), hệ thống tự đối chiếu tên cột trên ảnh với tiêu đề cột trong file Excel/Word đích để ghi tiếp đủ từng dòng theo đúng cột tương ứng.
- Hỗ trợ gửi **nhiều ảnh cùng lúc** hoặc **lấy nhanh dữ liệu từ ảnh đang mở ở Chế độ 1**.

---

## Đóng gói thành file cài đặt `.exe` trên Windows

Chạy **1 lệnh PowerShell** tại thư mục gốc dự án trên Windows 10/11:
```powershell
.\scripts\build-windows.ps1
```
Output tạo trong thư mục `release/`:
- **`DocClone Studio-2.0.0-win-x64.exe`** (Trình cài đặt NSIS Wizard Tiếng Việt, shortcut Desktop & Start Menu, tích hợp sẵn `docclone-engine.exe` + logo app riêng).
- **`DocClone Studio-2.0.0-Portable.exe`** (Bản chạy liền không cần cài đặt).

Chi tiết đầy đủ từng chức năng & luồng xử lý xem thêm trong [BAO_CAO_CHUC_NANG.md](file:///home/antigravity/thanhdz1804/bai_lam_ca_nhan/BAO_CAO_CHUC_NANG.md).
