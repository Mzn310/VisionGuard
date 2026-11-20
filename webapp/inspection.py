"""
VisionGuard inspection engine.

A clean, runnable port of the pipeline developed in Product.ipynb / Vision.ipynb:

    1. Product classifier (YOLO11s-cls, 15 MVTec AD classes)  -> which product is this?
    2. Inspection-area (ROI) mask per category                -> where should we look?
    3. Defect segmentation (YOLOv8s-seg V4, class "defect")    -> where are the defects?
    4. Coverage = defect pixels inside ROI / ROI pixels        -> how much is affected?
    5. Decision: any detection >= conf  -> REJECT, else PASS
       Severity: coverage < severity_threshold -> Minor, else Severe
"""

from __future__ import annotations

import base64
import threading
import time
from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np
import torch
from ultralytics import YOLO

ROOT = Path(__file__).resolve().parent.parent
MODEL_DIR = ROOT / "model"
CLASSIFIER_PATH = MODEL_DIR / "Vision_ProductClassifier_best.pt"
SEGMENTER_PATH = MODEL_DIR / "Vision_V4_best.pt"

# Thresholds fixed in the notebooks
V4_LOCKED_CONF = 0.090          # Vision.ipynb: calibrated on validation (recall >= 95%, best F1)
V1_LOCKED_CONF = 0.05           # Product.ipynb: locked threshold for the V1 model
SEVERITY_THRESHOLD = 5.0        # % of inspection area -> Minor / Severe
SWEEP_FLOOR_CONF = 0.001        # predict once at a very low conf, filter afterwards
MAX_DET = 20                    # top detections kept (max_conf is unaffected by this cap)

ALL_CATEGORIES = [
    "bottle", "cable", "capsule", "carpet", "grid",
    "hazelnut", "leather", "metal_nut", "pill", "screw",
    "tile", "toothbrush", "transistor", "wood", "zipper",
]

FULL_SURFACE = {"carpet", "grid", "leather", "tile", "wood", "zipper"}
FILLED_OBJECTS = {"bottle", "capsule", "hazelnut", "metal_nut", "pill", "toothbrush"}

ROI_STRATEGY = {
    **{c: "Full surface (100% of image)" for c in FULL_SURFACE},
    **{c: "Foreground (border-colour difference + Otsu), largest component, holes filled"
       for c in FILLED_OBJECTS},
    "screw": "Foreground (border-colour difference + Otsu), no hole filling",
    "cable": "Fixed centred circle (radius = 39% of min side)",
    "transistor": "Fixed body rectangle + 3 lead corridors",
}


# --------------------------------------------------------------------------- #
# Inspection-area (ROI) masks
# --------------------------------------------------------------------------- #

def largest_component(mask: np.ndarray) -> np.ndarray:
    n, labels, stats, _ = cv2.connectedComponentsWithStats(mask.astype(np.uint8), connectivity=8)
    if n <= 1:
        return mask.astype(np.uint8)
    largest = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
    return (labels == largest).astype(np.uint8)


def fill_external_contours(mask: np.ndarray) -> np.ndarray:
    contours, _ = cv2.findContours((mask * 255).astype(np.uint8), cv2.RETR_EXTERNAL,
                                   cv2.CHAIN_APPROX_SIMPLE)
    filled = np.zeros_like(mask, dtype=np.uint8)
    cv2.drawContours(filled, contours, -1, 1, thickness=cv2.FILLED)
    return filled


def border_foreground_mask(image: np.ndarray) -> np.ndarray:
    h, w = image.shape[:2]
    b = max(10, int(min(h, w) * 0.04))
    border = np.concatenate([
        image[:b, :, :].reshape(-1, 3),
        image[-b:, :, :].reshape(-1, 3),
        image[:, :b, :].reshape(-1, 3),
        image[:, -b:, :].reshape(-1, 3),
    ])
    background = np.median(border, axis=0).astype(np.float32)
    distance = np.linalg.norm(image.astype(np.float32) - background, axis=2)
    distance_norm = cv2.normalize(distance, None, 0, 255, cv2.NORM_MINMAX).astype(np.uint8)
    _, mask = cv2.threshold(distance_norm, 0, 1, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (11, 11))
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, kernel, iterations=2)
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, kernel, iterations=1)
    return mask.astype(np.uint8)


def cable_inspection_mask(image: np.ndarray) -> np.ndarray:
    h, w = image.shape[:2]
    mask = np.zeros((h, w), dtype=np.uint8)
    cv2.circle(mask, (w // 2, h // 2), int(min(h, w) * 0.39), 1, -1)
    return mask


def transistor_inspection_mask(image: np.ndarray) -> np.ndarray:
    h, w = image.shape[:2]
    mask = np.zeros((h, w), dtype=np.uint8)

    def P(x, y):
        return [int(x * w), int(y * h)]

    # Main body
    cv2.rectangle(mask, (int(0.285 * w), int(0.235 * h)), (int(0.715 * w), int(0.615 * h)), 1, -1)
    # Lead corridors (left, center, right)
    leads = [
        [P(.300, .570), P(.405, .570), P(.390, .720), P(.335, .900), P(.255, .900), P(.315, .700)],
        [P(.445, .570), P(.555, .570), P(.555, .910), P(.445, .910)],
        [P(.595, .570), P(.700, .570), P(.685, .700), P(.745, .900), P(.665, .900), P(.610, .720)],
    ]
    for pts in leads:
        cv2.fillPoly(mask, [np.array(pts, dtype=np.int32)], 1)

    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9))
    return cv2.morphologyEx(mask, cv2.MORPH_CLOSE, kernel)


def get_inspection_mask(image: np.ndarray, category: str) -> np.ndarray:
    h, w = image.shape[:2]
    if category in FULL_SURFACE:
        return np.ones((h, w), dtype=np.uint8)
    if category == "cable":
        return cable_inspection_mask(image)
    if category == "transistor":
        return transistor_inspection_mask(image)
    if category in FILLED_OBJECTS:
        return fill_external_contours(largest_component(border_foreground_mask(image)))
    if category == "screw":
        return border_foreground_mask(image)
    raise ValueError(f"Unknown category: {category}")


# --------------------------------------------------------------------------- #
# Lighting variants (Vision.ipynb, robustness check used to motivate V4)
# --------------------------------------------------------------------------- #

def lighting_versions(img: np.ndarray) -> list[tuple[str, np.ndarray]]:
    return [
        ("Original", img),
        ("Dark", cv2.convertScaleAbs(img, alpha=0.70, beta=-15)),
        ("Bright", cv2.convertScaleAbs(img, alpha=1.20, beta=20)),
        ("Gamma Dark", np.uint8(np.power(img / 255.0, 1.35) * 255)),
        ("Gamma Bright", np.uint8(np.power(img / 255.0, 0.75) * 255)),
    ]


# --------------------------------------------------------------------------- #
# Visualisation helpers
# --------------------------------------------------------------------------- #

def to_data_url(image_bgr: np.ndarray, max_side: int = 900, quality: int = 88) -> str:
    h, w = image_bgr.shape[:2]
    scale = min(1.0, max_side / max(h, w))
    if scale < 1.0:
        image_bgr = cv2.resize(image_bgr, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)
    ok, buf = cv2.imencode(".jpg", image_bgr, [cv2.IMWRITE_JPEG_QUALITY, quality])
    if not ok:
        raise RuntimeError("Could not encode image")
    return "data:image/jpeg;base64," + base64.b64encode(buf.tobytes()).decode("ascii")


def tint(image: np.ndarray, mask: np.ndarray, bgr: tuple[int, int, int], alpha: float = 0.45,
         contour: tuple[int, int, int] | None = None, thickness: int = 3) -> np.ndarray:
    out = image.copy()
    m = mask.astype(bool)
    if m.any():
        color = np.array(bgr, dtype=np.float32)
        out[m] = ((1 - alpha) * out[m].astype(np.float32) + alpha * color).astype(np.uint8)
    if contour is not None:
        contours, _ = cv2.findContours(m.astype(np.uint8) * 255, cv2.RETR_EXTERNAL,
                                       cv2.CHAIN_APPROX_SIMPLE)
        cv2.drawContours(out, contours, -1, contour, thickness)
    return out


def decode_image(data: bytes) -> np.ndarray:
    arr = np.frombuffer(data, dtype=np.uint8)
    image = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if image is None:
        raise ValueError("Could not decode image (unsupported or corrupted file).")
    return image


# --------------------------------------------------------------------------- #
# Engine
# --------------------------------------------------------------------------- #

@dataclass
class Settings:
    conf: float = V4_LOCKED_CONF
    severity_threshold: float = SEVERITY_THRESHOLD
    iou: float = 0.7
    imgsz: int = 640
    use_roi: bool = True


class VisionGuardEngine:
    def __init__(self):
        self.device = 0 if torch.cuda.is_available() else "cpu"
        self.device_name = torch.cuda.get_device_name(0) if torch.cuda.is_available() else "CPU"
        self.classifier = YOLO(str(CLASSIFIER_PATH))
        self.segmenter = YOLO(str(SEGMENTER_PATH))
        self._lock = threading.Lock()  # ultralytics predictors are not thread-safe
        # warm-up so the first request is not slow
        dummy = np.full((256, 256, 3), 127, dtype=np.uint8)
        with self._lock:
            self.classifier.predict(dummy, imgsz=224, device=self.device, verbose=False)
            self.segmenter.predict(dummy, imgsz=640, device=self.device, verbose=False)

    # ---------------- info ----------------
    def info(self) -> dict:
        return {
            "device": self.device_name,
            "classifier": {
                "file": CLASSIFIER_PATH.name,
                "task": self.classifier.task,
                "classes": self.classifier.names,
                "imgsz": 224,
                "base": "YOLO11s-cls",
            },
            "segmenter": {
                "file": SEGMENTER_PATH.name,
                "task": self.segmenter.task,
                "classes": self.segmenter.names,
                "imgsz": 640,
                "base": "YOLOv8s-seg (V1) fine-tuned with lighting augmentation (V4)",
            },
            "defaults": {
                "conf": V4_LOCKED_CONF,
                "v1_conf": V1_LOCKED_CONF,
                "severity_threshold": SEVERITY_THRESHOLD,
                "iou": 0.7,
            },
            "categories": ALL_CATEGORIES,
            "roi_strategy": ROI_STRATEGY,
        }

    # ---------------- classification ----------------
    def classify(self, image: np.ndarray, top_k: int = 5) -> dict:
        t0 = time.perf_counter()
        with self._lock:
            r = self.classifier.predict(image, imgsz=224, device=self.device, verbose=False)[0]
        probs = r.probs.data.cpu().numpy()
        order = np.argsort(-probs)[:top_k]
        top = [{"category": self.classifier.names[int(i)], "prob": float(probs[i])} for i in order]
        return {"top1": top[0]["category"], "top1_conf": top[0]["prob"], "top": top,
                "ms": round((time.perf_counter() - t0) * 1000, 1)}

    # ---------------- segmentation ----------------
    def _segment(self, image: np.ndarray, s: Settings):
        """Predict once at a very low confidence; filtering by s.conf happens afterwards.
        This is equivalent to predicting at s.conf (NMS only suppresses a box by a
        higher-scoring one) and also yields the image's max confidence for threshold sweeps."""
        h, w = image.shape[:2]
        with self._lock:
            r = self.segmenter.predict(image, imgsz=s.imgsz, conf=SWEEP_FLOOR_CONF, iou=s.iou,
                                       device=self.device, retina_masks=True, max_det=MAX_DET,
                                       verbose=False)[0]
        dets = []
        if r.boxes is not None and len(r.boxes):
            confs = r.boxes.conf.cpu().numpy()
            boxes = r.boxes.xyxy.cpu().numpy()
            masks = r.masks.data.cpu().numpy() if r.masks is not None else None
            for i in range(len(confs)):
                m = None
                if masks is not None:
                    m = masks[i]
                    if m.shape != (h, w):
                        m = cv2.resize(m, (w, h), interpolation=cv2.INTER_NEAREST)
                    m = m > 0.5
                dets.append({"conf": float(confs[i]), "box": boxes[i].tolist(), "mask": m})
        return dets

    def inspect(self, image: np.ndarray, category: str | None, s: Settings,
                with_images: bool = True, classification: dict | None = None) -> dict:
        t0 = time.perf_counter()
        h, w = image.shape[:2]

        # 1. Product category
        if classification is None and (category in (None, "", "auto")):
            classification = self.classify(image)
        if category in (None, "", "auto"):
            category = classification["top1"]
            category_source = "classifier"
        else:
            category_source = "manual"
        if category not in ALL_CATEGORIES:
            raise ValueError(f"Unknown category: {category}")

        # 2. Inspection area
        if s.use_roi:
            roi = get_inspection_mask(image, category) > 0
        else:
            roi = np.ones((h, w), dtype=bool)
        roi_px = int(roi.sum())

        # 3. Defect segmentation
        all_dets = self._segment(image, s)
        max_conf_any = max((d["conf"] for d in all_dets), default=0.0)
        kept = [d for d in all_dets if d["conf"] >= s.conf]

        yolo_mask = np.zeros((h, w), dtype=bool)
        det_rows = []
        for i, d in enumerate(kept, 1):
            m = d["mask"] if d["mask"] is not None else np.zeros((h, w), dtype=bool)
            yolo_mask |= m
            x1, y1, x2, y2 = [int(round(v)) for v in d["box"]]
            det_rows.append({
                "id": i, "conf": round(d["conf"], 4), "box": [x1, y1, x2, y2],
                "mask_px": int(m.sum()), "inside_roi_px": int((m & roi).sum()),
            })

        # 4. Coverage
        final_mask = yolo_mask & roi
        defect_px = int(final_mask.sum())
        coverage = defect_px / roi_px * 100 if roi_px > 0 else 0.0

        # 5. Decision (detection) + severity (coverage)
        detected = len(kept) > 0
        if not detected:
            decision, severity = "PASS", "None"
        elif coverage < s.severity_threshold:
            decision, severity = "REJECT", "Minor"
        else:
            decision, severity = "REJECT", "Severe"

        max_conf = max((d["conf"] for d in kept), default=0.0)
        report = {
            "Product Category": category,
            "Category Source": category_source,
            "Defect Detected": "Yes" if detected else "No",
            "Defect Regions": len(kept),
            "Confidence (%)": round(max_conf * 100, 2),
            "Inspection Area (px)": roi_px,
            "Inspection Area (%)": round(roi_px / (h * w) * 100, 2),
            "Defect Area (px)": defect_px,
            "Affected Area (%)": round(coverage, 2),
            "Severity": severity,
            "Decision": decision,
        }

        out = {
            "report": report,
            "classification": classification,
            "detections": det_rows,
            "max_conf_any": round(max_conf_any, 5),
            "image_size": [w, h],
            "settings": s.__dict__,
            "ms": round((time.perf_counter() - t0) * 1000, 1),
        }

        if with_images:
            lw = max(2, round(max(h, w) / 400))
            fs = max(0.6, max(h, w) / 1000)
            result = tint(image, final_mask, (0, 0, 255), 0.45, contour=(0, 0, 255), thickness=lw + 1)
            for d in det_rows:
                x1, y1, x2, y2 = d["box"]
                cv2.rectangle(result, (x1, y1), (x2, y2), (0, 215, 255), lw)
                cv2.putText(result, f"#{d['id']} {d['conf']:.2f}", (x1, max(int(24 * fs), y1 - 8)),
                            cv2.FONT_HERSHEY_SIMPLEX, fs, (0, 215, 255), lw, cv2.LINE_AA)
            out["images"] = {
                "original": to_data_url(image),
                "yolo_mask": to_data_url(tint(image, yolo_mask, (0, 0, 255), 0.45)),
                "roi": to_data_url(tint(image, roi, (0, 255, 0), 0.35, contour=(0, 200, 0))),
                "final_mask": to_data_url(tint(image, final_mask, (0, 255, 255), 0.5)),
                "result": to_data_url(result),
            }
        return out

    def lighting_test(self, image: np.ndarray, category: str | None, s: Settings) -> dict:
        classification = None
        if category in (None, "", "auto"):
            classification = self.classify(image)
            category = classification["top1"]
        rows = []
        for name, variant in lighting_versions(image):
            r = self.inspect(variant, category, s, with_images=False, classification=classification)
            cls = self.classify(variant)
            rows.append({
                "variant": name,
                "decision": r["report"]["Decision"],
                "severity": r["report"]["Severity"],
                "confidence": r["report"]["Confidence (%)"],
                "coverage": r["report"]["Affected Area (%)"],
                "regions": r["report"]["Defect Regions"],
                "max_conf_any": r["max_conf_any"],
                "classifier": cls["top1"],
                "classifier_conf": round(cls["top1_conf"] * 100, 2),
                "image": to_data_url(variant, max_side=360, quality=80),
            })
        decisions = {r["decision"] for r in rows}
        return {"category": category, "rows": rows, "consistent": len(decisions) == 1}
