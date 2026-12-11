from __future__ import annotations

import json
import os
import shutil
import sys
import urllib.parse
from pathlib import Path
from typing import Optional

if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
    ENGINE_DIR = Path(sys._MEIPASS)
else:
    ENGINE_DIR = Path(__file__).resolve().parent

if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))

import cv2
import pytesseract
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response
from pydantic import BaseModel

from models import (
    AutoFillRequest,
    AutoMatchResponse,
    DocumentLayout,
    ExportCloneRequest,
    ExtractedField,
    ExtractedTable,
    TemplateInspectResponse,
    TemplateSlot,
)
from vision.ocr import analyze_document_image
from vision.extractor import match_fields_to_slots, match_table_rows_to_columns
from generators.word_gen import generate_clone_docx
from generators.excel_gen import generate_clone_xlsx
from generators.html_gen import generate_clone_html
from generators.template_filler import fill_template_bytes, inspect_template_bytes
from samples.sample_factory import (
    generate_sample_excel_template,
    generate_sample_invoice_png,
    generate_sample_leave_form_png,
    generate_sample_word_template,
)


def _configure_tesseract_paths() -> None:
    if os.environ.get("TESSERACT_CMD") and os.path.exists(os.environ["TESSERACT_CMD"]):
        pytesseract.pytesseract.tesseract_cmd = os.environ["TESSERACT_CMD"]
        return

    if shutil.which("tesseract"):
        return

    exe_dir = Path(sys.executable).resolve().parent
    candidates = [
        exe_dir / "tesseract" / "tesseract.exe",
        exe_dir.parent / "tesseract" / "tesseract.exe",
        Path("C:/Program Files/Tesseract-OCR/tesseract.exe"),
        Path("C:/Program Files (x86)/Tesseract-OCR/tesseract.exe"),
        Path("/opt/homebrew/bin/tesseract"),
        Path("/usr/local/bin/tesseract"),
    ]
    for cand in candidates:
        if cand.exists():
            pytesseract.pytesseract.tesseract_cmd = str(cand)
            td = cand.parent / "tessdata"
            if td.exists() and not os.environ.get("TESSDATA_PREFIX"):
                os.environ["TESSDATA_PREFIX"] = str(td)
            break


_configure_tesseract_paths()

app = FastAPI(title="DocClone Studio Offline Engine", version="2.1.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

TEMPLATE_STORE: dict[str, dict] = {}


def _content_disposition(filename: str) -> str:
    safe_ascii = filename.encode("ascii", "ignore").decode("ascii").strip() or "document"
    encoded = urllib.parse.quote(filename)
    return f"attachment; filename=\"{safe_ascii}\"; filename*=UTF-8''{encoded}"


@app.get("/api/health")
def health_check():
    langs: list[str] = []
    tess_ver = "unknown"
    tess_ok = False
    try:
        tess_ver = str(pytesseract.get_tesseract_version())
        langs = pytesseract.get_languages(config="")
        tess_ok = True
    except Exception as exc:
        tess_ver = f"error: {exc}"

    return {
        "status": "ok" if tess_ok else "degraded",
        "offline": True,
        "opencv_version": cv2.__version__,
        "tesseract_version": tess_ver,
        "tesseract_languages": langs,
        "vietnamese_ready": "vie" in langs,
    }


@app.post("/api/analyze", response_model=DocumentLayout)
async def analyze_image(
    file: UploadFile = File(...),
    lang: str = Form("vie+eng"),
    auto_deskew: bool = Form(True),
    remove_shadow: bool = Form(True),
    auto_perspective: bool = Form(False),
    rotate_deg: int = Form(0),
    crop_json: Optional[str] = Form(None),
):
    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="File ảnh trống.")

    crop_box: tuple[float, float, float, float] | None = None
    if crop_json:
        try:
            vals = json.loads(crop_json)
            if isinstance(vals, list) and len(vals) == 4:
                crop_box = (float(vals[0]), float(vals[1]), float(vals[2]), float(vals[3]))
        except Exception:
            crop_box = None

    try:
        return analyze_document_image(
            image_bytes=raw,
            filename=file.filename or "document.png",
            lang=lang,
            auto_deskew=auto_deskew,
            remove_shadow=remove_shadow,
            auto_perspective=auto_perspective,
            rotate_deg=rotate_deg,
            crop_box=crop_box,
        )
    except Exception as exc:
        raise HTTPException(status_code=422, detail=f"Lỗi phân tích ảnh: {exc}") from exc


@app.post("/api/export-clone")
def export_clone(req: ExportCloneRequest):
    base_name = Path(req.output_filename or req.layout.filename or "tai_lieu").stem
    if req.format == "docx":
        data = generate_clone_docx(req.layout, include_visual_regions=req.include_visual_regions)
        out_name = f"{base_name}_cloned.docx"
        mime = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    elif req.format == "xlsx":
        data = generate_clone_xlsx(req.layout, detect_formulas=req.detect_formulas)
        out_name = f"{base_name}_cloned.xlsx"
        mime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    elif req.format == "html":
        data = generate_clone_html(req.layout)
        out_name = f"{base_name}_cloned.html"
        mime = "text/html; charset=utf-8"
    elif req.format == "json":
        payload = {
            "filename": req.layout.filename,
            "avg_confidence": req.layout.avg_confidence,
            "fidelity_score": req.layout.fidelity_score,
            "detected_fonts": req.layout.detected_fonts,
            "extracted_fields": [f.model_dump() for f in req.layout.extracted_fields],
            "extracted_tables": [t.model_dump() for t in req.layout.extracted_tables],
            "math_checks": [m.model_dump() for m in req.layout.math_checks],
            "raw_text": req.layout.raw_text,
        }
        data = json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8")
        out_name = f"{base_name}_data.json"
        mime = "application/json; charset=utf-8"
    else:
        raise HTTPException(status_code=400, detail="Định dạng xuất phải là docx, xlsx, html hoặc json.")

    return Response(
        content=data,
        media_type=mime,
        headers={"Content-Disposition": _content_disposition(out_name)},
    )


@app.post("/api/template/inspect", response_model=TemplateInspectResponse)
async def inspect_template(file: UploadFile = File(...)):
    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="File mẫu trống.")
    fname = file.filename or "template.docx"
    try:
        info = inspect_template_bytes(raw, fname)
    except Exception as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    TEMPLATE_STORE[info.template_id] = {
        "bytes": raw,
        "filename": fname,
        "file_type": info.file_type,
        "slots": info.slots,
    }
    return info


class AutoMatchRequest(BaseModel):
    fields: list[ExtractedField]
    extracted_tables: list[ExtractedTable] = []
    slots: list[TemplateSlot]


@app.post("/api/template/auto-match", response_model=AutoMatchResponse)
def auto_match(req: AutoMatchRequest):
    mappings = match_fields_to_slots(req.fields, req.slots)
    table_append_rows = match_table_rows_to_columns(req.extracted_tables, req.slots, req.fields)
    return AutoMatchResponse(mappings=mappings, table_append_rows=table_append_rows)


@app.post("/api/template/fill")
def fill_template(req: AutoFillRequest):
    tpl = TEMPLATE_STORE.get(req.template_id)
    if not tpl:
        raise HTTPException(status_code=404, detail="Không tìm thấy file mẫu. Vui lòng tải lại file mẫu.")

    try:
        filled = fill_template_bytes(
            data=tpl["bytes"],
            file_type=tpl["file_type"],
            mappings=req.mappings,
            batch_rows=req.batch_rows,
            table_rows=req.table_rows,
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Lỗi điền file mẫu: {exc}") from exc

    base_name = Path(req.output_filename or tpl["filename"]).stem
    ext = tpl["file_type"]
    out_name = f"{base_name}_filled.{ext}"
    mime = (
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        if ext == "docx"
        else "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    )
    return Response(
        content=filled,
        media_type=mime,
        headers={"Content-Disposition": _content_disposition(out_name)},
    )


@app.get("/api/samples/image/{sample_name}")
def get_sample_image(sample_name: str):
    if sample_name == "invoice":
        data = generate_sample_invoice_png()
        fname = "mau_hoa_don_gtgt.png"
    elif sample_name == "leave_form":
        data = generate_sample_leave_form_png()
        fname = "mau_don_xin_nghi_phep.png"
    else:
        raise HTTPException(status_code=404, detail="Không tìm thấy ảnh mẫu.")
    return Response(
        content=data,
        media_type="image/png",
        headers={"Content-Disposition": _content_disposition(fname)},
    )


@app.post("/api/samples/load-template/{sample_type}", response_model=TemplateInspectResponse)
def load_sample_template(sample_type: str):
    if sample_type == "docx":
        data = generate_sample_word_template()
        fname = "mau_phieu_thong_tin.docx"
    elif sample_type == "xlsx":
        data = generate_sample_excel_template()
        fname = "mau_bang_tong_hop.xlsx"
    else:
        raise HTTPException(status_code=404, detail="Mẫu không hợp lệ.")
    info = inspect_template_bytes(data, fname)
    TEMPLATE_STORE[info.template_id] = {
        "bytes": data,
        "filename": fname,
        "file_type": info.file_type,
        "slots": info.slots,
    }
    return info


if __name__ == "__main__":
    import uvicorn

    port = int(os.environ.get("ENGINE_PORT", "18421"))
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="info")
