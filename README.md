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
<img width="1536" height="1024" alt="image" src="https://github.com/user-attachments/assets/a5b3b92a-be45-4f0a-9111-6ac8aa55bd1c" />

Ví dụ:

Sản phẩm A còn 20 sản phẩm

Nhu cầu tháng tới dự kiến 150 sản phẩm

AI đề xuất nhập thêm 130 sản phẩm
Phát hiện bất thường

Ví dụ:

Doanh thu giảm đột ngột

Đơn hàng tăng bất thường

Một sản phẩm bán quá mạnh

# 6. Yêu cầu phi chức năng

### Hiệu năng
Hỗ trợ 100 người dùng đồng thời.

### Bảo mật
JWT Authentication

Mã hóa mật khẩu BCrypt

Khả năng mở rộng

### Docker

Microservice-ready

Khả năng triển khai

Ubuntu Server

Nginx Reverse Proxy

HTTPS

# 7. Công nghệ dự kiến
### Thành phần	Công nghệ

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

# 8. Kiến trúc hệ thống
<img width="1536" height="1024" alt="image" src="https://github.com/user-attachments/assets/49b36492-328d-4d41-b5fa-614c906cbcee" />


# I. THIẾT KẾ HỆ THỐNG

Đây là phần rất quan trọng trong đồ án Kỹ thuật phần mềm.

Bao gồm:

ERD hoàn chỉnh.


Thiết kế Database.

Class Diagram.

Sequence Diagram.

Activity Diagram.

Thiết kế API.

Thiết kế kiến trúc thư mục dự án.

## 2.1 THIẾT KẾ CƠ SỞ DỮ LIỆU (ERD)
<img width="1536" height="1024" alt="image" src="https://github.com/user-attachments/assets/a47cd0a1-0ebf-407c-a8a7-9c43a2542548" />

roles
  |
users
  |
orders
  |
order_items
  |
products
  |
categories
  |
suppliers

customers
  |
orders

products
  |
inventory_transactions

customers
  |
customer_segments

## 2.2 THIẾT KẾ API

Ví dụ:
```
Authentication
POST   /api/auth/login
POST   /api/auth/logout
POST   /api/auth/refresh
GET    /api/auth/me
Products
GET    /api/products
POST   /api/products
PUT    /api/products/{id}
DELETE /api/products/{id}
Customers
GET    /api/customers
POST   /api/customers
PUT    /api/customers/{id}
DELETE /api/customers/{id}
Orders
GET    /api/orders
POST   /api/orders
GET    /api/orders/{id}
AI
GET /api/ai/forecast
GET /api/ai/customer-segments
GET /api/ai/anomalies
POST /api/ai/chat
```

## 2.3 CẤU TRÚC THƯ MỤC DỰ ÁN
```
sales-ai-system/
├── backend/
│
├── frontend/
│
├── ai-service/
│
├── database/
│
├── nginx/
│
├── docker/
│
├── docs/
│
├── deployment/
│
└── scripts/
```
#### Class Diagram tổng thể (Overall Class Diagram)
<img width="1850" height="690" alt="image" src="https://github.com/user-attachments/assets/98b63be1-aa95-4686-9d48-d5a6232cde1f" />
