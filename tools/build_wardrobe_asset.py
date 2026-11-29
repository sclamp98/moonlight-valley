#!/usr/bin/env python3
"""A small hand-drawn pixel-art wardrobe for the Main Hall (hall.js), sized to match the existing
bookshelf footprint (37x62) so it drops into the room's furniture list with the same scale/shadow
conventions as everything else there. Double doors (a believable "two outfits inside" wardrobe,
distinct from the bookshelf's open shelves) with a centre seam and two brass handles.

usage: build_wardrobe_asset.py <game dir>
"""
import sys
import numpy as np
from PIL import Image

G = sys.argv[1] if len(sys.argv) > 1 else "."
OUT = f"{G}/assets/hall"
W, H = 37, 62

BODY = (92, 58, 38)       # warm walnut
BODY_HI = (118, 78, 54)   # lit edge
BODY_LO = (68, 42, 26)    # shaded edge
TRIM = (150, 110, 70)     # top cornice / base trim
PANEL = (76, 48, 30)      # recessed door-panel
HANDLE = (214, 178, 96)   # brass
OUTLINE = (30, 18, 12)

a = np.zeros((H, W, 4), np.uint8)

def rect(x0, y0, x1, y1, c):
    a[y0:y1 + 1, x0:x1 + 1] = (*c, 255)

# outer cabinet body, with a top cornice and a base trim
rect(1, 2, W - 2, H - 2, BODY)
rect(0, 0, W - 1, 3, TRIM)       # cornice
rect(0, H - 4, W - 1, H - 1, TRIM)  # base trim
# left door gets the highlight edge, right door the shadow edge (gives it a little shape)
rect(1, 4, 3, H - 5, BODY_HI)
rect(W - 4, 4, W - 2, H - 5, BODY_LO)
# two recessed door panels
mid = W // 2
rect(5, 8, mid - 2, 26, PANEL)
rect(mid + 1, 8, W - 6, 26, PANEL)
rect(5, 32, mid - 2, H - 10, PANEL)
rect(mid + 1, 32, W - 6, H - 10, PANEL)
# centre seam between the two doors
rect(mid - 1, 4, mid, H - 5, OUTLINE)
# two brass handles, one per door, at the seam
a[30:33, mid - 3] = (*HANDLE, 255)
a[30:33, mid + 2] = (*HANDLE, 255)

im = Image.fromarray(a, "RGBA")
# 1px outline around the whole silhouette (matches the rest of the hall furniture's cut-out look)
arr = np.array(im)
opaque = arr[..., 3] > 0
pad = np.pad(opaque, 1)
edge = (~opaque) & (pad[:-2, 1:-1] | pad[2:, 1:-1] | pad[1:-1, :-2] | pad[1:-1, 2:])
arr[edge] = (*OUTLINE, 255)
Image.fromarray(arr, "RGBA").save(f"{OUT}/wardrobe.png")
print(f"ok: {OUT}/wardrobe.png ({W}x{H})")
