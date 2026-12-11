# 视觉识别模块说明

识别目标：把一张对局截图转成 `BoardState`（场上弈子名 + 星级 + 坐标），结果回填到手动录入面板供人工修正。

## 后端选择

启动时按可用性自动选择，`GET /api/health` 的 `vision` 字段会告诉你当前用的是哪个：

1. `onnx` — `data/models/board_detector.onnx` 存在且装了 `onnxruntime`
2. `template` — `data/templates/manifest.json` 有头像模板（默认可用）
3. `none` — 两者都没有，接口返回 `state: "unavailable"` 并给操作指引

## 模板匹配（默认，完全离线）

```bash
python3 scripts/fetch_templates.py          # S17 + S18
python3 scripts/fetch_templates.py S18      # 单个赛季
```

- 头像来源：CommunityDragon 中每个弈子的 `tileIcon` 对应 png；
- 产物：`data/templates/<season>/<apiName>.png` + `manifest.json`（文件名 → 中文名）；
- 算法：截图缩放到 1280 宽 → 取下半屏 ROI → 对每个模板在 `SCALES = (40, 46, 52)` 三个尺寸做 `TM_CCOEFF_NORMED` → 取峰值 → 阈值 0.80 → 按分数做 NMS（同一位置只保留最高分）。

校准建议：

- 换分辨率/UI 皮肤后命中率下降时，先调 `SCALES`（棋子头像在 1280 宽画面上的边长，一般是 40–56）；
- 误检多就把 `MATCH_THRESHOLD` 提到 0.84–0.88，漏检多就降到 0.74；
- 只在下半屏找，避免把顶部血条、装备栏图标误判为弈子（棋盘区在 `ROI_TOP=0.28` 以下）。

局限：星级、装备栏、海克斯选择界面不解析；同名不同形态的弈子会互相干扰；截图缩放/裁切会显著影响效果。

## ONNX 契约（可选）

放置 `data/models/board_detector.onnx` + `data/models/labels.json`（数组，索引即类别id，值用中文弈子名，需与静态数据的名字一致）。

- 输入：`1×3×640×640`，RGB 归一化 0–1，letterbox 填充 114；
- 输出：`N×6` 的 `[x1, y1, x2, y2, class_id, score]`；
- 后处理：`score < 0.35` 丢弃，坐标还原到原图。

这不是官方模型，需要自己训一个（例如用真实截图标注棋子框 + 类别，导出 YOLO 风格 ONNX 即可对接）。没有模型时不会报错，自动回落到模板匹配。
