from __future__ import annotations

import re
from difflib import SequenceMatcher
from models import MathCheckItem, TableModel
from .extractor import normalize_vi


# Canonical Vietnamese document phrases & table headers often slightly degraded on low-res scans
CANONICAL_PHRASES: list[str] = [
    "CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM",
    "Độc lập - Tự do - Hạnh phúc",
    "LỜI CẢM ƠN",
    "LỜI MỞ ĐẦU",
    "LỜI NÓI ĐẦU",
    "MỤC LỤC",
    "KẾT LUẬN VÀ KIẾN NGHỊ",
    "TÀI LIỆU THAM KHẢO",
    "HÓA ĐƠN GIÁ TRỊ GIA TĂNG",
    "ĐƠN XIN NGHỈ PHÉP",
    "BẢNG BÁO GIÁ",
    "BIÊN BẢN BÀN GIAO",
    "HỢP ĐỒNG LAO ĐỘNG",
    "GIẤY ĐỀ NGHỊ THANH TOÁN",
    "SƠ YẾU LÝ LỊCH",
    "PHIẾU THU",
    "PHIẾU CHI",
    "PHIẾU XUẤT KHO",
    "PHIẾU NHẬP KHO",
    "NGƯỜI MUA HÀNG",
    "NGƯỜI BÁN HÀNG",
    "NGƯỜI LÀM ĐƠN",
    "NGƯỜI LẬP BIỂU",
    "PHÊ DUYỆT CỦA QUẢN LÝ",
    "(Ký, ghi rõ họ tên)",
    "(Ký, đóng dấu, ghi rõ họ tên)",
]

CANONICAL_SHORT_HEADERS: dict[str, str] = {
    "stt": "STT",
    "dvt": "ĐVT",
    "sl": "SL",
    "don gia": "Đơn giá",
    "thanh tien": "Thành tiền",
    "so luong": "Số lượng",
    "ten hang hoa dich vu": "Tên hàng hóa, dịch vụ",
    "ten hang hoa": "Tên hàng hóa",
    "ten san pham": "Tên sản phẩm",
    "ghi chu": "Ghi chú",
    "ma hang": "Mã hàng",
    "thue suat": "Thuế suất",
    "tien thue": "Tiền thuế",
    "tong cong": "Tổng cộng",
}

CANONICAL_FIELD_KEYS: dict[str, str] = {
    "ho va ten": "Họ và tên",
    "ho ten": "Họ và tên",
    "ngay sinh": "Ngày sinh",
    "dia chi": "Địa chỉ",
    "don vi": "Đơn vị",
    "chuc vu": "Chức vụ",
    "so dien thoai": "Số điện thoại",
    "dien thoai": "Điện thoại",
    "ma so thue": "Mã số thuế",
    "so cccd": "Số CCCD",
    "so hoa don": "Số hóa đơn",
    "ngay lap": "Ngày lập",
    "mau so": "Mẫu số",
    "ky hieu": "Ký hiệu",
    "tu ngay": "Từ ngày",
    "den ngay": "Đến ngày",
    "so ngay": "Số ngày",
    "ly do": "Lý do",
    "ghi chu": "Ghi chú",
    "kinh gui": "Kính gửi",
    "tai khoan": "Tài khoản",
    "so tai khoan": "Số tài khoản",
    "hinh thuc thanh toan": "Hình thức thanh toán",
}


def postprocess_vietnamese_line(text: str) -> str:
    """
    Safely refine minor Tesseract OCR artifacts on Vietnamese document lines
    without ever altering authentic names, numbers, or custom values.
    """
    cleaned = re.sub(r"[ \t]{2,}", " ", text).strip()
    cleaned = re.sub(r"\(\s+", "(", cleaned)
    cleaned = re.sub(r"\s+\)", ")", cleaned)
    cleaned = re.sub(r"\s+([,.;:!?])", r"\1", cleaned)
    cleaned = re.sub(r"\b(Công\s+ty|Cty)\s+TN[Il1|]{2,3}\b", r"\1 TNHH", cleaned)
    if not cleaned:
        return cleaned

    # 1. Whole-line match against standard Vietnamese document headings (pick the BEST match, never first!)
    norm_line = normalize_vi(cleaned)
    if 6 <= len(norm_line) <= 48:
        best_canon: str | None = None
        best_ratio = 0.0
        for canonical in CANONICAL_PHRASES:
            c_norm = normalize_vi(canonical)
            ratio = SequenceMatcher(None, norm_line, c_norm).ratio()
            if ratio > best_ratio:
                best_ratio = ratio
                best_canon = canonical
        if best_canon is not None and best_ratio >= 0.84:
            return best_canon

    # 2. If line has "Key: Value", refine only the standardized Key label (never corrupting the Value!)
    if ":" in cleaned:
        key_part, val_part = cleaned.split(":", 1)
        kn = normalize_vi(key_part)
        if kn in CANONICAL_FIELD_KEYS:
            key_part = CANONICAL_FIELD_KEYS[kn]
        v_stripped = val_part.strip()
        if re.fullmatch(r"[\dOolI.\-\s]{6,}", v_stripped) and sum(c.isdigit() for c in v_stripped) >= 5:
            v_stripped = v_stripped.replace("O", "0").replace("o", "0").replace("l", "1").replace("I", "1")
        return f"{key_part}: {v_stripped}" if v_stripped else f"{key_part}:"

    return cleaned


def postprocess_table_cell(text: str, is_header_row: bool = False) -> str:
    cleaned = text.strip()
    if not cleaned:
        return cleaned

    if is_header_row:
        norm = normalize_vi(cleaned)
        if norm in CANONICAL_SHORT_HEADERS:
            return CANONICAL_SHORT_HEADERS[norm]
        # Fuzzy short header correction (only for strong matches >= 0.80)
        for h_norm, h_canon in CANONICAL_SHORT_HEADERS.items():
            if len(h_norm) >= 5 and SequenceMatcher(None, norm, h_norm).ratio() >= 0.82:
                return h_canon

    # Fix classic digit OCR errors inside numeric/currency cells (e.g. '4.5OO.000' -> '4.500.000')
    lines = []
    for ln in cleaned.splitlines():
        s = ln.strip()
        if re.fullmatch(r"[\dOolI|.,\s]+", s) and sum(c.isdigit() for c in s) >= 2:
            s = (
                s.replace("O", "0")
                .replace("o", "0")
                .replace("l", "1")
                .replace("I", "1")
                .replace("|", "1")
            )
            s = re.sub(r"\s+([.,])", r"\1", s)
        lines.append(s)
    return "\n".join(lines)


def _parse_vn_number(text: str) -> float | None:
    s = text.strip().replace(" ", "").replace("đ", "").replace("VNĐ", "")
    if not s:
        return None
    if re.fullmatch(r"\d+(?:\.\d{3})+", s):
        return float(s.replace(".", ""))
    if re.fullmatch(r"\d+(?:,\d{3})+", s):
        return float(s.replace(",", ""))
    if re.fullmatch(r"\d+(?:[.,]\d+)?", s):
        return float(s.replace(",", "."))
    return None


def _format_vn_number(val: float) -> str:
    if abs(val - round(val)) < 1e-4:
        return f"{int(round(val)):,}".replace(",", ".")
    return f"{val:,.2f}".replace(",", "X").replace(".", ",").replace("X", ".")


def audit_table_math(table: TableModel) -> list[MathCheckItem]:
    """
    Intelligently verify arithmetic consistency across invoice/quotation tables:
    1. Row level: Quantity x Unit Price == Line Total
    2. Column level: SUM(Line Totals) == Summary Total row
    """
    checks: list[MathCheckItem] = []
    if table.rows < 3 or table.cols < 3:
        return checks

    grid: dict[tuple[int, int], str] = {(c.row, c.col): c.text.replace("\n", " ").strip() for c in table.cells}

    # Find header columns by normalized keywords
    qty_col: int | None = None
    price_col: int | None = None
    total_col: int | None = None
    name_col: int | None = None

    for c in range(table.cols):
        hn = normalize_vi(grid.get((0, c), ""))
        if hn in ("sl", "so luong", "qty", "quantity"):
            qty_col = c
        elif any(k in hn for k in ("don gia", "unit price", "gia")):
            price_col = c
        elif any(k in hn for k in ("thanh tien", "tong tien", "amount", "subtotal")):
            total_col = c
        elif any(k in hn for k in ("ten", "hang hoa", "san pham", "noi dung")):
            name_col = c

    if total_col is None:
        return checks

    data_totals: list[float] = []
    for r in range(1, table.rows):
        first_txt = normalize_vi(grid.get((r, 0), ""))
        is_summary = any(k in first_txt for k in ("tong cong", "tong tien", "tong thanh toan", "cong tien"))

        if is_summary:
            # Find value in last populated column or total_col
            summary_val = _parse_vn_number(grid.get((r, total_col), ""))
            if summary_val is None:
                for c in range(table.cols - 1, -1, -1):
                    summary_val = _parse_vn_number(grid.get((r, c), ""))
                    if summary_val is not None:
                        break
            if summary_val is not None and data_totals:
                expected_sum = sum(data_totals)
                ok = abs(expected_sum - summary_val) <= 1.0
                checks.append(
                    MathCheckItem(
                        table_id=table.id,
                        row=r,
                        description="Tổng cộng các dòng Thành tiền",
                        status="verified" if ok else "mismatch",
                        expected=_format_vn_number(expected_sum),
                        actual=_format_vn_number(summary_val),
                    )
                )
            continue

        row_total = _parse_vn_number(grid.get((r, total_col), ""))
        if row_total is not None:
            data_totals.append(row_total)

        if qty_col is not None and price_col is not None:
            raw_qty = grid.get((r, qty_col), "")
            q_val = _parse_vn_number(raw_qty)
            p_val = _parse_vn_number(grid.get((r, price_col), ""))

            # Smart OCR self-healing: if qty got misread (e.g. '5' -> 'S)') while row_total / unit_price is an exact positive integer
            if q_val is None and p_val and p_val > 0 and row_total and row_total > 0:
                ratio = row_total / p_val
                if abs(ratio - round(ratio)) < 1e-4 and 1 <= round(ratio) <= 9999 and len(raw_qty.strip()) <= 4:
                    healed_qty = str(int(round(ratio)))
                    for cm in table.cells:
                        if cm.row == r and cm.col == qty_col:
                            cm.text = healed_qty
                            for run in cm.runs:
                                run.text = healed_qty
                            break
                    grid[(r, qty_col)] = healed_qty
                    q_val = float(round(ratio))

            if q_val is not None and p_val is not None and row_total is not None:
                expected = q_val * p_val
                ok = abs(expected - row_total) <= 1.0
                label = grid.get((r, name_col), "") if name_col is not None else f"Dòng {r + 1}"
                short_lbl = label if len(label) <= 36 else (label[:35].rstrip() + "…")
                checks.append(
                    MathCheckItem(
                        table_id=table.id,
                        row=r,
                        description=f"{short_lbl} ({_format_vn_number(q_val)} × {_format_vn_number(p_val)})",
                        status="verified" if ok else "mismatch",
                        expected=_format_vn_number(expected),
                        actual=_format_vn_number(row_total),
                    )
                )

    return checks
