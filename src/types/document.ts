export interface BoundingBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type TextAlign = "left" | "center" | "right" | "justify";

export interface TextStyle {
  font_family: string;
  font_size: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  color: string;
  align: TextAlign;
}

export interface TextRun {
  text: string;
  style: TextStyle;
  bbox?: BoundingBox | null;
  confidence: number;
}

export interface TableCellModel {
  row: number;
  col: number;
  rowspan: number;
  colspan: number;
  text: string;
  runs: TextRun[];
  style: TextStyle;
  bg_color?: string | null;
  border_color: string;
  border_width: number;
  valign: "top" | "middle" | "bottom";
  bbox?: BoundingBox | null;
}

export interface TableModel {
  id: string;
  bbox: BoundingBox;
  rows: number;
  cols: number;
  col_widths_ratio: number[];
  row_heights_pt: number[];
  has_borders: boolean;
  border_style: "all" | "horizontal" | "none";
  border_color: string;
  cells: TableCellModel[];
}

export interface DocumentBlock {
  id: string;
  type: "paragraph" | "heading" | "table" | "divider" | "image_region" | "columns";
  bbox: BoundingBox;
  text: string;
  runs: TextRun[];
  style: TextStyle;
  space_before_pt: number;
  space_after_pt: number;
  line_spacing: number;
  indent_left_pt: number;
  first_line_indent_pt?: number;
  table?: TableModel | null;
  line_color: string;
  line_thickness_pt: number;
  image_base64?: string | null;
  width_ratio: number;
  region_label?: string;
  columns: DocumentBlock[][];
  col_widths_ratio: number[];
}

export interface PageSetup {
  width_px: number;
  height_px: number;
  orientation: "portrait" | "landscape";
  width_pt: number;
  height_pt: number;
  margin_top_pt: number;
  margin_bottom_pt: number;
  margin_left_pt: number;
  margin_right_pt: number;
  skew_angle_deg: number;
}

export interface ExtractedField {
  id: string;
  key: string;
  value: string;
  normalized_key: string;
  confidence: number;
  source: "key_value" | "table_header" | "pattern" | "line";
  bbox?: BoundingBox | null;
}

export interface ExtractedTable {
  table_id: string;
  headers: string[];
  rows: string[][];
}

export interface MathCheckItem {
  table_id: string;
  row: number;
  description: string;
  status: "verified" | "mismatch";
  expected: string;
  actual: string;
}

export interface DocumentLayout {
  doc_id: string;
  filename: string;
  page: PageSetup;
  blocks: DocumentBlock[];
  extracted_fields: ExtractedField[];
  extracted_tables: ExtractedTable[];
  math_checks: MathCheckItem[];
  raw_text: string;
  avg_confidence: number;
  fidelity_score: number;
  detected_fonts: string[];
  processed_image_base64?: string | null;
  stats: {
    paragraphs?: number;
    tables?: number;
    columns_zones?: number;
    visual_regions?: number;
    skew_corrected_deg?: number;
    shadow_removed?: boolean;
    perspective_corrected?: boolean;
  };
}

export interface AnalyzeOptions {
  lang?: string;
  autoDeskew?: boolean;
  removeShadow?: boolean;
  autoPerspective?: boolean;
  rotateDeg?: number;
}

export interface EngineHealth {
  status: string;
  mode?: "desktop" | "browser";
  offline: boolean;
  opencv_version: string;
  tesseract_version: string;
  tesseract_languages: string[];
  vietnamese_ready: boolean;
}

export interface TemplateSlot {
  id: string;
  label: string;
  normalized_label: string;
  placeholder: string;
  location_type:
    | "docx_placeholder"
    | "docx_dotted_line"
    | "docx_blank_colon"
    | "docx_table_cell"
    | "docx_table_column"
    | "xlsx_placeholder"
    | "xlsx_key_cell"
    | "xlsx_table_column";
  sample_context: string;
  sheet_name?: string | null;
  cell_ref?: string | null;
  col_letter?: string | null;
  row_index?: number | null;
  table_index?: number | null;
  col_index?: number | null;
}

export interface TemplateInspectResponse {
  template_id: string;
  filename: string;
  file_type: "docx" | "xlsx";
  slots: TemplateSlot[];
  preview_lines: string[];
  sheet_names: string[];
  next_append_row?: number | null;
  existing_data_rows: number;
}

export interface FieldMapping {
  slot_id: string;
  placeholder: string;
  location_type: string;
  value: string;
  matched_from?: string;
  confidence?: number;
  sheet_name?: string | null;
  cell_ref?: string | null;
  col_letter?: string | null;
  row_index?: number | null;
  table_index?: number | null;
  col_index?: number | null;
}

export interface AutoMatchResponse {
  mappings: FieldMapping[];
  table_append_rows: Record<string, string>[];
}

export interface HistoryItem {
  id: string;
  savedAt: string;
  layout: DocumentLayout;
}

export type SelectionTarget =
  | { kind: "block"; blockId: string }
  | { kind: "column-item"; blockId: string; colIndex: number; itemId: string }
  | { kind: "table-cell"; blockId: string; row: number; col: number }
  | null;

declare global {
  interface Window {
    desktopAPI?: {
      isElectron: boolean;
      getEngineUrl: () => Promise<string>;
      saveFile: (
        defaultName: string,
        bytes: Uint8Array,
        filters: { name: string; extensions: string[] }[]
      ) => Promise<{ canceled: boolean; filePath?: string }>;
      openPath: (filePath: string) => Promise<void>;
      revealFile: (filePath: string) => Promise<void>;
    };
  }
}
