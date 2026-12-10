"""生成扩展图标：深色书页 + 左侧译文轨道 + 两条文本行。
在 512px 下绘制后逐级下采样，保证 16px 也清晰。
"""
from PIL import Image, ImageDraw
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "icons")
os.makedirs(OUT, exist_ok=True)

S = 512
INK = (16, 22, 25, 255)
PAPER = (247, 248, 245, 255)
ACCENT = (79, 179, 164, 255)
MUTED = (154, 167, 172, 255)


def rounded(draw, box, r, fill):
    draw.rounded_rectangle(box, radius=r, fill=fill)


def render():
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    pad = int(S * 0.055)
    rounded(d, (pad, pad, S - pad, S - pad), int(S * 0.22), INK)

    # 左侧轨道（译文标记）
    rail_x = int(S * 0.275)
    d.rounded_rectangle(
        (rail_x - int(S * 0.016), int(S * 0.26), rail_x + int(S * 0.016), int(S * 0.74)),
        radius=int(S * 0.016),
        fill=ACCENT,
    )

    # 原文行（长、浅）
    lx = int(S * 0.375)
    rx = int(S * 0.78)
    d.rounded_rectangle(
        (lx, int(S * 0.335), rx, int(S * 0.335) + int(S * 0.052)),
        radius=int(S * 0.026),
        fill=PAPER,
    )
    d.rounded_rectangle(
        (lx, int(S * 0.435), int(S * 0.70), int(S * 0.435) + int(S * 0.052)),
        radius=int(S * 0.026),
        fill=MUTED,
    )
    # 译文行（短、亮）
    d.rounded_rectangle(
        (lx, int(S * 0.565), int(S * 0.745), int(S * 0.565) + int(S * 0.052)),
        radius=int(S * 0.026),
        fill=ACCENT,
    )
    d.rounded_rectangle(
        (lx, int(S * 0.665), int(S * 0.63), int(S * 0.665) + int(S * 0.052)),
        radius=int(S * 0.026),
        fill=ACCENT,
    )
    return img


base = render()
for size in (16, 32, 48, 128):
    base.resize((size, size), Image.LANCZOS).save(os.path.join(OUT, f"icon{size}.png"))
    print("wrote", f"icon{size}.png")
base.resize((256, 256), Image.LANCZOS).save(os.path.join(OUT, "icon256.png"))
