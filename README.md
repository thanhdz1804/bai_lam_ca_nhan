# bai_lam_ca_nhan
# 1. Tên đề tài đề xuất
Xây dựng hệ thống phân tích dữ liệu bán hàng và hỗ trợ ra quyết định sử dụng trí tuệ nhân tạo
Tên tiếng Anh:
Development of an AI-powered Sales Analytics and Decision Support System


# 2. Bài toán thực tế

Các doanh nghiệp vừa và nhỏ hiện nay thường gặp các vấn đề:
Không biết sản phẩm nào bán chạy.
Không dự đoán được nhu cầu nhập hàng.
Không phân loại được khách hàng.
Báo cáo doanh thu còn thủ công.
Không phát hiện được các bất thường trong kinh doanh.
Chưa tận dụng AI để hỗ trợ ra quyết định.
Hệ thống của chúng ta sẽ giải quyết các vấn đề đó.

# 3. Mục tiêu hệ thống
Mục tiêu quản lý
Quản lý sản phẩm
Quản lý khách hàng
Quản lý đơn hàng
Quản lý kho
Quản lý nhân viên
Quản lý nhà cung cấp
Mục tiêu phân tích
Phân tích doanh thu
Phân tích lợi nhuận
Phân tích khách hàng
Phân tích tồn kho
Mục tiêu AI
Dự báo doanh thu
Dự báo nhu cầu nhập hàng
Phân nhóm khách hàng
Phát hiện bất thường
Chat AI hỗ trợ quản lý

# 4. Đối tượng sử dụng
## 1. Administrator

Quyền:
Quản lý hệ thống
Quản lý người dùng
Phân quyền
Xem toàn bộ báo cáo

## 2. Manager

Quyền:
Quản lý bán hàng
Xem dashboard
Xem dự báo AI
Xem báo cáo

## 3. Employee

Quyền:

Tạo đơn hàng
Quản lý khách hàng
Cập nhật kho

# 5. Chức năng hệ thống
Module xác thực
Đăng nhập
Đăng xuất
Đổi mật khẩu
Quên mật khẩu
Module người dùng
CRUD người dùng
Phân quyền
Module sản phẩm
CRUD sản phẩm
Quản lý danh mục
Quản lý giá
Quản lý tồn kho
Module khách hàng
CRUD khách hàng
Lịch sử mua hàng
Module đơn hàng
Tạo đơn hàng
Cập nhật trạng thái
Thanh toán
Hóa đơn
Module Dashboard
Doanh thu theo ngày
Doanh thu theo tháng
Top sản phẩm
Top khách hàng
Module AI
Dự báo doanh thu

Input:

Lịch sử bán hàng

Output:

Doanh thu 30 ngày tới
Phân nhóm khách hàng

Output:

VIP
Khách hàng trung thành
Khách hàng mới
Khách hàng có nguy cơ rời bỏ
Gợi ý nhập hàng

Ví dụ:

Sản phẩm A còn 20 sản phẩm

Nhu cầu tháng tới dự kiến 150 sản phẩm

AI đề xuất nhập thêm 130 sản phẩm
Phát hiện bất thường

Ví dụ:

Doanh thu giảm đột ngột

Đơn hàng tăng bất thường

Một sản phẩm bán quá mạnh
6. Yêu cầu phi chức năng
Hiệu năng
Hỗ trợ 100 người dùng đồng thời.
Bảo mật
JWT Authentication
Mã hóa mật khẩu BCrypt
Khả năng mở rộng
Docker
Microservice-ready
Khả năng triển khai
Ubuntu Server
Nginx Reverse Proxy
HTTPS
7. Công nghệ dự kiến
Thành phần	Công nghệ
Frontend	React + Vite
Backend	FastAPI
Database	PostgreSQL
ORM	SQLAlchemy
AI	Scikit-learn + XGBoost
Dashboard	ECharts
Deploy	Docker Compose
Reverse Proxy	Nginx
Server	Ubuntu
Version Control	Git
8. Kiến trúc hệ thống
Người dùng
    │
React Frontend
    │
Nginx Reverse Proxy
    │
FastAPI Backend
    │
PostgreSQL Database
    │
AI Engine
    │
Dashboard
9. Điểm ăn điểm với hội đồng

✅ Có đầy đủ kiến thức Kỹ thuật phần mềm.

✅ Có AI và Khoa học dữ liệu.

✅ Có Docker và triển khai thực tế.

✅ Có Domain và HTTPS.

✅ Có Dashboard doanh nghiệp.

✅ Có API chuẩn RESTful.

✅ Có thể trình diễn trực tiếp trên Internet.

Nhiệm vụ của bạn trước khi sang bước tiếp theo

Hãy trả lời 4 câu hỏi này:

1.

Bạn muốn làm theo hướng:

A. Website quản lý bán hàng tổng quát
B. Chuỗi cửa hàng thời trang (ví dụ giống DirtyCoins)
C. Nhà sách
D. Điện thoại - điện tử
E. Khác
2.
Frontend bạn muốn dùng:
React
Vue
HTML Template truyền thống
3.
Database:
PostgreSQL
SQL Server
4
Bạn muốn AI Chat hoạt động bằng:

Gọi API GPT/Qwen
Chỉ dùng Machine Learning nội bộ
Kết hợp cả hai

Sau khi bạn trả lời 4 câu hỏi này, chúng ta sẽ sang Giai đoạn 1.2: Phân tích Use Case và thiết kế sơ đồ hệ thống.
