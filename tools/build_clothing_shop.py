#!/usr/bin/env python3
"""Clothing Shop building art: a recolour of the General Store (same technique the Armory
building uses in build_weapon_assets.py) — roof tinted toward a warm rose/plum instead of the
Armory's red, awning tinted toward a soft lavender, and the sign's coin icon repainted into a
small folded-shirt icon instead of crossed swords.

usage: build_clothing_shop.py <game dir>
"""
import sys
import numpy as np
from PIL import Image

G = sys.argv[1] if len(sys.argv) > 1 else "."
OUT = f"{G}/assets/fp"

C = dict(k=(38, 28, 44), s=(236, 224, 232), S=(205, 150, 180))  # outline, shirt-light, shirt-mid

for sfx in ("warm", "snow"):
    im = Image.open(f"{OUT}/bld_shop_{sfx}.png").convert("RGBA")
    a = np.array(im)
    r, g, b = [a[..., k].astype(int) for k in range(3)]
    roof = (b > r + 40) & (b > g) & (a[..., 3] > 0)
    awn = (r > g + 70) & (r > b + 70) & (a[..., 3] > 0)
    # roof: blue -> rose/plum (boost red+blue, trim green)
    a[roof, 0] = np.clip(a[roof, 2].astype(int) + 40, 0, 255)
    a[roof, 1] = np.clip(a[roof, 1].astype(int) - 10, 0, 255)
    a[roof, 2] = np.clip(a[roof, 2].astype(int) + 10, 0, 255)
    # awning: red/white stripe -> lavender/white stripe
    a[awn, 0] = np.clip(a[awn, 0].astype(int) - 90, 0, 255)
    a[awn, 1] = np.clip(a[awn, 1].astype(int) - 20, 0, 255)
    a[awn, 2] = np.clip(a[awn, 2].astype(int) + 90, 0, 255)
    yellow = (r > 200) & (g > 150) & (b < 150) & (a[..., 3] > 0)
    ys, xs = np.where(yellow)
    sel = (ys < 30) & (xs > 25) & (xs < 55)
    for y, x in zip(ys[sel], xs[sel]):
        a[y, x] = (176, 108, 150, 255)  # paint the coin out (sign base colour)
    im = Image.fromarray(a.astype(np.uint8)).copy()
    cx, cy = 38, 16  # little folded-shirt icon on the sign, where the coin/swords used to be
    px = im.load()

    def put(x, y, c):
        px[x, y] = (*C[c], 255)

    # collar + shoulders + body, a tiny symmetric t-shirt silhouette
    body = [(-3, -1), (-2, -1), (-1, -1), (0, -1), (1, -1), (2, -1), (3, -1),
            (-3, 0), (-2, 0), (-1, 0), (0, 0), (1, 0), (2, 0), (3, 0),
            (-2, 1), (-1, 1), (0, 1), (1, 1), (2, 1),
            (-2, 2), (-1, 2), (0, 2), (1, 2), (2, 2),
            (-4, -2), (4, -2), (-5, -3), (5, -3)]
    for dx, dy in body:
        put(cx + dx, cy + dy, "S")
    for dx, dy in [(-1, -2), (0, -2), (1, -2), (-5, -2), (5, -2), (-4, -3), (4, -3)]:
        put(cx + dx, cy + dy, "s")
    im.save(f"{OUT}/bld_clothing_{sfx}.png")

print("ok: bld_clothing_warm.png, bld_clothing_snow.png written to assets/fp/")
