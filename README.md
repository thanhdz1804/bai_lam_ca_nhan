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
![anh](1.png)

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
![anh](2.png)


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
![anh](3.png)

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
![anh](4.png)

#### Sequence Diagram — Quy trình tạo đơn hàng
![anh](5.png)

#### Activity Diagram — Tạo đơn hàng
![anh](6.png)

#### Sinh SQL tạo bảng

Ví dụ cho PostgreSQL.
```
roles
CREATE TABLE roles (
    id SERIAL PRIMARY KEY,
    role_name VARCHAR(50) UNIQUE NOT NULL,
    description TEXT
);
users
CREATE TABLE users (
    id SERIAL PRIMARY KEY,
    username VARCHAR(100) UNIQUE NOT NULL,
    email VARCHAR(255) UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    full_name VARCHAR(255),
    phone VARCHAR(20),
    status BOOLEAN DEFAULT TRUE,
    role_id INTEGER REFERENCES roles(id),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
customers
CREATE TABLE customers (
    id SERIAL PRIMARY KEY,
    customer_code VARCHAR(50),
    full_name VARCHAR(255),
    phone VARCHAR(20),
    loyalty_point INTEGER DEFAULT 0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
categories
CREATE TABLE categories (
    id SERIAL PRIMARY KEY,
    category_name VARCHAR(255)
);
suppliers
CREATE TABLE suppliers (
    id SERIAL PRIMARY KEY,
    supplier_name VARCHAR(255),
    phone VARCHAR(20)
);
products
CREATE TABLE products (
    id SERIAL PRIMARY KEY,
    product_code VARCHAR(50),
    product_name VARCHAR(255),
    price DECIMAL(15,2),
    stock_quantity INTEGER,
    reorder_level INTEGER,
    category_id INTEGER REFERENCES categories(id),
    supplier_id INTEGER REFERENCES suppliers(id)
);
orders
CREATE TABLE orders (
    id SERIAL PRIMARY KEY,
    order_code VARCHAR(50),
    customer_id INTEGER REFERENCES customers(id),
    employee_id INTEGER REFERENCES users(id),
    total_amount DECIMAL(15,2),
    order_date TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    status VARCHAR(50)
);
order_items
CREATE TABLE order_items (
    id SERIAL PRIMARY KEY,
    order_id INTEGER REFERENCES orders(id),
    product_id INTEGER REFERENCES products(id),
    quantity INTEGER,
    unit_price DECIMAL(15,2),
    subtotal DECIMAL(15,2)
);
inventory_transactions
CREATE TABLE inventory_transactions (
    id SERIAL PRIMARY KEY,
    product_id INTEGER REFERENCES products(id),
    quantity INTEGER,
    transaction_type VARCHAR(50),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
audit_logs
CREATE TABLE audit_logs (
    id SERIAL PRIMARY KEY,
    user_id INTEGER REFERENCES users(id),
    action VARCHAR(255),
    table_name VARCHAR(255),
    timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
```
