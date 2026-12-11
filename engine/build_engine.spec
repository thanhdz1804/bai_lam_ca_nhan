# -*- mode: python ; coding: utf-8 -*-
from pathlib import Path
from PyInstaller.utils.hooks import collect_submodules

block_cipher = None
ENGINE_ROOT = Path(".").resolve()

hidden_imports = (
    collect_submodules("uvicorn")
    + collect_submodules("fastapi")
    + collect_submodules("starlette")
    + collect_submodules("pydantic")
    + [
        "cv2",
        "numpy",
        "pytesseract",
        "PIL",
        "docx",
        "openpyxl",
        "python_multipart",
        "multipart",
    ]
)

a = Analysis(
    [str(ENGINE_ROOT / "server.py")],
    pathex=[str(ENGINE_ROOT)],
    binaries=[],
    datas=[
        (str(ENGINE_ROOT / "models.py"), "."),
        (str(ENGINE_ROOT / "vision"), "vision"),
        (str(ENGINE_ROOT / "generators"), "generators"),
        (str(ENGINE_ROOT / "samples"), "samples"),
    ],
    hiddenimports=hidden_imports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=["tkinter", "matplotlib", "scipy", "pandas"],
    win_no_prefer_redirects=False,
    win_private_assemblies=False,
    cipher=block_cipher,
    noarchive=False,
)

pyz = PYZ(a.pure, a.zipped_data, cipher=block_cipher)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="docclone-engine",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=True,
    console=False,
    disable_windowed_traceback=False,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.zipfiles,
    a.datas,
    strip=False,
    upx=True,
    upx_exclude=[],
    name="docclone-engine",
)
