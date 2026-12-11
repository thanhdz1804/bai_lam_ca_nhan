from __future__ import annotations

from pathlib import Path
from PIL import Image, ImageDraw

BUILD_DIR = Path(__file__).resolve().parent.parent / "build"
BUILD_DIR.mkdir(parents=True, exist_ok=True)


def create_app_icons() -> None:
    size = 512
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    # Outer squircle background (deep precision teal #0F5C52 with subtle top highlight)
    margin = 24
    draw.rounded_rectangle(
        (margin, margin, size - margin, size - margin),
        radius=104,
        fill=(15, 92, 82, 255),
    )
    draw.rounded_rectangle(
        (margin + 8, margin + 8, size - margin - 8, size - margin - 8),
        radius=96,
        outline=(255, 255, 255, 42),
        width=4,
    )

    # Back document sheet (image source) slightly tilted/offset left
    draw.rounded_rectangle((110, 108, 326, 376), radius=24, fill=(227, 241, 238, 230))
    # Scanner horizontal beam accent across back sheet
    draw.rounded_rectangle((96, 212, 340, 226), radius=7, fill=(245, 158, 11, 255))

    # Front reconstructed A4 document sheet (crisp white with folded corner + blue/green grid lines)
    draw.rounded_rectangle((184, 138, 404, 412), radius=24, fill=(255, 255, 255, 255))
    draw.rounded_rectangle((184, 138, 404, 412), radius=24, outline=(11, 71, 63, 70), width=4)

    # Header bar on cloned sheet
    draw.rounded_rectangle((216, 174, 372, 196), radius=8, fill=(29, 78, 216, 255))
    # Text lines
    draw.rounded_rectangle((216, 214, 336, 228), radius=6, fill=(100, 116, 139, 180))
    # Reconstructed table grid block inside sheet
    draw.rounded_rectangle((216, 248, 372, 370), radius=10, outline=(15, 92, 82, 210), width=5)
    draw.rectangle((218, 250, 370, 282), fill=(15, 92, 82, 220))
    draw.line([(218, 314), (370, 314)], fill=(15, 92, 82, 160), width=4)
    draw.line([(218, 342), (370, 342)], fill=(15, 92, 82, 160), width=4)
    draw.line([(272, 250), (272, 370)], fill=(15, 92, 82, 160), width=4)
    draw.line([(322, 250), (322, 370)], fill=(15, 92, 82, 160), width=4)

    # Save 512x512 PNG
    png_path = BUILD_DIR / "icon.png"
    img.save(png_path, format="PNG")

    # Save multi-resolution Windows ICO (16, 24, 32, 48, 64, 128, 256)
    ico_path = BUILD_DIR / "icon.ico"
    img.save(
        ico_path,
        format="ICO",
        sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
    )

    # Also save crisp vector SVG emblem for web/UI header
    svg = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <rect x="24" y="24" width="464" height="464" rx="104" fill="#0F5C52"/>
  <rect x="32" y="32" width="448" height="448" rx="96" fill="none" stroke="rgba(255,255,255,0.22)" stroke-width="4"/>
  <rect x="110" y="108" width="216" height="268" rx="24" fill="#E3F1EE" opacity="0.92"/>
  <rect x="96" y="212" width="244" height="14" rx="7" fill="#F59E0B"/>
  <rect x="184" y="138" width="220" height="274" rx="24" fill="#FFFFFF" stroke="rgba(11,71,63,0.28)" stroke-width="4"/>
  <rect x="216" y="174" width="156" height="22" rx="8" fill="#1D4ED8"/>
  <rect x="216" y="214" width="120" height="14" rx="6" fill="#64748B" opacity="0.72"/>
  <rect x="216" y="248" width="156" height="122" rx="10" fill="none" stroke="#0F5C52" stroke-width="5"/>
  <rect x="218" y="250" width="152" height="32" fill="#0F5C52"/>
  <line x1="218" y1="314" x2="370" y2="314" stroke="#0F5C52" stroke-width="4" opacity="0.65"/>
  <line x1="218" y1="342" x2="370" y2="342" stroke="#0F5C52" stroke-width="4" opacity="0.65"/>
  <line x1="272" y1="250" x2="272" y2="370" stroke="#0F5C52" stroke-width="4" opacity="0.65"/>
  <line x1="322" y1="250" x2="322" y2="370" stroke="#0F5C52" stroke-width="4" opacity="0.65"/>
</svg>
"""
    (BUILD_DIR / "icon.svg").write_text(svg, encoding="utf-8")
    print(f"Generated icons in {BUILD_DIR}: icon.png, icon.ico, icon.svg")


if __name__ == "__main__":
    create_app_icons()
