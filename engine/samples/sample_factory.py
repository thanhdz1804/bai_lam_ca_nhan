from __future__ import annotations

import io
import os
from PIL import Image, ImageDraw, ImageFont
from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.shared import Pt, RGBColor
from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side


def _load_font(style: str, size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    candidates_map = {
        "serif": [
            "/usr/share/fonts/truetype/liberation/LiberationSerif-Regular.ttf",
            "/usr/share/fonts/truetype/freefont/FreeSerif.ttf",
            "/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf",
            "C:/Windows/Fonts/times.ttf",
            "/System/Library/Fonts/Supplemental/Times New Roman.ttf",
        ],
        "serif_bold": [
            "/usr/share/fonts/truetype/liberation/LiberationSerif-Bold.ttf",
            "/usr/share/fonts/truetype/freefont/FreeSerifBold.ttf",
            "/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf",
            "C:/Windows/Fonts/timesbd.ttf",
            "/System/Library/Fonts/Supplemental/Times New Roman Bold.ttf",
        ],
        "serif_italic": [
            "/usr/share/fonts/truetype/liberation/LiberationSerif-Italic.ttf",
            "/usr/share/fonts/truetype/freefont/FreeSerifItalic.ttf",
            "C:/Windows/Fonts/timesi.ttf",
            "/System/Library/Fonts/Supplemental/Times New Roman Italic.ttf",
        ],
        "sans": [
            "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
            "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
            "C:/Windows/Fonts/arial.ttf",
            "/System/Library/Fonts/Supplemental/Arial.ttf",
        ],
        "sans_bold": [
            "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
            "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
            "C:/Windows/Fonts/arialbd.ttf",
            "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
        ],
        "sans_italic": [
            "/usr/share/fonts/truetype/liberation/LiberationSans-Italic.ttf",
            "/usr/share/fonts/truetype/freefont/FreeSansOblique.ttf",
            "C:/Windows/Fonts/ariali.ttf",
        ],
    }
    for path in candidates_map.get(style, []):
        if os.path.exists(path):
            return ImageFont.truetype(path, size=size)
    return ImageFont.load_default()


def _draw_centered(draw: ImageDraw.ImageDraw, cx: int, y: int, text: str, font, fill: str) -> None:
    bbox = draw.textbbox((0, 0), text, font=font)
    tw = bbox[2] - bbox[0]
    draw.text((cx - tw // 2, y), text, font=font, fill=fill)


def _draw_right(draw: ImageDraw.ImageDraw, rx: int, y: int, text: str, font, fill: str) -> None:
    bbox = draw.textbbox((0, 0), text, font=font)
    tw = bbox[2] - bbox[0]
    draw.text((rx - tw, y), text, font=font, fill=fill)


def generate_sample_invoice_png() -> bytes:
    """Generate a crisp realistic Vietnamese VAT Invoice image (with header, colored table, totals, serif/sans)."""
    W, H = 1240, 1754  # A4 at 150 DPI
    img = Image.new("RGB", (W, H), "#FFFFFF")
    draw = ImageDraw.Draw(img)

    f_title = _load_font("sans_bold", 38)
    f_sub = _load_font("sans_italic", 22)
    f_h2 = _load_font("sans_bold", 24)
    f_body = _load_font("sans", 22)
    f_bold = _load_font("sans_bold", 22)
    f_th = _load_font("sans_bold", 21)

    # Top 2-column header
    draw.text((90, 75), "CÔNG TY TNHH CÔNG NGHỆ MINH AN", font=f_h2, fill="#1E3A5F")
    draw.text((90, 112), "Địa chỉ: 128 Nguyễn Trãi, Thanh Xuân, Hà Nội", font=f_body, fill="#222222")
    draw.text((90, 146), "Mã số thuế: 0108924517", font=f_body, fill="#222222")
    draw.text((90, 180), "Điện thoại: 024 3856 7920", font=f_body, fill="#222222")

    draw.text((830, 75), "Mẫu số: 01GTKT0/001", font=f_bold, fill="#111111")
    draw.text((830, 112), "Số hóa đơn: HD-2026-0842", font=f_bold, fill="#B91C1C")
    draw.text((830, 146), "Ngày lập: 11/12/2026", font=f_body, fill="#222222")

    # Divider line
    draw.line([(90, 235), (1150, 235)], fill="#1E3A5F", width=3)

    # Centered Title
    _draw_centered(draw, W // 2, 265, "HÓA ĐƠN GIÁ TRỊ GIA TĂNG", f_title, "#1E3A5F")
    _draw_centered(draw, W // 2, 318, "(Bản thể hiện của hóa đơn điện tử)", f_sub, "#4B5563")

    # Customer details
    y = 385
    info_lines = [
        "Họ và tên: Nguyễn Minh Thành",
        "Đơn vị: Công ty Cổ phần Thương mại Đông Á",
        "Địa chỉ: 45 Lê Lợi, Quận 1, TP. Hồ Chí Minh",
        "Số CCCD: 001098045218",
        "Số điện thoại: 0918 456 789",
        "Email: thanh.nguyen@donga.vn",
    ]
    for line in info_lines:
        draw.text((90, y), line, font=f_body, fill="#111111")
        y += 42

    # Bordered Table
    xs = [90, 165, 575, 685, 795, 965, 1150]
    ys = [675, 740, 805, 870, 935, 1000, 1065]
    headers = ["STT", "Tên hàng hóa, dịch vụ", "ĐVT", "SL", "Đơn giá", "Thành tiền"]
    rows_data = [
        ["1", "Máy quét tài liệu tốc độ cao", "Chiếc", "2", "4.500.000", "9.000.000"],
        ["2", "Bản quyền phần mềm văn phòng", "Gói", "5", "1.200.000", "6.000.000"],
        ["3", "Dịch vụ triển khai và cài đặt", "Lần", "1", "2.500.000", "2.500.000"],
        ["4", "Bảo trì hệ thống năm 2026", "Năm", "1", "1.500.000", "1.500.000"],
    ]

    # Header shading
    draw.rectangle([(xs[0], ys[0]), (xs[-1], ys[1])], fill="#1E3A5F")
    # Zebra alternating row shading
    draw.rectangle([(xs[0], ys[2]), (xs[-1], ys[3])], fill="#F3F6FA")
    draw.rectangle([(xs[0], ys[4]), (xs[-1], ys[5])], fill="#F3F6FA")
    # Total row shading
    draw.rectangle([(xs[0], ys[5]), (xs[-1], ys[6])], fill="#E8EEF5")

    # Draw outer & inner gridlines (merge col 0..4 on last total row!)
    for r_idx, yy in enumerate(ys):
        draw.line([(xs[0], yy), (xs[-1], yy)], fill="#334155", width=2)
    for c_idx, xx in enumerate(xs):
        # Skip interior vertical lines on merged total row (between ys[5] and ys[6])
        if 1 <= c_idx <= 4:
            draw.line([(xx, ys[0]), (xx, ys[5])], fill="#334155", width=2)
        else:
            draw.line([(xx, ys[0]), (xx, ys[6])], fill="#334155", width=2)

    # Header text (white bold centered)
    for c_idx, h_txt in enumerate(headers):
        cx = (xs[c_idx] + xs[c_idx + 1]) // 2
        _draw_centered(draw, cx, ys[0] + 20, h_txt, f_th, "#FFFFFF")

    # Data rows
    for r_idx, row in enumerate(rows_data):
        ry = ys[r_idx + 1] + 20
        for c_idx, val in enumerate(row):
            if c_idx in (0, 2, 3):
                _draw_centered(draw, (xs[c_idx] + xs[c_idx + 1]) // 2, ry, val, f_body, "#111111")
            elif c_idx in (4, 5):
                _draw_right(draw, xs[c_idx + 1] - 16, ry, val, f_body, "#111111")
            else:
                draw.text((xs[c_idx] + 16, ry), val, font=f_body, fill="#111111")

    # Merged total row
    draw.text((xs[0] + 20, ys[5] + 20), "Tổng cộng tiền thanh toán (VNĐ):", font=f_bold, fill="#1E3A5F")
    _draw_right(draw, xs[-1] - 16, ys[5] + 20, "19.000.000", f_bold, "#B91C1C")

    # Footer / signatures (2-column)
    draw.text((90, 1125), "Ghi chú: Thanh toán chuyển khoản trong vòng 07 ngày kể từ ngày xuất hóa đơn.", font=f_sub, fill="#374151")

    _draw_centered(draw, 300, 1240, "NGƯỜI MUA HÀNG", f_bold, "#111111")
    _draw_centered(draw, 300, 1275, "(Ký, ghi rõ họ tên)", f_sub, "#4B5563")

    _draw_centered(draw, 930, 1240, "NGƯỜI BÁN HÀNG", f_bold, "#111111")
    _draw_centered(draw, 930, 1275, "(Ký, đóng dấu, ghi rõ họ tên)", f_sub, "#4B5563")

    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def generate_sample_leave_form_png() -> bytes:
    """Generate a formal Vietnamese Administrative Leave Form (Times New Roman / Serif style)."""
    W, H = 1240, 1754
    img = Image.new("RGB", (W, H), "#FFFFFF")
    draw = ImageDraw.Draw(img)

    f_title = _load_font("serif_bold", 38)
    f_h2 = _load_font("serif_bold", 24)
    f_body = _load_font("serif", 24)
    f_bold = _load_font("serif_bold", 24)
    f_italic = _load_font("serif_italic", 23)

    # Classic Vietnamese Quốc hiệu / Tiêu ngữ
    _draw_centered(draw, W // 2, 85, "CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM", f_h2, "#111111")
    _draw_centered(draw, W // 2, 125, "Độc lập - Tự do - Hạnh phúc", f_bold, "#111111")
    draw.line([(465, 165), (775, 165)], fill="#111111", width=2)

    _draw_centered(draw, W // 2, 235, "ĐƠN XIN NGHỈ PHÉP", f_title, "#111111")
    _draw_centered(draw, W // 2, 295, "Kính gửi: Ban Giám đốc và Phòng Nhân sự", f_italic, "#222222")

    y = 385
    lines = [
        "Họ và tên: Trần Thu Hương",
        "Ngày sinh: 22/05/1996",
        "Chức vụ: Chuyên viên Phân tích Dữ liệu",
        "Đơn vị: Phòng Công nghệ Thông tin",
        "Số CCCD: 034196012845",
        "Số điện thoại: 0987 654 321",
        "Email: huong.tran@congty.vn",
        "Từ ngày: 15/12/2026",
        "Đến ngày: 17/12/2026",
        "Số ngày: 03 ngày",
        "Lý do: Giải quyết việc gia đình và bàn giao công việc đầy đủ trước khi nghỉ.",
    ]
    for ln in lines:
        draw.text((120, y), ln, font=f_body, fill="#111111")
        y += 54

    draw.text((120, y + 25), "Tôi cam kết sẽ hoàn thành toàn bộ công việc được giao trước thời gian nghỉ phép.", font=f_body, fill="#111111")
    draw.text((120, y + 75), "Kính mong Ban Giám đốc xem xét và phê duyệt. Tôi xin chân thành cảm ơn!", font=f_body, fill="#111111")

    _draw_right(draw, 1110, y + 170, "Hà Nội, ngày 11 tháng 12 năm 2026", f_italic, "#111111")

    _draw_centered(draw, 330, y + 235, "PHÊ DUYỆT CỦA QUẢN LÝ", f_bold, "#111111")
    _draw_centered(draw, 330, y + 275, "(Ký và ghi rõ họ tên)", f_italic, "#444444")

    _draw_centered(draw, 910, y + 235, "NGƯỜI LÀM ĐƠN", f_bold, "#111111")
    _draw_centered(draw, 910, y + 275, "(Ký và ghi rõ họ tên)", f_italic, "#444444")
    _draw_centered(draw, 910, y + 380, "Trần Thu Hương", f_bold, "#111111")

    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def generate_sample_word_template() -> bytes:
    """Create a realistic Vietnamese Word (.docx) template with {{placeholders}} and dotted lines."""
    doc = Document()
    normal = doc.styles["Normal"]
    normal.font.name = "Times New Roman"
    normal.font.size = Pt(12)

    p1 = doc.add_paragraph()
    p1.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r1 = p1.add_run("CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM")
    r1.bold = True
    r1.font.size = Pt(13)

    p2 = doc.add_paragraph()
    p2.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r2 = p2.add_run("Độc lập - Tự do - Hạnh phúc")
    r2.bold = True
    r2.underline = True

    p_title = doc.add_paragraph()
    p_title.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p_title.paragraph_format.space_before = Pt(14)
    p_title.paragraph_format.space_after = Pt(12)
    rt = p_title.add_run("PHIẾU THÔNG TIN HỒ SƠ / GIAO DỊCH")
    rt.bold = True
    rt.font.size = Pt(16)
    rt.font.color.rgb = RGBColor(30, 58, 95)

    fields = [
        ("Họ và tên: ", "{{ho_va_ten}}"),
        ("Ngày sinh: ", "{{ngay_sinh}}"),
        ("Số CCCD: ", "{{so_cccd}}"),
        ("Đơn vị / Công ty: ", "{{don_vi}}"),
        ("Chức vụ: ", "{{chuc_vu}}"),
        ("Địa chỉ: ", "........................................................................"),
        ("Số điện thoại: ", "{{so_dien_thoai}}"),
        ("Email: ", "{{email}}"),
        ("Số hóa đơn: ", "{{so_hoa_don}}"),
        ("Tổng tiền thanh toán: ", "{{tong_tien}}"),
        ("Lý do / Ghi chú: ", "{{ly_do}}"),
    ]
    for lbl, val in fields:
        p = doc.add_paragraph()
        p.paragraph_format.space_after = Pt(5)
        rl = p.add_run(lbl)
        rl.bold = True
        rv = p.add_run(val)
        rv.font.color.rgb = RGBColor(20, 20, 20)

    buf = io.BytesIO()
    doc.save(buf)
    return buf.getvalue()


def generate_sample_excel_template() -> bytes:
    """Create a realistic Vietnamese Excel (.xlsx) template with header row for auto-fill & batch appending."""
    wb = Workbook()
    ws = wb.active
    ws.title = "Danh_Sach_Tong_Hop"

    ws.merge_cells("A1:H1")
    title = ws["A1"]
    title.value = "BẢNG TỔNG HỢP DỮ LIỆU TỰ ĐỘNG TỪ ẢNH"
    title.font = Font(name="Arial", size=14, bold=True, color="1E3A5F")
    title.alignment = Alignment(horizontal="center", vertical="center")
    ws.row_dimensions[1].height = 30

    headers = [
        "Họ và tên",
        "Đơn vị",
        "Số CCCD",
        "Số điện thoại",
        "Email",
        "Số hóa đơn",
        "Ngày lập",
        "Tổng tiền",
    ]
    widths = [24, 28, 16, 16, 24, 16, 14, 18]
    fill = PatternFill(fill_type="solid", start_color="1E3A5F", end_color="1E3A5F")
    side = Side(style="thin", color="CBD5E1")
    border = Border(left=side, right=side, top=side, bottom=side)

    ws.row_dimensions[3].height = 24
    for idx, (h_text, col_w) in enumerate(zip(headers, widths), start=1):
        c = ws.cell(row=3, column=idx, value=h_text)
        c.font = Font(name="Arial", size=11, bold=True, color="FFFFFF")
        c.fill = fill
        c.alignment = Alignment(horizontal="center", vertical="center")
        c.border = border
        from openpyxl.utils import get_column_letter
        ws.column_dimensions[get_column_letter(idx)].width = col_w

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()
