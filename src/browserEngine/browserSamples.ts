import { AlignmentType, Document, Packer, Paragraph, TextRun } from "docx";
import ExcelJS from "exceljs";
import type { TemplateInspectResponse } from "../types/document";
import { inspectTemplateBytesInBrowser } from "./browserTemplateFiller";

export async function generateSampleImageInBrowser(kind: "invoice" | "leave_form"): Promise<File> {
  const W = 1240;
  const H = 1754;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, W, H);

  if (kind === "leave_form") {
    ctx.fillStyle = "#111111";
    ctx.textAlign = "center";
    ctx.font = "bold 24px Georgia, 'Times New Roman', serif";
    ctx.fillText("CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM", W / 2, 110);
    ctx.fillText("Độc lập - Tự do - Hạnh phúc", W / 2, 148);
    ctx.fillRect(465, 165, 310, 2);

    ctx.font = "bold 36px Georgia, 'Times New Roman', serif";
    ctx.fillText("ĐƠN XIN NGHỈ PHÉP", W / 2, 260);
    ctx.font = "italic 23px Georgia, 'Times New Roman', serif";
    ctx.fillText("Kính gửi: Ban Giám đốc và Phòng Nhân sự", W / 2, 315);

    ctx.textAlign = "left";
    ctx.font = "24px Georgia, 'Times New Roman', serif";
    const lines = [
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
    ];
    let y = 410;
    for (const ln of lines) {
      ctx.fillText(ln, 120, y);
      y += 54;
    }

    ctx.textAlign = "center";
    ctx.font = "bold 24px Georgia, 'Times New Roman', serif";
    ctx.fillText("PHÊ DUYỆT CỦA QUẢN LÝ", 330, y + 180);
    ctx.fillText("NGƯỜI LÀM ĐƠN", 910, y + 180);
    ctx.font = "italic 22px Georgia, 'Times New Roman', serif";
    ctx.fillText("(Ký và ghi rõ họ tên)", 330, y + 218);
    ctx.fillText("(Ký và ghi rõ họ tên)", 910, y + 218);
    ctx.font = "bold 24px Georgia, 'Times New Roman', serif";
    ctx.fillText("Trần Thu Hương", 910, y + 320);

    const blob = await new Promise<Blob>((res) => canvas.toBlob((b) => res(b!), "image/png"));
    return new File([blob], "mau_don_xin_nghi_phep.png", { type: "image/png" });
  }

  // Realistic Vietnamese VAT Invoice sample
  ctx.textAlign = "left";
  ctx.fillStyle = "#1E3A5F";
  ctx.font = "bold 24px Arial, sans-serif";
  ctx.fillText("CÔNG TY TNHH CÔNG NGHỆ MINH AN", 90, 100);
  ctx.fillStyle = "#222222";
  ctx.font = "22px Arial, sans-serif";
  ctx.fillText("Địa chỉ: 128 Nguyễn Trãi, Thanh Xuân, Hà Nội", 90, 136);
  ctx.fillText("Mã số thuế: 0108924517", 90, 170);
  ctx.fillText("Điện thoại: 024 3856 7920", 90, 204);

  ctx.font = "bold 22px Arial, sans-serif";
  ctx.fillStyle = "#111111";
  ctx.fillText("Mẫu số: 01GTKT0/001", 830, 100);
  ctx.fillStyle = "#B91C1C";
  ctx.fillText("Số hóa đơn: HD-2026-0842", 830, 136);
  ctx.fillStyle = "#222222";
  ctx.font = "22px Arial, sans-serif";
  ctx.fillText("Ngày lập: 11/12/2026", 830, 170);

  ctx.fillStyle = "#1E3A5F";
  ctx.fillRect(90, 235, 1060, 3);

  ctx.textAlign = "center";
  ctx.font = "bold 38px Arial, sans-serif";
  ctx.fillText("HÓA ĐƠN GIÁ TRỊ GIA TĂNG", W / 2, 295);
  ctx.fillStyle = "#4B5563";
  ctx.font = "italic 22px Arial, sans-serif";
  ctx.fillText("(Bản thể hiện của hóa đơn điện tử)", W / 2, 338);

  ctx.textAlign = "left";
  ctx.fillStyle = "#111111";
  ctx.font = "22px Arial, sans-serif";
  const info = [
    "Họ và tên: Nguyễn Minh Thành",
    "Đơn vị: Công ty Cổ phần Thương mại Đông Á",
    "Địa chỉ: 45 Lê Lợi, Quận 1, TP. Hồ Chí Minh",
    "Số CCCD: 001098045218",
    "Số điện thoại: 0918 456 789",
    "Email: thanh.nguyen@donga.vn",
  ];
  let y = 405;
  for (const ln of info) {
    ctx.fillText(ln, 90, y);
    y += 42;
  }

  const xs = [90, 165, 575, 685, 795, 965, 1150];
  const ys = [675, 740, 805, 870, 935, 1000, 1065];
  ctx.fillStyle = "#1E3A5F";
  ctx.fillRect(xs[0], ys[0], xs[6] - xs[0], ys[1] - ys[0]);
  ctx.fillStyle = "#F3F6FA";
  ctx.fillRect(xs[0], ys[2], xs[6] - xs[0], ys[3] - ys[2]);
  ctx.fillRect(xs[0], ys[4], xs[6] - xs[0], ys[5] - ys[4]);
  ctx.fillStyle = "#E8EEF5";
  ctx.fillRect(xs[0], ys[5], xs[6] - xs[0], ys[6] - ys[5]);

  ctx.strokeStyle = "#334155";
  ctx.lineWidth = 2;
  for (const yy of ys) {
    ctx.beginPath();
    ctx.moveTo(xs[0], yy);
    ctx.lineTo(xs[6], yy);
    ctx.stroke();
  }
  xs.forEach((xx, idx) => {
    ctx.beginPath();
    ctx.moveTo(xx, ys[0]);
    ctx.lineTo(xx, idx >= 1 && idx <= 4 ? ys[5] : ys[6]);
    ctx.stroke();
  });

  const headers = ["STT", "Tên hàng hóa, dịch vụ", "ĐVT", "SL", "Đơn giá", "Thành tiền"];
  ctx.fillStyle = "#FFFFFF";
  ctx.font = "bold 21px Arial, sans-serif";
  ctx.textAlign = "center";
  headers.forEach((h, i) => ctx.fillText(h, (xs[i] + xs[i + 1]) / 2, ys[0] + 40));

  const rows = [
    ["1", "Máy quét tài liệu tốc độ cao", "Chiếc", "2", "4.500.000", "9.000.000"],
    ["2", "Bản quyền phần mềm văn phòng", "Gói", "5", "1.200.000", "6.000.000"],
    ["3", "Dịch vụ triển khai và cài đặt", "Lần", "1", "2.500.000", "2.500.000"],
    ["4", "Bảo trì hệ thống năm 2026", "Năm", "1", "1.500.000", "1.500.000"],
  ];
  ctx.font = "22px Arial, sans-serif";
  ctx.fillStyle = "#111111";
  rows.forEach((row, rIdx) => {
    const ry = ys[rIdx + 1] + 40;
    row.forEach((val, cIdx) => {
      if (cIdx === 0 || cIdx === 2 || cIdx === 3) {
        ctx.textAlign = "center";
        ctx.fillText(val, (xs[cIdx] + xs[cIdx + 1]) / 2, ry);
      } else if (cIdx === 4 || cIdx === 5) {
        ctx.textAlign = "right";
        ctx.fillText(val, xs[cIdx + 1] - 16, ry);
      } else {
        ctx.textAlign = "left";
        ctx.fillText(val, xs[cIdx] + 16, ry);
      }
    });
  });

  ctx.textAlign = "left";
  ctx.fillStyle = "#1E3A5F";
  ctx.font = "bold 22px Arial, sans-serif";
  ctx.fillText("Tổng cộng tiền thanh toán (VNĐ):", xs[0] + 20, ys[5] + 40);
  ctx.textAlign = "right";
  ctx.fillStyle = "#B91C1C";
  ctx.fillText("19.000.000", xs[6] - 16, ys[5] + 40);

  ctx.textAlign = "left";
  ctx.fillStyle = "#374151";
  ctx.font = "italic 21px Arial, sans-serif";
  ctx.fillText("Ghi chú: Thanh toán chuyển khoản trong vòng 07 ngày kể từ ngày xuất hóa đơn.", 90, 1145);

  ctx.textAlign = "center";
  ctx.fillStyle = "#111111";
  ctx.font = "bold 22px Arial, sans-serif";
  ctx.fillText("NGƯỜI MUA HÀNG", 300, 1265);
  ctx.fillText("NGƯỜI BÁN HÀNG", 930, 1265);
  ctx.fillStyle = "#4B5563";
  ctx.font = "italic 21px Arial, sans-serif";
  ctx.fillText("(Ký, ghi rõ họ tên)", 300, 1300);
  ctx.fillText("(Ký, đóng dấu, ghi rõ họ tên)", 930, 1300);

  const blob = await new Promise<Blob>((res) => canvas.toBlob((b) => res(b!), "image/png"));
  return new File([blob], "mau_hoa_don_gtgt.png", { type: "image/png" });
}

export async function generateSampleTemplateInBrowser(
  sampleType: "docx" | "xlsx"
): Promise<TemplateInspectResponse> {
  if (sampleType === "docx") {
    const doc = new Document({
      sections: [
        {
          children: [
            new Paragraph({
              alignment: AlignmentType.CENTER,
              children: [new TextRun({ text: "CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM", bold: true, size: 26, font: "Times New Roman" })],
            }),
            new Paragraph({
              alignment: AlignmentType.CENTER,
              children: [new TextRun({ text: "Độc lập - Tự do - Hạnh phúc", bold: true, size: 24, font: "Times New Roman" })],
            }),
            new Paragraph({
              alignment: AlignmentType.CENTER,
              spacing: { before: 240, after: 200 },
              children: [new TextRun({ text: "PHIẾU THÔNG TIN HỒ SƠ / GIAO DỊCH", bold: true, size: 32, color: "1E3A5F", font: "Times New Roman" })],
            }),
            ...[
              ["Họ và tên: ", "{{ho_va_ten}}"],
              ["Ngày sinh: ", "{{ngay_sinh}}"],
              ["Số CCCD: ", "{{so_cccd}}"],
              ["Đơn vị / Công ty: ", "{{don_vi}}"],
              ["Chức vụ: ", "{{chuc_vu}}"],
              ["Địa chỉ: ", "........................................................................"],
              ["Số điện thoại: ", "{{so_dien_thoai}}"],
              ["Email: ", "{{email}}"],
              ["Số hóa đơn: ", "{{so_hoa_don}}"],
              ["Tổng tiền thanh toán: ", "{{tong_tien}}"],
              ["Lý do / Ghi chú: ", "{{ly_do}}"],
            ].map(
              ([lbl, val]) =>
                new Paragraph({
                  spacing: { after: 100 },
                  children: [
                    new TextRun({ text: lbl, bold: true, size: 24, font: "Times New Roman" }),
                    new TextRun({ text: val, size: 24, font: "Times New Roman" }),
                  ],
                })
            ),
          ],
        },
      ],
    });
    const blob = await Packer.toBlob(doc);
    const buf = await blob.arrayBuffer();
    return inspectTemplateBytesInBrowser(buf, "mau_phieu_thong_tin.docx");
  }

  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Danh_Sach_Tong_Hop");
  ws.mergeCells("A1:H1");
  const title = ws.getCell("A1");
  title.value = "BẢNG TỔNG HỢP DỮ LIỆU TỰ ĐỘNG TỪ ẢNH";
  title.font = { name: "Arial", size: 14, bold: true, color: { argb: "FF1E3A5F" } };
  title.alignment = { horizontal: "center", vertical: "middle" };
  ws.getRow(1).height = 30;

  const headers = ["Họ và tên", "Đơn vị", "Số CCCD", "Số điện thoại", "Email", "Số hóa đơn", "Ngày lập", "Tổng tiền"];
  const widths = [24, 28, 16, 16, 24, 16, 14, 18];
  ws.getRow(3).height = 24;
  headers.forEach((h, idx) => {
    const col = idx + 1;
    ws.getColumn(col).width = widths[idx];
    const cell = ws.getCell(3, col);
    cell.value = h;
    cell.font = { name: "Arial", size: 11, bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E3A5F" } };
    cell.alignment = { horizontal: "center", vertical: "middle" };
    const thin = { style: "thin" as const, color: { argb: "FFCBD5E1" } };
    cell.border = { left: thin, right: thin, top: thin, bottom: thin };
  });

  const buf = await wb.xlsx.writeBuffer();
  return inspectTemplateBytesInBrowser(buf as ArrayBuffer, "mau_bang_tong_hop.xlsx");
}
