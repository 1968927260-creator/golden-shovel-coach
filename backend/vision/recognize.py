"""本地视觉识别：把游戏截图转成 BoardState（完全离线运行）。

两套后端，按可用性自动选择：
1) ONNX Runtime（若 data/models/board_detector.onnx 存在且安装了 onnxruntime）：
   预期输入 1x3x640x640 归一化 BGR，输出 N x 6 的 [x1,y1,x2,y2,class_id,score]，
   类别顺序与 data/models/labels.json 一致。这不是官方模型，需要自行训练导出，
   详见 vision/README.md。
2) OpenCV 多尺度模板匹配（默认可用，只要 templates/ 里有英雄头像）：
   把截图统一缩放到 1280 宽，在下半屏做 NCC 模板匹配 + 非极大值抑制。

识别结果一律带置信度，并在 UI 上提示「星级与装备需人工确认」，不假装能读全信息。
"""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np

try:
    import cv2
except Exception:                     # pragma: no cover
    cv2 = None

from .. import db

TEMPLATE_DIR = db.DATA_DIR / "templates"
MODEL_PATH = db.DATA_DIR / "models" / "board_detector.onnx"
LABELS_PATH = db.DATA_DIR / "models" / "labels.json"

NORMALIZED_WIDTH = 1280
SCALES = (40, 46, 52)                 # 棋子头像在 1280 宽画面上的候选尺寸（像素）
MATCH_THRESHOLD = 0.80
MAX_UNITS = 12


def capability() -> dict:
    tpl = _manifest()
    return {
        "engine": "onnx" if MODEL_PATH.exists() else ("template" if tpl else "none"),
        "onnx_ready": MODEL_PATH.exists(),
        "templates": sum(len(v) for v in tpl.values()),
        "cv2": cv2 is not None,
    }


def _manifest() -> dict:
    p = TEMPLATE_DIR / "manifest.json"
    if not p.exists():
        return {}
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        return {}


def _load_templates(season: str) -> dict[str, list[np.ndarray]]:
    manifest = _manifest().get(season, {})
    out: dict[str, list[np.ndarray]] = {}
    for filename, name in manifest.items():
        path = TEMPLATE_DIR / season / filename
        if not path.exists() or cv2 is None:
            continue
        img = cv2.imread(str(path), cv2.IMREAD_GRAYSCALE)
        if img is None:
            continue
        sizes = [cv2.resize(img, (s, s), interpolation=cv2.INTER_AREA) for s in SCALES]
        out.setdefault(name, []).extend(sizes)
    return out


def _nms(cands: list[dict], min_dist: int) -> list[dict]:
    ordered = sorted(cands, key=lambda c: -c["score"])
    keep: list[dict] = []
    for c in ordered:
        if all(abs(c["x"] - k["x"]) > min_dist or abs(c["y"] - k["y"]) > min_dist for k in keep):
            keep.append(c)
    return keep


def _template_recognize(data: bytes, season: str) -> tuple[list[dict], str]:
    if cv2 is None:
        return [], "missing-opencv"
    templates = _load_templates(season)
    if not templates:
        return [], "missing-templates"

    arr = np.frombuffer(data, np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if img is None:
        return [], "bad-image"

    h, w = img.shape[:2]
    scale = NORMALIZED_WIDTH / float(w)
    img = cv2.resize(img, (NORMALIZED_WIDTH, int(h * scale)), interpolation=cv2.INTER_AREA)
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    roi_top = int(gray.shape[0] * 0.28)          # 只在下半屏找棋子
    roi = gray[roi_top:, :]

    cands: list[dict] = []
    for name, tpls in templates.items():
        best_for_unit = 0.0
        best_loc = (0, 0)
        best_size = SCALES[0]
        for tpl, size in zip(tpls, SCALES):
            res = cv2.matchTemplate(roi, tpl, cv2.TM_CCOEFF_NORMED)
            val = float(res.max())
            if val > best_for_unit:
                _, _, _, max_loc = cv2.minMaxLoc(res)
                best_for_unit, best_loc, best_size = val, max_loc, size
        if best_for_unit >= MATCH_THRESHOLD:
            cands.append({
                "name": name, "score": round(best_for_unit, 3),
                # 换算回原图坐标（匹配是在缩放到 1280 宽后的图上做的）
                "x": int((best_loc[0] + best_size / 2) / scale),
                "y": int((best_loc[1] + roi_top + best_size / 2) / scale),
                "size": best_size,
            })

    kept = _nms(cands, min_dist=int(SCALES[1] * 0.7))[:MAX_UNITS]
    return kept, "template"


def _onnx_recognize(data: bytes, season: str) -> tuple[list[dict], str]:
    """ONNX 后端：模型缺失或依赖缺失时返回空并交由调用方降级。"""
    if not MODEL_PATH.exists():
        return [], "missing-model"
    try:
        import onnxruntime as ort
    except Exception:
        return [], "missing-onnxruntime"
    if cv2 is None:
        return [], "missing-opencv"
    labels = json.loads(LABELS_PATH.read_text(encoding="utf-8")) if LABELS_PATH.exists() else []

    img = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
    if img is None:
        return [], "bad-image"
    size = 640
    scale = min(size / img.shape[1], size / img.shape[0])
    resized = cv2.resize(img, (int(img.shape[1] * scale), int(img.shape[0] * scale)))
    canvas = np.full((size, size, 3), 114, np.uint8)
    canvas[:resized.shape[0], :resized.shape[1]] = resized
    inp = canvas.astype(np.float32).transpose(2, 0, 1)[None] / 255.0

    sess = ort.InferenceSession(str(MODEL_PATH), providers=["CPUExecutionProvider"])
    outs = sess.run(None, {sess.get_inputs()[0].name: inp})[0]
    dets = outs[0] if outs.ndim == 3 else outs
    units: list[dict] = []
    for det in dets:
        if len(det) < 6:
            continue
        x1, y1, x2, y2, cls, score = det[:6]
        if score < 0.35:
            continue
        idx = int(cls)
        name = labels[idx] if 0 <= idx < len(labels) else f"class{idx}"
        units.append({
            "name": name, "score": round(float(score), 3),
            "x": int((x1 + x2) / 2 / scale), "y": int((y1 + y2) / 2 / scale),
            "size": int((x2 - x1) / scale),
        })
    return units[:MAX_UNITS], "onnx"


GUIDANCE = [
    "推荐上传 1920×1080 的对局截图，包含完整棋盘与装备栏",
    "识别结果为候选，请在左侧面板核对弈子名称与星级（星级需手动确认）",
    "装备栏散件/海克斯暂不自动识别，可行手动补充",
]


def recognize_bytes(data: bytes, season: str, ctx: dict) -> dict:
    cap = capability()
    units, engine = _onnx_recognize(data, season)
    if not units:
        units, engine = _template_recognize(data, season)

    if not units:
        return {
            "state": "unavailable", "engine": engine,
            "board": {"season": season, "mode": "classic", "units": [], "bench": [],
                      "augments": [], "level": 7, "gold": 0, "stage": "3-2", "hp": 50},
            "confidence": 0.0, "details": [],
            "guidance": GUIDANCE + [
                f"当前视觉后端不可用（{engine}）：运行 py -3 scripts/fetch_templates.py 生成模板库后可离线识别"
            ],
        }

    valid = [u for u in units if u["name"] in ctx["units"]]
    conf = round(sum(u["score"] for u in valid) / len(valid), 3) if valid else 0.0
    state = "ok" if len(valid) >= 4 and conf >= 0.85 else "partial"

    board_units = [{
        "name": u["name"], "star": 1, "items": [],
        "position": [u["x"], u["y"]], "confidence": u["score"],
    } for u in valid]

    return {
        "state": state, "engine": engine,
        "board": {"season": season, "mode": "classic", "units": board_units, "bench": [],
                  "augments": [], "level": 7, "gold": 0, "stage": "3-2", "hp": 50},
        "confidence": conf,
        "details": valid,
        "guidance": GUIDANCE,
    }
