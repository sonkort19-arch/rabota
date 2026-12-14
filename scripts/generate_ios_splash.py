#!/usr/bin/env python3
"""Build the solid iPhone launch backgrounds. Only the app draws the logo.
Run from the repository root with Pillow installed: python scripts/generate_ios_splash.py
"""
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "icons" / "startup"
BG = (251, 252, 255)
# (iPhone CSS width, CSS height, device pixel ratio)
DEVICES = ((390, 844, 3), (393, 852, 3), (402, 874, 3), (430, 932, 3))


def generate(css_width, css_height, dpr):
    w, h = css_width * dpr, css_height * dpr
    target = OUT / f"startup-{w}x{h}.png"
    Image.new("RGB", (w, h), BG).save(target, format="PNG", optimize=True)
    with Image.open(target) as check:
        assert check.size == (w, h), target
        assert check.format == "PNG", target
        assert check.getcolors(1) == [(w * h, BG)], target
    print(f"{target.relative_to(ROOT)} — {target.stat().st_size} bytes")


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    for device in DEVICES:
        generate(*device)
