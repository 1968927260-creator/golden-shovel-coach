#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成小工具上传用的 3:4 封面图（1200×1600）。

素材：minitool-xhs/.cache-icons 里的原始弈子头像（128px PNG，由构建脚本缓存）。
"""
import json
import math
import os
import glob
import sys

from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = os.path.join(ROOT, "minitool-xhs", ".cache-icons")
OUT = os.path.join(ROOT, "minitool-xhs", "cover-3x4.png")

W, H = 1200, 1600
GOLD = (240, 192, 90, 255)
GOLD_SOFT = (228, 196, 140, 255)
MUTED = (154, 167, 189, 255)
TEXT = (238, 236, 230, 255)

FONT_BOLD = "/System/Library/Fonts/PingFang.ttc"
FONT_FALLBACK = "/System/Library/Fonts/Hiragino Sans GB.ttc"


def font(size, bold=True):
    for path in (FONT_BOLD, FONT_FALLBACK):
        if os.path.exists(path):
            try:
                return ImageFont.truetype(path, size, index=1 if bold else 0)
            except Exception:  # noqa: BLE001
                try:
                    return ImageFont.truetype(path, size)
                except Exception:  # noqa: BLE001
                    continue
    return ImageFont.load_default()


def bg():
    img = Image.new("RGB", (W, H), (10, 13, 19))
    d = ImageDraw.Draw(img)
    for y in range(H):
        t = y / H
        r = int(27 - 17 * t)
        g = int(20 - 13 * t)
        b = int(48 - 34 * t)
        d.line([(0, y), (W, y)], fill=(r, g, b))
    glow = Image.new("RGB", (W, H), (0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse([120, 240, 1080, 1200], fill=(46, 32, 74))
    glow = glow.filter(ImageFilter.GaussianBlur(120))
    img = Image.blend(img, Image.new("RGB", (W, H), (0, 0, 0)), 0)
    img = Image.composite(glow, img, Image.new("L", (W, H), 130))
    return img


def hex_points(cx, cy, w, h):
    return [
        (cx, cy - h / 2), (cx + w / 2, cy - h / 4), (cx + w / 2, cy + h / 4),
        (cx, cy + h / 2), (cx - w / 2, cy + h / 4), (cx - w / 2, cy - h / 4),
    ]


def hex_mask(w, h, inset=0):
    m = Image.new("L", (int(w), int(h)), 0)
    ImageDraw.Draw(m).polygon(hex_points(w / 2, h / 2, w - 2 * inset, h - 2 * inset), fill=255)
    return m


def find_icon(index):
    hits = sorted(glob.glob(os.path.join(CACHE, "u%d_*" % index)))
    return hits[0] if hits else None


def main():
    season = json.loads(open(os.path.join(ROOT, "miniprogram", "data", "season.js"), encoding="utf-8").read().split("module.exports = ", 1)[1].rstrip().rstrip(";"))
    units = season["units"]
    by_name = {u["name"]: i for i, u in enumerate(units)}

    img = bg()
    d = ImageDraw.Draw(img)

    # 标题
    d.text((88, 118), "金铲铲阵容教练", font=font(96), fill=TEXT)
    d.text((92, 248), "拖棋子摆阵容 · 一键看差哪张卡", font=font(44, False), fill=GOLD_SOFT)

    # 棋盘：4 行 5 列，中间放几个真实头像
    hw, hh = 186, 206
    gap = 12
    ox, oy = (W - (5 * hw + 4 * gap)) / 2 + hw / 2 + 10, 470
    row_gap = hh * 0.76
    layout = {
        (0, 1): "金克丝", (0, 2): "希瓦娜", (0, 3): "安妮",
        (1, 2): "伊莉丝", (1, 3): "悠米",
        (2, 1): "布隆", (2, 2): "佐伊", (2, 3): "泽丽",
        (3, 2): "梅尔",
    }
    mask = hex_mask(hw, hh)
    for r in range(4):
        for c in range(5):
            cx = ox + c * (hw + gap) + (hw + gap) / 2 * (r % 2)
            cy = oy + r * row_gap + hh / 2
            pts = hex_points(cx, cy, hw, hh)
            name = layout.get((r, c))
            if name and name in by_name:
                icon_path = find_icon(by_name[name])
                if icon_path:
                    icon = Image.open(icon_path).convert("RGBA").resize((int(hw), int(hh)))
                    canvas = Image.new("RGBA", (int(hw), int(hh)), (28, 36, 51, 255))
                    canvas.paste(icon, (0, 0), icon)
                    layer = Image.new("RGBA", (int(hw), int(hh)), (0, 0, 0, 0))
                    layer.paste(canvas, (0, 0))
                    img.paste(layer, (int(cx - hw / 2), int(cy - hh / 2)), mask)
                    d = ImageDraw.Draw(img)
                    d.polygon(pts, outline=GOLD, width=4)
                    # 两星
                    d.text((cx - 18, cy + hh / 2 - 34), "★★", font=font(22), fill=GOLD)
                    continue
            d.polygon(pts, fill=(24, 32, 45), outline=(58, 69, 87), width=2)

    # 底部信息条
    chips = ["S19 棱彩音乐盛典", "94 弈子 · 49 羁绊", "17 套测评榜单", "本地离线"]
    cgap = 14
    fsize, pad, ch = 28, 44, 68
    widths = [d.textlength(c, font=font(fsize, False)) + pad for c in chips]
    total = sum(widths) + cgap * (len(chips) - 1)
    maxw = W - 160
    while total > maxw and fsize > 20:
        fsize -= 2
        widths = [d.textlength(c, font=font(fsize, False)) + pad for c in chips]
        total = sum(widths) + cgap * (len(chips) - 1)
    x = (W - total) / 2
    y = 1240
    for c, w in zip(chips, widths):
        d.rounded_rectangle([x, y, x + w, y + ch], radius=ch / 2, fill=(26, 22, 40), outline=(74, 58, 34), width=2)
        d.text((x + pad / 2, y + (ch - fsize) / 2 - 4), c, font=font(fsize, False), fill=(214, 200, 176))
        x += w + cgap

    d.text((88, 1372), "规则全部确定性计算，不靠模型猜", font=font(38, False), fill=MUTED)
    d.text((88, 1440), "选 5 个弈子 → 告诉你最像哪套阵容、还缺哪张卡", font=font(38, False), fill=MUTED)

    img.convert("RGB").save(OUT, "PNG", optimize=True)
    print("✓ 封面：%s（%.2fMB）" % (OUT, os.path.getsize(OUT) / 1024 / 1024))


if __name__ == "__main__":
    main()
