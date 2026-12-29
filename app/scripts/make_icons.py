"""生成价格跟踪 App 图标（运行：python app/scripts/make_icons.py）

产物（app/assets/）：
  icon.png          1024x1024  应用图标（深蓝底 + 金色价格标签 + 上升价格曲线）
  adaptive-icon.png 1024x1024  Android 自适应图标前景（透明底，主体位于安全区）
  splash-icon.png   512x512    启动页图标（透明底，深蓝圆角徽标）
  favicon.png       64x64      Web 预览页图标
"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

S = 4  # 超采样倍数，保证边缘锐利
NAVY_TOP = (22, 34, 63)
NAVY_BOTTOM = (35, 56, 99)
GOLD_LIGHT = (245, 208, 120)
GOLD = (216, 166, 60)
GOLD_DARK = (176, 125, 34)
LINE = (24, 38, 70)


def lerp(a, b, t):
    return tuple(int(round(a[i] + (b[i] - a[i]) * t)) for i in range(3))


def vertical_gradient(w, h, top, bottom):
    img = Image.new("RGB", (w, h))
    px = img.load()
    for y in range(h):
        c = lerp(top, bottom, y / max(1, h - 1))
        for x in range(w):
            px[x, y] = c
    return img


def draw_tag_emblem(size, bg_hole=None):
    """在透明画布上绘制金色价格标签 + 上升曲线（未旋转），size 为标签宽度像素。"""
    w = size
    h = int(size * 0.66)
    pad = int(w * 0.32)
    layer = Image.new("RGBA", (w + pad * 2, h + pad * 2), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)

    x0, y0 = pad, pad
    x1, y1 = pad + w, pad + h
    r = int(h * 0.22)
    # 标签主体（金色渐变）
    tag = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    td = ImageDraw.Draw(tag)
    td.rounded_rectangle([0, 0, w - 1, h - 1], radius=r, fill=GOLD + (255,))
    # 顶部柔和高光
    hi = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    hd = ImageDraw.Draw(hi)
    hd.rounded_rectangle([int(w * 0.03), int(h * 0.05), w - int(w * 0.03), int(h * 0.48)], radius=int(r * 0.8), fill=(255, 236, 180, 70))
    hi = hi.filter(ImageFilter.GaussianBlur(int(w * 0.03)))
    tag = Image.alpha_composite(tag, hi)
    layer.alpha_composite(tag, (x0, y0))

    # 标签孔
    hole_r = int(h * 0.105)
    hx, hy = x0 + int(w * 0.16), y0 + h // 2
    ring_r = hole_r + int(h * 0.045)
    d.ellipse([hx - ring_r, hy - ring_r, hx + ring_r, hy + ring_r], fill=GOLD_DARK + (150,))
    if bg_hole is None:
        d.ellipse([hx - hole_r, hy - hole_r, hx + hole_r, hy + hole_r], fill=(0, 0, 0, 0))
    else:
        d.ellipse([hx - hole_r, hy - hole_r, hx + hole_r, hy + hole_r], fill=bg_hole + (255,))

    # 上升价格曲线（深蓝折线 + 节点 + 箭头）
    lw = max(4, int(h * 0.085))
    pts_rel = [(0.34, 0.68), (0.50, 0.50), (0.63, 0.60), (0.86, 0.28)]
    pts = [(x0 + int(w * px), y0 + int(h * py)) for px, py in pts_rel]
    d.line(pts, fill=LINE + (255,), width=lw, joint="curve")
    for i, (px, py) in enumerate(pts):
        rr = int(lw * (0.72 if i < len(pts) - 1 else 0.0))
        if rr > 0:
            d.ellipse([px - rr, py - rr, px + rr, py + rr], fill=LINE + (255,))
    # 箭头
    ax, ay = pts[-1]
    ah = int(h * 0.13)
    d.polygon(
        [(ax + int(ah * 0.75), ay - int(ah * 0.72)), (ax - int(ah * 0.55), ay - int(ah * 0.42)), (ax + int(ah * 0.12), ay + int(ah * 0.52))],
        fill=LINE + (255,),
    )
    return layer


def rotate_center(layer, angle):
    return layer.rotate(angle, resample=Image.BICUBIC, expand=True)


def make_icon(size=1024):
    W = size * S
    bg = vertical_gradient(W, W, NAVY_TOP, NAVY_BOTTOM).convert("RGBA")

    # 柔和金色光晕
    glow = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse([int(W * 0.12), int(W * 0.10), int(W * 0.88), int(W * 0.90)], fill=(216, 166, 60, 46))
    glow = glow.filter(ImageFilter.GaussianBlur(int(W * 0.11)))
    bg = Image.alpha_composite(bg, glow)

    emblem = rotate_center(draw_tag_emblem(int(W * 0.62)), 14)
    # 阴影
    shadow = Image.new("RGBA", emblem.size, (0, 0, 0, 0))
    shadow.paste((0, 0, 0, 120), (0, 0), emblem.split()[3])
    shadow = shadow.filter(ImageFilter.GaussianBlur(int(W * 0.025)))
    ex = (W - emblem.width) // 2
    ey = (W - emblem.height) // 2
    bg.alpha_composite(shadow, (ex + int(W * 0.012), ey + int(W * 0.028)))
    bg.alpha_composite(emblem, (ex, ey))
    return bg.resize((size, size), Image.LANCZOS).convert("RGB")


def make_adaptive_foreground(size=1024):
    W = size * S
    canvas = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    # 自适应图标安全区为中间 66%，标签宽度取 52% 并留出旋转余量
    emblem = rotate_center(draw_tag_emblem(int(W * 0.50)), 14)
    ex = (W - emblem.width) // 2
    ey = (W - emblem.height) // 2
    canvas.alpha_composite(emblem, (ex, ey))
    return canvas.resize((size, size), Image.LANCZOS)


def make_splash(size=512):
    W = size * S
    canvas = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    d = ImageDraw.Draw(canvas)
    m = int(W * 0.04)
    r = int(W * 0.22)
    # 圆角深蓝徽标底
    badge = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    bd = ImageDraw.Draw(badge)
    bd.rounded_rectangle([m, m, W - m, W - m], radius=r, fill=NAVY_TOP + (255,))
    glow = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse([int(W * 0.18), int(W * 0.16), int(W * 0.82), int(W * 0.84)], fill=(216, 166, 60, 50))
    glow = glow.filter(ImageFilter.GaussianBlur(int(W * 0.08)))
    badge = Image.alpha_composite(badge, glow)
    canvas.alpha_composite(badge)
    emblem = rotate_center(draw_tag_emblem(int(W * 0.50), bg_hole=NAVY_TOP), 14)
    ex = (W - emblem.width) // 2
    ey = (W - emblem.height) // 2
    canvas.alpha_composite(emblem, (ex, ey))
    return canvas.resize((size, size), Image.LANCZOS)


def main():
    out = Path(__file__).resolve().parent.parent / "assets"
    out.mkdir(parents=True, exist_ok=True)
    icon = make_icon(1024)
    icon.save(out / "icon.png")
    icon.resize((64, 64), Image.LANCZOS).save(out / "favicon.png")
    make_adaptive_foreground(1024).save(out / "adaptive-icon.png")
    make_splash(512).save(out / "splash-icon.png")
    print("icons written to", out)


if __name__ == "__main__":
    main()