
from __future__ import annotations

import mimetypes
from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from .inspection import Settings, VisionGuardEngine, decode_image

STATIC_DIR = Path(__file__).resolve().parent / "static"
mimetypes.add_type("image/webp", ".webp")  # not registered by default on Windows
MAX_UPLOAD_BYTES = 25 * 1024 * 1024

app = FastAPI(title="VisionGuard", version="1.0")
engine: VisionGuardEngine | None = None


@app.on_event("startup")
def _load_models():
    global engine
    engine = VisionGuardEngine()


def _engine() -> VisionGuardEngine:
    if engine is None:
        raise HTTPException(503, "Models are still loading")
    return engine


async def _read_image(file: UploadFile):
    data = await file.read()
    if not data:
        raise HTTPException(400, "Empty file")
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, "File too large (max 25 MB)")
    try:
        return decode_image(data)
    except ValueError as e:
        raise HTTPException(400, str(e))


def _settings(conf: float, severity_threshold: float, iou: float, use_roi: bool) -> Settings:
    if not 0.001 <= conf <= 1:
        raise HTTPException(400, "conf must be in [0.001, 1]")
    if not 0 <= severity_threshold <= 100:
        raise HTTPException(400, "severity_threshold must be in [0, 100]")
    if not 0.05 <= iou <= 0.95:
        raise HTTPException(400, "iou must be in [0.05, 0.95]")
    return Settings(conf=conf, severity_threshold=severity_threshold, iou=iou, use_roi=use_roi)


@app.get("/api/info")
def info():
    return _engine().info()


@app.post("/api/classify")
async def classify(file: UploadFile = File(...)):
    image = await _read_image(file)
    return _engine().classify(image, top_k=15)


@app.post("/api/inspect")
async def inspect(
    file: UploadFile = File(...),
    category: str = Form("auto"),
    conf: float = Form(0.09),
    severity_threshold: float = Form(5.0),
    iou: float = Form(0.7),
    use_roi: bool = Form(True),
    with_images: bool = Form(True),
):
    image = await _read_image(file)
    s = _settings(conf, severity_threshold, iou, use_roi)
    try:
        out = _engine().inspect(image, category, s, with_images=with_images)
    except ValueError as e:
        raise HTTPException(400, str(e))
    out["filename"] = file.filename
    return out


@app.post("/api/lighting")
async def lighting(
    file: UploadFile = File(...),
    category: str = Form("auto"),
    conf: float = Form(0.09),
    severity_threshold: float = Form(5.0),
    iou: float = Form(0.7),
    use_roi: bool = Form(True),
):
    image = await _read_image(file)
    s = _settings(conf, severity_threshold, iou, use_roi)
    try:
        return _engine().lighting_test(image, category, s)
    except ValueError as e:
        raise HTTPException(400, str(e))


app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")


@app.get("/")
def index():
    return FileResponse(STATIC_DIR / "index.html")
