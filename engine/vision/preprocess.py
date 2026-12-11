from __future__ import annotations

import base64
from dataclasses import dataclass
from typing import Optional
import cv2
import numpy as np


@dataclass
class PreprocessedImage:
    color_bgr: np.ndarray        # Deskewed, cropped, enhanced BGR image (keeps exact ink & fill colors)
    gray: np.ndarray             # Grayscale version of color_bgr
    binary_inv: np.ndarray       # White foreground (255) on black background (0) for morphology/glyphs
    ocr_ready: np.ndarray        # High-contrast clean grayscale ready for Tesseract Vietnamese OCR
    skew_angle: float            # Estimated skew angle corrected (degrees)
    scale_factor: float          # Scaling applied relative to original image
    width: int
    height: int
    shadow_removed: bool = False
    perspective_corrected: bool = False


def decode_image_bytes(image_bytes: bytes) -> np.ndarray:
    arr = np.frombuffer(image_bytes, dtype=np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if img is None:
        raise ValueError("Không thể đọc định dạng ảnh. Vui lòng dùng PNG, JPG, WEBP hoặc BMP.")
    return img


def rotate_90_steps(img: np.ndarray, rotate_deg: int) -> np.ndarray:
    deg = rotate_deg % 360
    if deg == 90:
        return cv2.rotate(img, cv2.ROTATE_90_CLOCKWISE)
    if deg == 180:
        return cv2.rotate(img, cv2.ROTATE_180)
    if deg == 270:
        return cv2.rotate(img, cv2.ROTATE_90_COUNTERCLOCKWISE)
    return img


def crop_normalized(img: np.ndarray, crop_box: Optional[tuple[float, float, float, float]]) -> np.ndarray:
    if not crop_box:
        return img
    x1n, y1n, x2n, y2n = crop_box
    h, w = img.shape[:2]
    x1 = max(0, min(w - 10, int(round(x1n * w))))
    y1 = max(0, min(h - 10, int(round(y1n * h))))
    x2 = max(x1 + 10, min(w, int(round(x2n * w))))
    y2 = max(y1 + 10, min(h, int(round(y2n * h))))
    return img[y1:y2, x1:x2].copy()


def _order_quad_points(pts: np.ndarray) -> np.ndarray:
    rect = np.zeros((4, 2), dtype="float32")
    s = pts.sum(axis=1)
    rect[0] = pts[np.argmin(s)]   # top-left
    rect[2] = pts[np.argmax(s)]   # bottom-right
    diff = np.diff(pts, axis=1)
    rect[1] = pts[np.argmin(diff)]  # top-right
    rect[3] = pts[np.argmax(diff)]  # bottom-left
    return rect


def auto_perspective_flatten(color: np.ndarray) -> tuple[np.ndarray, bool]:
    """
    Detect a bright document sheet photographed against a darker background/desk and
    warp its 4 corners into a crisp rectangular top-down view.
    Leaves digital white-background screenshots completely untouched.
    """
    h, w = color.shape[:2]
    gray = cv2.cvtColor(color, cv2.COLOR_BGR2GRAY)

    # Check if image borders are actually darker (camera photo on desk) vs clean white digital page
    border = np.concatenate([gray[0:8, :].ravel(), gray[-8:, :].ravel(), gray[:, 0:8].ravel(), gray[:, -8:].ravel()])
    if float(np.median(border)) > 205.0:
        return color, False

    scale = min(1.0, 900.0 / max(h, w))
    small = cv2.resize(gray, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    blur = cv2.GaussianBlur(small, (5, 5), 0)
    edged = cv2.Canny(blur, 40, 140)
    edged = cv2.dilate(edged, cv2.getStructuringElement(cv2.MORPH_RECT, (5, 5)), iterations=1)

    contours, _ = cv2.findContours(edged, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    contours = sorted(contours, key=cv2.contourArea, reverse=True)[:5]

    img_area = small.shape[0] * small.shape[1]
    for cnt in contours:
        area = cv2.contourArea(cnt)
        if area < img_area * 0.35 or area > img_area * 0.98:
            continue
        peri = cv2.arcLength(cnt, True)
        approx = cv2.approxPolyDP(cnt, 0.02 * peri, True)
        if len(approx) == 4:
            pts = (approx.reshape(4, 2).astype("float32")) / scale
            rect = _order_quad_points(pts)
            (tl, tr, br, bl) = rect
            width_a = np.linalg.norm(br - bl)
            width_b = np.linalg.norm(tr - tl)
            max_w = int(max(width_a, width_b))
            height_a = np.linalg.norm(tr - br)
            height_b = np.linalg.norm(tl - bl)
            max_h = int(max(height_a, height_b))

            if max_w < 300 or max_h < 300:
                continue
            dst = np.array(
                [[0, 0], [max_w - 1, 0], [max_w - 1, max_h - 1], [0, max_h - 1]],
                dtype="float32",
            )
            M = cv2.getPerspectiveTransform(rect, dst)
            warped = cv2.warpPerspective(color, M, (max_w, max_h), flags=cv2.INTER_CUBIC)
            return warped, True

    return color, False


def remove_uneven_shadows(color: np.ndarray, force: bool = False) -> tuple[np.ndarray, bool]:
    """
    Remove uneven lighting / camera phone shadows from paper documents while preserving
    colored text, stamps, and shaded table headers!
    """
    gray = cv2.cvtColor(color, cv2.COLOR_BGR2GRAY)
    # Estimate background illumination smoothness; clean digital docs have near-uniform bright bg
    p90 = float(np.percentile(gray, 90))
    p50 = float(np.percentile(gray, 50))
    is_shadowed_photo = (p90 - p50 > 24.0) or (float(np.median(gray)) < 228.0 and float(np.std(gray)) > 35.0)

    if not force and not is_shadowed_photo:
        return color, False

    planes = cv2.split(color)
    norm_planes = []
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (21, 21))
    for plane in planes:
        dilated = cv2.dilate(plane, kernel)
        bg = cv2.medianBlur(dilated, 25)
        # Background division brightens shadowed regions smoothly to white (~255)
        diff = 255 - cv2.absdiff(plane, bg)
        # Preserve original vibrant colors where foreground isn't gray paper shadow
        norm = cv2.normalize(plane.astype(np.float32) / np.maximum(bg.astype(np.float32), 1.0) * 255.0, None, 0, 255, cv2.NORM_MINMAX)
        blended = cv2.addWeighted(norm.astype(np.uint8), 0.82, diff, 0.18, 0)
        norm_planes.append(blended)

    cleaned = cv2.merge(norm_planes)
    return cleaned, True


def estimate_skew_angle(gray: np.ndarray) -> float:
    """Estimate document skew angle in degrees using probabilistic Hough lines on text/table edges."""
    h, w = gray.shape[:2]
    scale = min(1.0, 1200.0 / max(h, w))
    small = cv2.resize(gray, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA) if scale < 1.0 else gray

    edges = cv2.Canny(small, 50, 150, apertureSize=3)
    lines = cv2.HoughLinesP(
        edges,
        rho=1,
        theta=np.pi / 180.0,
        threshold=80,
        minLineLength=max(40, int(small.shape[1] * 0.12)),
        maxLineGap=15,
    )
    if lines is None:
        return 0.0

    angles = []
    for x1, y1, x2, y2 in lines.reshape(-1, 4):
        dx = x2 - x1
        dy = y2 - y1
        if abs(dx) > abs(dy) * 3:
            angle = np.degrees(np.arctan2(dy, dx))
            if -14.0 <= angle <= 14.0:
                angles.append(angle)

    if len(angles) < 3:
        return 0.0

    median_angle = float(np.median(angles))
    if abs(median_angle) < 0.30:
        return 0.0
    return round(median_angle, 2)


def rotate_image_white_bg(img: np.ndarray, angle: float) -> np.ndarray:
    if abs(angle) < 0.01:
        return img
    h, w = img.shape[:2]
    center = (w / 2.0, h / 2.0)
    M = cv2.getRotationMatrix2D(center, angle, 1.0)
    cos = abs(M[0, 0])
    sin = abs(M[0, 1])
    new_w = int((h * sin) + (w * cos))
    new_h = int((h * cos) + (w * sin))
    M[0, 2] += (new_w / 2.0) - center[0]
    M[1, 2] += (new_h / 2.0) - center[1]
    return cv2.warpAffine(
        img,
        M,
        (new_w, new_h),
        flags=cv2.INTER_CUBIC,
        borderMode=cv2.BORDER_CONSTANT,
        borderValue=(255, 255, 255),
    )


def preprocess_document_image(
    image_bytes: bytes,
    auto_deskew: bool = True,
    remove_shadow: bool = True,
    auto_perspective: bool = False,
    rotate_deg: int = 0,
    crop_box: Optional[tuple[float, float, float, float]] = None,
    enhance_sharpness: bool = True,
    target_min_width: int = 1700,
    target_max_width: int = 2500,
) -> PreprocessedImage:
    """
    Full OpenCV preprocessing pipeline for both clean screenshots and smartphone paper photos:
    manual rotate/crop -> optional 4-corner perspective flatten -> shadow normalization ->
    resolution normalization -> Hough-line auto-deskew -> hybrid binarization & unsharp OCR prep.
    """
    raw = decode_image_bytes(image_bytes)
    if rotate_deg:
        raw = rotate_90_steps(raw, rotate_deg)
    if crop_box:
        raw = crop_normalized(raw, crop_box)

    perspective_corrected = False
    if auto_perspective:
        raw, perspective_corrected = auto_perspective_flatten(raw)

    orig_h, orig_w = raw.shape[:2]

    scale_factor = 1.0
    if orig_w < target_min_width:
        scale_factor = min(2.6, target_min_width / float(orig_w))
    elif orig_w > target_max_width:
        scale_factor = target_max_width / float(orig_w)

    if abs(scale_factor - 1.0) > 0.05:
        interp = cv2.INTER_CUBIC if scale_factor > 1.0 else cv2.INTER_AREA
        color = cv2.resize(raw, None, fx=scale_factor, fy=scale_factor, interpolation=interp)
    else:
        color = raw.copy()

    shadow_removed = False
    if remove_shadow:
        color, shadow_removed = remove_uneven_shadows(color, force=False)

    gray = cv2.cvtColor(color, cv2.COLOR_BGR2GRAY)

    skew_angle = 0.0
    if auto_deskew:
        skew_angle = estimate_skew_angle(gray)
        if abs(skew_angle) >= 0.30:
            color = rotate_image_white_bg(color, skew_angle)
            gray = cv2.cvtColor(color, cv2.COLOR_BGR2GRAY)

    blur = cv2.GaussianBlur(gray, (3, 3), 0)
    binary_adapt = cv2.adaptiveThreshold(
        blur, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, 25, 11
    )
    _, binary_otsu = cv2.threshold(blur, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
    binary_inv = cv2.bitwise_and(binary_adapt, binary_otsu)
    binary_inv = cv2.bitwise_or(
        binary_inv,
        cv2.adaptiveThreshold(gray, 255, cv2.ADAPTIVE_THRESH_MEAN_C, cv2.THRESH_BINARY_INV, 15, 14),
    )

    clahe = cv2.createCLAHE(clipLimit=1.7, tileGridSize=(8, 8))
    enhanced = clahe.apply(gray)
    ocr_ready = cv2.addWeighted(gray, 0.74, enhanced, 0.26, 0)

    if enhance_sharpness:
        gauss = cv2.GaussianBlur(ocr_ready, (0, 0), sigmaX=1.1)
        ocr_ready = cv2.addWeighted(ocr_ready, 1.32, gauss, -0.32, 0)

    h, w = color.shape[:2]
    return PreprocessedImage(
        color_bgr=color,
        gray=gray,
        binary_inv=binary_inv,
        ocr_ready=ocr_ready,
        skew_angle=skew_angle,
        scale_factor=scale_factor,
        width=w,
        height=h,
        shadow_removed=shadow_removed,
        perspective_corrected=perspective_corrected,
    )


def encode_image_base64(img_bgr: np.ndarray, max_dim: int = 1400, ext: str = ".png") -> str:
    h, w = img_bgr.shape[:2]
    out = img_bgr
    if max(h, w) > max_dim:
        scale = max_dim / float(max(h, w))
        out = cv2.resize(img_bgr, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)
    ok, buf = cv2.imencode(ext, out)
    if not ok:
        return ""
    mime = "image/png" if ext == ".png" else "image/jpeg"
    b64 = base64.b64encode(buf.tobytes()).decode("ascii")
    return f"data:{mime};base64,{b64}"


def cutout_visual_png_base64(crop_bgr: np.ndarray, max_dim: int = 480) -> str:
    """
    Convert a cropped logo/stamp/signature BGR patch into a clean transparent-background PNG
    by turning near-white paper pixels transparent while keeping colored stamps, logos, and dark ink crisp.
    """
    h, w = crop_bgr.shape[:2]
    if max(h, w) > max_dim:
        scale = max_dim / float(max(h, w))
        crop_bgr = cv2.resize(crop_bgr, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)

    hsv = cv2.cvtColor(crop_bgr, cv2.COLOR_BGR2HSV)
    gray = cv2.cvtColor(crop_bgr, cv2.COLOR_BGR2GRAY)

    # White paper has high brightness AND low saturation
    is_paper = (gray > 224) & (hsv[:, :, 1] < 32)
    alpha = np.where(is_paper, 0, 255).astype(np.uint8)
    # Soften anti-aliased fringe slightly
    alpha = cv2.GaussianBlur(alpha, (3, 3), 0)
    alpha = np.where(alpha < 35, 0, alpha).astype(np.uint8)

    bgra = cv2.cvtColor(crop_bgr, cv2.COLOR_BGR2BGRA)
    bgra[:, :, 3] = alpha
    ok, buf = cv2.imencode(".png", bgra)
    if not ok:
        return encode_image_base64(crop_bgr, max_dim=max_dim)
    b64 = base64.b64encode(buf.tobytes()).decode("ascii")
    return f"data:image/png;base64,{b64}"
