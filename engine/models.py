from __future__ import annotations

from typing import Any, Literal, Optional
from pydantic import BaseModel, Field


class BoundingBox(BaseModel):
    x: int
    y: int
    w: int
    h: int


class TextStyle(BaseModel):
    font_family: str = "Times New Roman"  # Times New Roman | Arial | Calibri | Courier New
    font_size: float = 12.0               # pt
    bold: bool = False
    italic: bool = False
    underline: bool = False
    color: str = "#111111"                # hex #RRGGBB
    align: Literal["left", "center", "right", "justify"] = "left"


class TextRun(BaseModel):
    text: str
    style: TextStyle
    bbox: Optional[BoundingBox] = None
    confidence: float = 100.0


class TableCellModel(BaseModel):
    row: int
    col: int
    rowspan: int = 1
    colspan: int = 1
    text: str = ""
    runs: list[TextRun] = Field(default_factory=list)
    style: TextStyle = Field(default_factory=TextStyle)
    bg_color: Optional[str] = None        # hex #RRGGBB or None
    border_color: str = "#222222"
    border_width: float = 0.75            # pt
    valign: Literal["top", "middle", "bottom"] = "middle"
    bbox: Optional[BoundingBox] = None


class TableModel(BaseModel):
    id: str
    bbox: BoundingBox
    rows: int
    cols: int
    col_widths_ratio: list[float]         # sum ~= 1.0 relative to table width
    row_heights_pt: list[float]
    has_borders: bool = True
    border_style: Literal["all", "horizontal", "none"] = "all"
    border_color: str = "#222222"
    cells: list[TableCellModel] = Field(default_factory=list)


class DocumentBlock(BaseModel):
    id: str
    type: Literal["paragraph", "heading", "table", "divider", "image_region", "columns"]
    bbox: BoundingBox
    text: str = ""
    runs: list[TextRun] = Field(default_factory=list)
    style: TextStyle = Field(default_factory=TextStyle)
    space_before_pt: float = 0.0
    space_after_pt: float = 4.0
    line_spacing: float = 1.15
    indent_left_pt: float = 0.0
    first_line_indent_pt: float = 0.0
    table: Optional[TableModel] = None
    line_color: str = "#222222"
    line_thickness_pt: float = 1.0
    image_base64: Optional[str] = None
    width_ratio: float = 0.2
    region_label: str = "image"
    columns: list[list["DocumentBlock"]] = Field(default_factory=list)
    col_widths_ratio: list[float] = Field(default_factory=list)


DocumentBlock.model_rebuild()


class PageSetup(BaseModel):
    width_px: int
    height_px: int
    orientation: Literal["portrait", "landscape"] = "portrait"
    width_pt: float = 595.28   # A4 portrait width
    height_pt: float = 841.89  # A4 portrait height
    margin_top_pt: float = 36.0
    margin_bottom_pt: float = 36.0
    margin_left_pt: float = 42.0
    margin_right_pt: float = 42.0
    skew_angle_deg: float = 0.0


class ExtractedField(BaseModel):
    id: str
    key: str
    value: str
    normalized_key: str
    confidence: float = 95.0
    source: Literal["key_value", "table_header", "pattern", "line"] = "key_value"
    bbox: Optional[BoundingBox] = None


class ExtractedTable(BaseModel):
    table_id: str
    headers: list[str]
    rows: list[list[str]]


class MathCheckItem(BaseModel):
    table_id: str
    row: int
    description: str
    status: Literal["verified", "mismatch"]
    expected: str
    actual: str


class DocumentLayout(BaseModel):
    doc_id: str
    filename: str
    page: PageSetup
    blocks: list[DocumentBlock]
    extracted_fields: list[ExtractedField] = Field(default_factory=list)
    extracted_tables: list[ExtractedTable] = Field(default_factory=list)
    math_checks: list[MathCheckItem] = Field(default_factory=list)
    raw_text: str = ""
    avg_confidence: float = 0.0
    fidelity_score: float = 98.0
    detected_fonts: list[str] = Field(default_factory=list)
    processed_image_base64: Optional[str] = None
    stats: dict[str, Any] = Field(default_factory=dict)


class TemplateSlot(BaseModel):
    id: str
    label: str
    normalized_label: str
    placeholder: str
    location_type: Literal[
        "docx_placeholder",
        "docx_dotted_line",
        "docx_blank_colon",
        "docx_table_cell",
        "docx_table_column",
        "xlsx_placeholder",
        "xlsx_key_cell",
        "xlsx_table_column",
    ]
    sample_context: str = ""
    sheet_name: Optional[str] = None
    cell_ref: Optional[str] = None
    col_letter: Optional[str] = None
    row_index: Optional[int] = None
    table_index: Optional[int] = None
    col_index: Optional[int] = None


class TemplateInspectResponse(BaseModel):
    template_id: str
    filename: str
    file_type: Literal["docx", "xlsx"]
    slots: list[TemplateSlot]
    preview_lines: list[str] = Field(default_factory=list)
    sheet_names: list[str] = Field(default_factory=list)
    next_append_row: Optional[int] = None
    existing_data_rows: int = 0


class FieldMapping(BaseModel):
    slot_id: str
    placeholder: str
    location_type: str
    value: str
    matched_from: str = ""
    confidence: float = 0.0
    sheet_name: Optional[str] = None
    cell_ref: Optional[str] = None
    col_letter: Optional[str] = None
    row_index: Optional[int] = None
    table_index: Optional[int] = None
    col_index: Optional[int] = None


class AutoMatchResponse(BaseModel):
    mappings: list[FieldMapping]
    table_append_rows: list[dict[str, str]] = Field(default_factory=list)


class AutoFillRequest(BaseModel):
    template_id: str
    mappings: list[FieldMapping] = Field(default_factory=list)
    batch_rows: list[dict[str, str]] = Field(default_factory=list)
    table_rows: list[list[str]] = Field(default_factory=list)
    output_filename: Optional[str] = None


class ExportCloneRequest(BaseModel):
    layout: DocumentLayout
    format: Literal["docx", "xlsx", "html", "json"]
    include_visual_regions: bool = True
    detect_formulas: bool = True
    output_filename: Optional[str] = None
