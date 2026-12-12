import type {
  DocumentLayout,
  ExtractedField,
  ExtractedTable,
  FieldMapping,
  MathCheckItem,
  TableModel,
  TemplateSlot,
} from "../types/document";

export const SYNONYM_GROUPS: string[][] = [
  ["ho ten", "ho va ten", "toi ten la", "ten toi la", "ten la", "ho ten day du", "ten khach hang", "khach hang", "nguoi mua", "ten nhan vien", "nhan vien", "nguoi lam don", "nguoi nop", "full name", "name", "customer"],
  ["ngay sinh", "sinh ngay", "dob", "date of birth", "nam sinh"],
  ["cccd", "so cccd", "cmnd", "so cmnd", "can cuoc", "can cuoc cong dan", "id number", "so giay to"],
  ["dia chi", "noi o", "thuong tru", "noi thuong tru", "cho o", "address"],
  ["dien thoai", "so dien thoai", "sdt", "dt", "phone", "tel", "mobile", "hotline"],
  ["email", "thu dien tu", "e-mail", "mail"],
  ["ma so thue", "mst", "tax code", "tax id"],
  ["don vi", "cong ty", "ten cong ty", "phong ban", "bo phan", "co quan", "to chuc", "company", "department"],
  ["chuc vu", "vi tri", "chuc danh", "position", "title", "role"],
  ["so hoa don", "ma hoa don", "so hd", "ma don", "so phieu", "invoice no", "invoice number"],
  ["ngay lap", "ngay hoa don", "ngay thang", "ngay viet", "date", "ngay tao", "ngay"],
  ["tong tien", "tong cong", "thanh tien", "tong thanh toan", "tong cong tien thanh toan", "tong cong tien thanh toan vnd", "so tien", "total", "grand total", "amount"],
  ["thue", "vat", "thue gtgt", "tien thue", "tax"],
  ["ly do", "noi dung", "dien giai", "ghi chu", "mo ta", "reason", "note", "description"],
  ["tu ngay", "ngay bat dau", "start date", "bat dau"],
  ["den ngay", "ngay ket thuc", "end date", "ket thuc"],
  ["so ngay", "thoi gian"],
  ["so luong", "sl", "quantity", "qty"],
  ["don gia", "gia", "unit price", "price"],
  ["don vi tinh", "dvt", "unit"],
  ["ten hang hoa", "ten hang hoa dich vu", "ten san pham", "san pham", "hang hoa", "mat hang", "item", "product"],
  ["tai khoan", "so tai khoan", "stk", "bank account", "ngan hang"],
  ["gioi tinh", "nam nu", "gender", "sex"],
];

const CANONICAL_PHRASES: string[] = [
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
  "NGƯỜI MUA HÀNG",
  "NGƯỜI BÁN HÀNG",
  "NGƯỜI LÀM ĐƠN",
  "PHÊ DUYỆT CỦA QUẢN LÝ",
  "(Ký, ghi rõ họ tên)",
  "(Ký, đóng dấu, ghi rõ họ tên)",
];

const CANONICAL_SHORT_HEADERS: Record<string, string> = {
  stt: "STT",
  dvt: "ĐVT",
  sl: "SL",
  "don gia": "Đơn giá",
  "thanh tien": "Thành tiền",
  "so luong": "Số lượng",
  "ten hang hoa dich vu": "Tên hàng hóa, dịch vụ",
  "ten hang hoa": "Tên hàng hóa",
  "ten san pham": "Tên sản phẩm",
  "ghi chu": "Ghi chú",
  "tong cong": "Tổng cộng",
};

const CANONICAL_FIELD_KEYS: Record<string, string> = {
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
  "tu ngay": "Từ ngày",
  "den ngay": "Đến ngày",
  "so ngay": "Số ngày",
  "ly do": "Lý do",
  "ghi chu": "Ghi chú",
  "kinh gui": "Kính gửi",
};

export function normalizeVi(text: string): string {
  return text
    .replace(/đ/g, "d")
    .replace(/Đ/g, "d")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stringSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const longer = a.length >= b.length ? a : b;
  const shorter = a.length >= b.length ? b : a;
  if (longer.length === 0) return 1;
  // Levenshtein distance
  const dp: number[] = Array.from({ length: shorter.length + 1 }, (_, i) => i);
  for (let i = 1; i <= longer.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= shorter.length; j++) {
      const tmp = dp[j];
      if (longer[i - 1] === shorter[j - 1]) {
        dp[j] = prev;
      } else {
        dp[j] = 1 + Math.min(prev, dp[j], dp[j - 1]);
      }
      prev = tmp;
    }
  }
  return 1 - dp[shorter.length] / longer.length;
}

function synonymGroupIndex(normKey: string): number | null {
  if (!normKey) return null;
  for (let i = 0; i < SYNONYM_GROUPS.length; i++) {
    if (SYNONYM_GROUPS[i].includes(normKey)) return i;
  }
  for (let i = 0; i < SYNONYM_GROUPS.length; i++) {
    for (const term of SYNONYM_GROUPS[i]) {
      if (term.length >= 4 && (normKey.includes(term) || term.includes(normKey))) {
        return i;
      }
    }
  }
  return null;
}

export function similarityScore(normA: string, normB: string): number {
  if (!normA || !normB) return 0;
  if (normA === normB) return 1.0;
  const ga = synonymGroupIndex(normA);
  const gb = synonymGroupIndex(normB);
  if (ga !== null && gb === ga) return 0.92;
  if (ga !== null && gb !== null && ga !== gb) return 0;
  if (normA.includes(normB) || normB.includes(normA)) return 0.82;
  const ta = new Set(normA.split(" "));
  const tb = new Set(normB.split(" "));
  let inter = 0;
  ta.forEach((t) => {
    if (tb.has(t)) inter++;
  });
  const union = ta.size + tb.size - inter;
  const jaccard = union > 0 ? inter / union : 0;
  const seq = stringSimilarity(normA, normB);
  return Math.max(jaccard * 0.88, seq * 0.85);
}

export function postprocessVietnameseLine(text: string): string {
  let cleaned = text.replace(/[ \t]{2,}/g, " ").trim();
  cleaned = cleaned
    .replace(/\(\s+/g, "(")
    .replace(/\s+\)/g, ")")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/\b(Công\s+ty|Cty)\s+TN[Il1|]{2,3}\b/g, "$1 TNHH");
  if (!cleaned) return cleaned;

  const normLine = normalizeVi(cleaned);
  if (normLine.length >= 6 && normLine.length <= 48) {
    let bestCanon: string | null = null;
    let bestRatio = 0;
    for (const canon of CANONICAL_PHRASES) {
      const ratio = stringSimilarity(normLine, normalizeVi(canon));
      if (ratio > bestRatio) {
        bestRatio = ratio;
        bestCanon = canon;
      }
    }
    if (bestCanon && bestRatio >= 0.84) return bestCanon;
  }

  if (cleaned.includes(":")) {
    const idx = cleaned.indexOf(":");
    let keyPart = cleaned.slice(0, idx).trim();
    let valPart = cleaned.slice(idx + 1).trim();
    const kn = normalizeVi(keyPart);
    if (kn in CANONICAL_FIELD_KEYS) {
      keyPart = CANONICAL_FIELD_KEYS[kn];
    }
    if (/^[\dOolI.\-\s]{6,}$/.test(valPart) && (valPart.match(/\d/g)?.length || 0) >= 5) {
      valPart = valPart.replace(/[Oo]/g, "0").replace(/[lI]/g, "1");
    }
    return valPart ? `${keyPart}: ${valPart}` : `${keyPart}:`;
  }

  return cleaned;
}

export function postprocessTableCell(text: string, isHeaderRow = false): string {
  const cleaned = text.trim();
  if (!cleaned) return cleaned;
  if (isHeaderRow) {
    const norm = normalizeVi(cleaned);
    if (norm in CANONICAL_SHORT_HEADERS) return CANONICAL_SHORT_HEADERS[norm];
    for (const [k, v] of Object.entries(CANONICAL_SHORT_HEADERS)) {
      if (k.length >= 5 && stringSimilarity(norm, k) >= 0.82) return v;
    }
  }
  return cleaned
    .split("\n")
    .map((line) => {
      const s = line.trim();
      if (/^[\dOolI|.,\s]+$/.test(s) && (s.match(/\d/g)?.length || 0) >= 2) {
        return s.replace(/[Oo]/g, "0").replace(/[lI|]/g, "1").replace(/\s+([.,])/g, "$1");
      }
      return s;
    })
    .join("\n");
}

function parseVnNumber(text: string): number | null {
  const s = text.trim().replace(/\s+/g, "").replace(/đ|VNĐ/g, "");
  if (!s) return null;
  if (/^\d+(?:\.\d{3})+$/.test(s)) return Number(s.replace(/\./g, ""));
  if (/^\d+(?:,\d{3})+$/.test(s)) return Number(s.replace(/,/g, ""));
  if (/^\d+(?:[.,]\d+)?$/.test(s)) return Number(s.replace(",", "."));
  return null;
}

function formatVnNumber(val: number): string {
  if (Math.abs(val - Math.round(val)) < 1e-4) {
    return Math.round(val).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  }
  return val.toFixed(2).replace(".", ",");
}

export function auditTableMath(table: TableModel): MathCheckItem[] {
  const checks: MathCheckItem[] = [];
  if (table.rows < 3 || table.cols < 3) return checks;

  const grid = new Map<string, string>();
  for (const c of table.cells) {
    grid.set(`${c.row}:${c.col}`, c.text.replace(/\n/g, " ").trim());
  }

  let qtyCol: number | null = null;
  let priceCol: number | null = null;
  let totalCol: number | null = null;
  let nameCol: number | null = null;

  for (let c = 0; c < table.cols; c++) {
    const hn = normalizeVi(grid.get(`0:${c}`) || "");
    if (["sl", "so luong", "qty", "quantity"].includes(hn)) qtyCol = c;
    else if (["don gia", "unit price", "gia"].some((k) => hn.includes(k))) priceCol = c;
    else if (["thanh tien", "tong tien", "amount", "subtotal"].some((k) => hn.includes(k))) totalCol = c;
    else if (["ten", "hang hoa", "san pham", "noi dung"].some((k) => hn.includes(k))) nameCol = c;
  }

  if (totalCol === null) return checks;

  const dataTotals: number[] = [];
  for (let r = 1; r < table.rows; r++) {
    const firstTxt = normalizeVi(grid.get(`${r}:0`) || "");
    const isSummary = ["tong cong", "tong tien", "tong thanh toan", "cong tien"].some((k) =>
      firstTxt.includes(k)
    );

    if (isSummary) {
      let summaryVal = parseVnNumber(grid.get(`${r}:${totalCol}`) || "");
      if (summaryVal === null) {
        for (let c = table.cols - 1; c >= 0; c--) {
          summaryVal = parseVnNumber(grid.get(`${r}:${c}`) || "");
          if (summaryVal !== null) break;
        }
      }
      if (summaryVal !== null && dataTotals.length > 0) {
        const expected = dataTotals.reduce((a, b) => a + b, 0);
        checks.push({
          table_id: table.id,
          row: r,
          description: "Tổng cộng các dòng Thành tiền",
          status: Math.abs(expected - summaryVal) <= 1 ? "verified" : "mismatch",
          expected: formatVnNumber(expected),
          actual: formatVnNumber(summaryVal),
        });
      }
      continue;
    }

    const rowTotal = parseVnNumber(grid.get(`${r}:${totalCol}`) || "");
    if (rowTotal !== null) dataTotals.push(rowTotal);

    if (qtyCol !== null && priceCol !== null) {
      const rawQty = grid.get(`${r}:${qtyCol}`) || "";
      let qVal = parseVnNumber(rawQty);
      const pVal = parseVnNumber(grid.get(`${r}:${priceCol}`) || "");

      if (qVal === null && pVal && pVal > 0 && rowTotal && rowTotal > 0) {
        const ratio = rowTotal / pVal;
        if (Math.abs(ratio - Math.round(ratio)) < 1e-4 && ratio >= 1 && ratio <= 9999 && rawQty.length <= 4) {
          const healed = String(Math.round(ratio));
          for (const cm of table.cells) {
            if (cm.row === r && cm.col === qtyCol) {
              cm.text = healed;
              cm.runs.forEach((rn) => (rn.text = healed));
              break;
            }
          }
          grid.set(`${r}:${qtyCol}`, healed);
          qVal = Math.round(ratio);
        }
      }

      if (qVal !== null && pVal !== null && rowTotal !== null) {
        const expected = qVal * pVal;
        const label = nameCol !== null ? grid.get(`${r}:${nameCol}`) || "" : `Dòng ${r + 1}`;
        const shortLbl = label.length <= 36 ? label : `${label.slice(0, 35).trim()}…`;
        checks.push({
          table_id: table.id,
          row: r,
          description: `${shortLbl} (${formatVnNumber(qVal)} × ${formatVnNumber(pVal)})`,
          status: Math.abs(expected - rowTotal) <= 1 ? "verified" : "mismatch",
          expected: formatVnNumber(expected),
          actual: formatVnNumber(rowTotal),
        });
      }
    }
  }
  return checks;
}

export function extractStructuredFieldsFromLayout(layout: DocumentLayout): ExtractedField[] {
  const fields: ExtractedField[] = [];
  const seen = new Set<string>();

  const addUnique = (key: string, value: string, source: ExtractedField["source"], conf = 94) => {
    const k = key.replace(/^[\s:.\-–—\t]+|[\s:.\-–—\t]+$/g, "");
    const v = value.replace(/^[\s:.\t]+|[\s:.\t]+$/g, "");
    if (!k || !v || k.length > 65 || /^[._\-\s]+$/.test(v)) return;
    const nk = normalizeVi(k);
    if (!nk) return;
    const sig = `${nk}::${v.toLowerCase()}`;
    if (seen.has(sig)) return;
    seen.add(sig);
    fields.push({
      id: `fld_${Math.random().toString(36).slice(2, 10)}`,
      key: k,
      value: v,
      normalized_key: nk,
      confidence: conf,
      source,
    });
  };

  const scanLine = (text: string, conf: number) => {
    for (const seg of text.split(/\r?\n|\s{3,}|;|\|/)) {
      const s = seg.trim();
      if (!s.includes(":")) continue;
      const idx = s.indexOf(":");
      const k = s.slice(0, idx).trim();
      const v = s.slice(idx + 1).trim();
      if (k && v && !/\d$/.test(k)) {
        addUnique(k, v, "key_value", conf);
      }
    }
  };

  for (const b of layout.blocks) {
    if ((b.type === "paragraph" || b.type === "heading") && b.text) {
      scanLine(b.text, b.runs[0]?.confidence ?? 92);
    } else if (b.type === "columns") {
      for (const col of b.columns) {
        for (const cb of col) {
          if (cb.text) scanLine(cb.text, cb.runs[0]?.confidence ?? 92);
        }
      }
    } else if (b.type === "table" && b.table) {
      const tbl = b.table;
      const grid = new Map<string, string>();
      for (const c of tbl.cells) {
        const txt = c.text.replace(/\n/g, " ").trim();
        grid.set(`${c.row}:${c.col}`, txt);
        if (c.text.includes(":")) {
          c.text.split("\n").forEach((l) => scanLine(l, 92));
        }
      }
      if (tbl.cols === 2) {
        for (let r = 0; r < tbl.rows; r++) {
          const k = grid.get(`${r}:0`) || "";
          const v = grid.get(`${r}:1`) || "";
          if (k && v && k.length <= 50) addUnique(k, v, "table_header", 93);
        }
      }
      for (let r = 0; r < tbl.rows; r++) {
        const vals: string[] = [];
        for (let c = 0; c < tbl.cols; c++) {
          const val = grid.get(`${r}:${c}`) || "";
          if (val) vals.push(val);
        }
        if (vals.length >= 2) {
          const n0 = normalizeVi(vals[0]);
          if (["tong cong", "tong tien", "thanh toan", "thue", "vat", "cong tien"].some((t) => n0.includes(t))) {
            addUnique(vals[0], vals[vals.length - 1], "table_header", 94);
          }
        }
      }
    }
  }

  const raw = layout.raw_text || "";
  const emailM = raw.match(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/);
  if (emailM) addUnique("Email", emailM[0], "pattern", 96);

  const phoneM = raw.match(/\b(?:\+84|0)(?:3|5|7|8|9|2\d)[\d.\-\s]{7,10}\b/);
  if (phoneM) {
    const digits = phoneM[0].replace(/[^\d+]/g, "");
    if ((digits.startsWith("+84") && digits.length === 12) || (digits.startsWith("0") && digits.length >= 10 && digits.length <= 11)) {
      addUnique("Số điện thoại", phoneM[0].trim(), "pattern", 94);
    }
  }

  const cccdM = raw.match(/\b0\d{11}\b/);
  if (cccdM) addUnique("Số CCCD", cccdM[0], "pattern", 96);

  const dateM = raw.match(/\b(\d{1,2}[/\-.]\d{1,2}[/\-.](?:19|20)\d{2})\b/);
  if (dateM) addUnique("Ngày lập", dateM[1], "pattern", 92);

  return fields;
}

export function extractStructuredTablesFromLayout(layout: DocumentLayout): ExtractedTable[] {
  const out: ExtractedTable[] = [];
  for (const b of layout.blocks) {
    if (b.type !== "table" || !b.table) continue;
    const t = b.table;
    if (t.rows < 2 || t.cols < 2) continue;
    const grid = new Map<string, string>();
    for (const c of t.cells) {
      grid.set(`${c.row}:${c.col}`, c.text.replace(/\n/g, " ").trim());
    }
    const headers = Array.from({ length: t.cols }, (_, c) => grid.get(`0:${c}`) || `Cột ${c + 1}`);
    if (headers.filter(Boolean).length < 2) continue;

    const rows: string[][] = [];
    for (let r = 1; r < t.rows; r++) {
      const rowVals = Array.from({ length: t.cols }, (_, c) => grid.get(`${r}:${c}`) || "");
      if (!rowVals.some(Boolean)) continue;
      const n0 = normalizeVi(rowVals[0]);
      if (["tong cong", "tong tien", "tong thanh toan", "cong tien"].some((k) => n0.includes(k))) {
        continue;
      }
      rows.push(rowVals);
    }
    if (rows.length > 0) {
      out.push({ table_id: t.id, headers, rows });
    }
  }
  return out;
}

export function matchFieldsToSlotsLocal(
  fields: ExtractedField[],
  slots: TemplateSlot[]
): FieldMapping[] {
  return slots.map((slot) => {
    const slotNorm = slot.normalized_label || normalizeVi(slot.label);
    let bestField: ExtractedField | null = null;
    let bestScore = 0;
    for (const fld of fields) {
      const fn = fld.normalized_key || normalizeVi(fld.key);
      const sc = similarityScore(slotNorm, fn);
      if (sc > bestScore) {
        bestScore = sc;
        bestField = fld;
      }
    }
    const matched = bestField !== null && bestScore >= 0.62;
    return {
      slot_id: slot.id,
      placeholder: slot.placeholder,
      location_type: slot.location_type,
      value: matched && bestField ? bestField.value : "",
      matched_from: matched && bestField ? bestField.key : "",
      confidence: matched ? Math.round(bestScore * 1000) / 10 : 0,
      sheet_name: slot.sheet_name,
      cell_ref: slot.cell_ref,
      col_letter: slot.col_letter,
      row_index: slot.row_index,
      table_index: slot.table_index,
      col_index: slot.col_index,
    };
  });
}

export function matchTableRowsToColumnsLocal(
  extractedTables: ExtractedTable[],
  slots: TemplateSlot[],
  fields: ExtractedField[]
): Record<string, string>[] {
  const colSlots = slots.filter(
    (s) => s.location_type === "xlsx_table_column" || s.location_type === "docx_table_column"
  );
  if (colSlots.length === 0 || extractedTables.length === 0) return [];

  let bestTbl: ExtractedTable | null = null;
  let bestMap = new Map<number, TemplateSlot>();
  let bestHits = 0;

  for (const tbl of extractedTables) {
    const cMap = new Map<number, TemplateSlot>();
    const used = new Set<string>();
    tbl.headers.forEach((hName, imgIdx) => {
      const hn = normalizeVi(hName);
      if (!hn) return;
      let bestSlot: TemplateSlot | null = null;
      let bestSc = 0;
      for (const slot of colSlots) {
        if (used.has(slot.id)) continue;
        const sc = similarityScore(slot.normalized_label || normalizeVi(slot.label), hn);
        if (sc > bestSc) {
          bestSc = sc;
          bestSlot = slot;
        }
      }
      if (bestSlot && bestSc >= 0.62) {
        cMap.set(imgIdx, bestSlot);
        used.add(bestSlot.id);
      }
    });
    if (cMap.size > bestHits) {
      bestHits = cMap.size;
      bestTbl = tbl;
      bestMap = cMap;
    }
  }

  if (!bestTbl || bestHits < 2) return [];

  const mappedIds = new Set(Array.from(bestMap.values()).map((s) => s.id));
  const unmapped = colSlots.filter((s) => !mappedIds.has(s.id));
  const defaults = matchFieldsToSlotsLocal(fields, unmapped).filter((m) => m.value);

  const rowsOut: Record<string, string>[] = [];
  for (const rawRow of bestTbl.rows) {
    const rowObj: Record<string, string> = {};
    bestMap.forEach((slot, imgIdx) => {
      if (imgIdx < rawRow.length) rowObj[slot.id] = rawRow[imgIdx];
    });
    for (const def of defaults) {
      if (!rowObj[def.slot_id]) rowObj[def.slot_id] = def.value;
    }
    if (Object.values(rowObj).some((v) => v.trim())) rowsOut.push(rowObj);
  }
  return rowsOut;
}
