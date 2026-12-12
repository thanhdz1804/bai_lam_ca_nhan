from __future__ import annotations

import re
import unicodedata
import uuid
from difflib import SequenceMatcher
from models import (
    DocumentLayout,
    ExtractedField,
    ExtractedTable,
    FieldMapping,
    TemplateSlot,
)


# Synonym groups for smart Vietnamese + English auto-matching between image OCR and Word/Excel templates
SYNONYM_GROUPS: list[set[str]] = [
    {"ho ten", "ho va ten", "toi ten la", "ten toi la", "ten la", "ho ten day du", "ten khach hang", "khach hang", "nguoi mua", "ten nhan vien", "nhan vien", "nguoi lam don", "nguoi nop", "full name", "name", "customer"},
    {"ngay sinh", "sinh ngay", "dob", "date of birth", "nam sinh"},
    {"cccd", "so cccd", "cmnd", "so cmnd", "can cuoc", "can cuoc cong dan", "id number", "so giay to"},
    {"dia chi", "noi o", "thuong tru", "noi thuong tru", "cho o", "address"},
    {"dien thoai", "so dien thoai", "sdt", "dt", "phone", "tel", "mobile", "hotline"},
    {"email", "thu dien tu", "e-mail", "mail"},
    {"ma so thue", "mst", "tax code", "tax id"},
    {"don vi", "cong ty", "ten cong ty", "phong ban", "bo phan", "co quan", "to chuc", "company", "department"},
    {"chuc vu", "vi tri", "chuc danh", "position", "title", "role"},
    {"so hoa don", "ma hoa don", "so hd", "ma don", "so phieu", "invoice no", "invoice number"},
    {"ngay lap", "ngay hoa don", "ngay thang", "ngay viet", "date", "ngay tao", "ngay"},
    {"tong tien", "tong cong", "thanh tien", "tong thanh toan", "tong cong tien thanh toan", "tong cong tien thanh toan vnd", "so tien", "total", "grand total", "amount"},
    {"thue", "vat", "thue gtgt", "tien thue", "tax"},
    {"ly do", "noi dung", "dien giai", "ghi chu", "mo ta", "reason", "note", "description"},
    {"tu ngay", "ngay bat dau", "start date", "bat dau"},
    {"den ngay", "ngay ket thuc", "end date", "ket thuc"},
    {"so ngay", "thoi gian"},
    {"so luong", "sl", "quantity", "qty"},
    {"don gia", "gia", "unit price", "price"},
    {"don vi tinh", "dvt", "unit"},
    {"ten hang hoa", "ten hang hoa dich vu", "ten san pham", "san pham", "hang hoa", "mat hang", "item", "product"},
    {"tai khoan", "so tai khoan", "stk", "bank account", "ngan hang"},
    {"gioi tinh", "nam nu", "gender", "sex"},
]


def normalize_vi(text: str) -> str:
    """Lowercase, strip Vietnamese diacritics (including đ/Đ), and remove punctuation for fuzzy matching."""
    text = text.replace("đ", "d").replace("Đ", "d").lower()
    nfkd = unicodedata.normalize("NFKD", text)
    ascii_str = "".join(c for c in nfkd if not unicodedata.combining(c))
    ascii_str = re.sub(r"[^a-z0-9\s]", " ", ascii_str)
    return re.sub(r"\s+", " ", ascii_str).strip()


def _synonym_group_index(norm_key: str) -> int | None:
    if not norm_key:
        return None
    for idx, group in enumerate(SYNONYM_GROUPS):
        if norm_key in group:
            return idx
    for idx, group in enumerate(SYNONYM_GROUPS):
        for term in group:
            if len(term) >= 4 and (term in norm_key or norm_key in term):
                return idx
    return None


def _similarity_score(norm_a: str, norm_b: str) -> float:
    if not norm_a or not norm_b:
        return 0.0
    if norm_a == norm_b:
        return 1.0
    ga = _synonym_group_index(norm_a)
    gb = _synonym_group_index(norm_b)
    if ga is not None and gb == ga:
        return 0.92
    if ga is not None and gb is not None and ga != gb:
        return 0.0
    if norm_a in norm_b or norm_b in norm_a:
        return 0.82
    ta = set(norm_a.split())
    tb = set(norm_b.split())
    jaccard = len(ta & tb) / len(ta | tb) if (ta and tb) else 0.0
    seq = SequenceMatcher(None, norm_a, norm_b).ratio()
    return max(jaccard * 0.88, seq * 0.85)


def _add_field_unique(
    fields: list[ExtractedField],
    seen: set[tuple[str, str]],
    key: str,
    value: str,
    source: str,
    confidence: float = 95.0,
    bbox=None,
) -> None:
    key = key.strip(" :.-–—\t")
    value = value.strip(" :.\t")
    if not key or not value or len(key) > 65:
        return
    if re.fullmatch(r"[._\-\s]+", value):
        return
    nk = normalize_vi(key)
    if not nk:
        return
    sig = (nk, value.lower())
    if sig in seen:
        return
    seen.add(sig)
    fields.append(
        ExtractedField(
            id=f"fld_{uuid.uuid4().hex[:8]}",
            key=key,
            value=value,
            normalized_key=nk,
            confidence=round(confidence, 1),
            source=source,  # type: ignore[arg-type]
            bbox=bbox,
        )
    )


def extract_structured_fields(layout: DocumentLayout) -> list[ExtractedField]:
    """
    Extract structured Key-Value fields offline from DocumentLayout:
    1. Explicit "Label: Value" pairs inside paragraphs, column zones, and multi-field lines
    2. Key-Value tables & summary total rows
    3. Regex patterns (CCCD 12-digit, Vietnamese phone, email, dates)
    """
    fields: list[ExtractedField] = []
    seen: set[tuple[str, str]] = set()

    def scan_text_line(text: str, conf: float, bbox=None) -> None:
        segments = re.split(r"\r?\n|\s{3,}|;|\|", text)
        for seg in segments:
            seg = seg.strip()
            if ":" in seg:
                parts = seg.split(":", 1)
                k, v = parts[0].strip(), parts[1].strip()
                if k and v and not k[-1].isdigit():
                    sub_match = re.search(r"\s+([A-ZÀ-Ỹ][^\d:]{2,28}):\s*(.+)$", v)
                    if sub_match:
                        v1 = v[: sub_match.start()].strip()
                        _add_field_unique(fields, seen, k, v1, "key_value", conf, bbox)
                        _add_field_unique(fields, seen, sub_match.group(1), sub_match.group(2), "key_value", conf, bbox)
                    else:
                        _add_field_unique(fields, seen, k, v, "key_value", conf, bbox)

    for b in layout.blocks:
        if b.type in ("paragraph", "heading") and b.text:
            conf = b.runs[0].confidence if b.runs else 92.0
            scan_text_line(b.text, conf, b.bbox)
        elif b.type == "columns":
            for col in b.columns:
                for cb in col:
                    if cb.text:
                        conf = cb.runs[0].confidence if cb.runs else 92.0
                        scan_text_line(cb.text, conf, cb.bbox)
        elif b.type == "table" and b.table:
            tbl = b.table
            grid: dict[tuple[int, int], str] = {}
            for c in tbl.cells:
                grid[(c.row, c.col)] = c.text.replace("\n", " ").strip()
                if ":" in c.text:
                    for sub_line in c.text.splitlines():
                        scan_text_line(sub_line, 92.0, c.bbox)

            if tbl.cols == 2:
                for r in range(tbl.rows):
                    k = grid.get((r, 0), "")
                    v = grid.get((r, 1), "")
                    if k and v and len(k) <= 50:
                        _add_field_unique(fields, seen, k, v, "table_header", 93.0, tbl.bbox)

            for r in range(tbl.rows):
                row_vals = [grid.get((r, c), "") for c in range(tbl.cols) if grid.get((r, c), "")]
                if len(row_vals) >= 2:
                    joined_first = normalize_vi(row_vals[0])
                    if any(tok in joined_first for tok in ("tong cong", "tong tien", "thanh toan", "thue", "vat", "cong tien")):
                        _add_field_unique(fields, seen, row_vals[0], row_vals[-1], "table_header", 94.0, tbl.bbox)

    raw = layout.raw_text or ""

    email_m = re.search(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b", raw)
    if email_m:
        _add_field_unique(fields, seen, "Email", email_m.group(0), "pattern", 96.0)

    phone_m = re.search(r"\b(?:\+84|0)(?:3|5|7|8|9|2\d)[\d.\-\s]{7,10}\b", raw)
    if phone_m:
        cleaned_phone = re.sub(r"[^\d+]", "", phone_m.group(0))
        if (cleaned_phone.startswith("+84") and len(cleaned_phone) == 12) or (
            cleaned_phone.startswith("0") and 10 <= len(cleaned_phone) <= 11
        ):
            _add_field_unique(fields, seen, "Số điện thoại", phone_m.group(0).strip(), "pattern", 94.0)

    cccd_m = re.search(r"\b0\d{11}\b", raw)
    if cccd_m:
        _add_field_unique(fields, seen, "Số CCCD", cccd_m.group(0), "pattern", 96.0)

    date_m = re.search(r"\b(\d{1,2}[/\-.]\d{1,2}[/\-.](?:19|20)\d{2})\b", raw)
    if date_m:
        _add_field_unique(fields, seen, "Ngày lập", date_m.group(1), "pattern", 92.0)

    return fields


def extract_structured_tables(layout: DocumentLayout) -> list[ExtractedTable]:
    """
    Extract multi-row data tables from the analyzed image (excluding summary total rows)
    so multi-row tables in an image can be smartly mapped column-by-column into Excel/Word templates!
    """
    extracted: list[ExtractedTable] = []
    for b in layout.blocks:
        if b.type != "table" or not b.table:
            continue
        t = b.table
        if t.rows < 2 or t.cols < 2:
            continue
        grid: dict[tuple[int, int], str] = {
            (c.row, c.col): c.text.replace("\n", " ").strip() for c in t.cells
        }
        headers = [grid.get((0, c), f"Cột {c + 1}") for c in range(t.cols)]
        if sum(1 for h in headers if h) < 2:
            continue

        data_rows: list[list[str]] = []
        for r in range(1, t.rows):
            row_vals = [grid.get((r, c), "") for c in range(t.cols)]
            if not any(row_vals):
                continue
            # Skip summary total rows (col 0 spans or says "Tổng cộng")
            first_norm = normalize_vi(row_vals[0])
            if any(kw in first_norm for kw in ("tong cong", "tong tien", "tong thanh toan", "cong tien")):
                continue
            data_rows.append(row_vals)

        if data_rows:
            extracted.append(
                ExtractedTable(
                    table_id=t.id,
                    headers=headers,
                    rows=data_rows,
                )
            )
    return extracted


def match_fields_to_slots(
    fields: list[ExtractedField],
    slots: list[TemplateSlot],
) -> list[FieldMapping]:
    """
    Match OCR-extracted fields to Word/Excel template slots by exact name,
    Vietnamese/English business synonym groups, and fuzzy similarity.
    """
    mappings: list[FieldMapping] = []

    for slot in slots:
        slot_norm = slot.normalized_label or normalize_vi(slot.label)
        best_field: ExtractedField | None = None
        best_score = 0.0

        for fld in fields:
            fn = fld.normalized_key or normalize_vi(fld.key)
            score = _similarity_score(slot_norm, fn)
            if score > best_score:
                best_score = score
                best_field = fld

        matched = best_field is not None and best_score >= 0.62
        mappings.append(
            FieldMapping(
                slot_id=slot.id,
                placeholder=slot.placeholder,
                location_type=slot.location_type,
                value=best_field.value if matched and best_field else "",
                matched_from=best_field.key if matched and best_field else "",
                confidence=round(best_score * 100, 1) if matched else 0.0,
                sheet_name=slot.sheet_name,
                cell_ref=slot.cell_ref,
                col_letter=slot.col_letter,
                row_index=slot.row_index,
                table_index=slot.table_index,
                col_index=slot.col_index,
            )
        )

    return mappings


def match_table_rows_to_columns(
    extracted_tables: list[ExtractedTable],
    slots: list[TemplateSlot],
    fields: list[ExtractedField],
) -> list[dict[str, str]]:
    """
    Smartly align rows from any table detected inside the image against the template's
    table columns (`xlsx_table_column` or `docx_table_column`) by matching column header names!
    Also enriches any matched column slot with document-level fields (e.g. 'Ngày lập', 'Họ và tên')
    if that column exists in the Excel sheet but wasn't a column in the image table.
    """
    col_slots = [
        s for s in slots if s.location_type in ("xlsx_table_column", "docx_table_column")
    ]
    if not col_slots or not extracted_tables:
        return []

    # Pick the image table with the strongest column overlap with template columns
    best_tbl: ExtractedTable | None = None
    best_col_map: dict[int, TemplateSlot] = {}
    best_hits = 0

    for tbl in extracted_tables:
        col_map: dict[int, TemplateSlot] = {}
        used_slots: set[str] = set()
        for img_c_idx, h_name in enumerate(tbl.headers):
            hn = normalize_vi(h_name)
            if not hn:
                continue
            best_slot: TemplateSlot | None = None
            best_sc = 0.0
            for slot in col_slots:
                if slot.id in used_slots:
                    continue
                sn = slot.normalized_label or normalize_vi(slot.label)
                sc = _similarity_score(sn, hn)
                if sc > best_sc:
                    best_sc = sc
                    best_slot = slot
            if best_slot and best_sc >= 0.62:
                col_map[img_c_idx] = best_slot
                used_slots.add(best_slot.id)

        if len(col_map) > best_hits:
            best_hits = len(col_map)
            best_tbl = tbl
            best_col_map = col_map

    if not best_tbl or best_hits < 2:
        return []

    # Optional document-level field defaults for unmapped columns (e.g. 'Ngày lập' or 'Khách hàng')
    unmapped_slots = [s for s in col_slots if s.id not in {sl.id for sl in best_col_map.values()}]
    doc_defaults = {
        m.slot_id: m.value
        for m in match_fields_to_slots(fields, unmapped_slots)
        if m.value
    }

    rows_out: list[dict[str, str]] = []
    for raw_row in best_tbl.rows:
        row_obj: dict[str, str] = {}
        for img_c_idx, slot in best_col_map.items():
            if img_c_idx < len(raw_row):
                row_obj[slot.id] = raw_row[img_c_idx]
        for slot_id, val in doc_defaults.items():
            row_obj.setdefault(slot_id, val)
        if any(v.strip() for v in row_obj.values()):
            rows_out.append(row_obj)

    return rows_out
