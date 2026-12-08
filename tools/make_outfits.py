#!/usr/bin/env python3
"""Draws the two clothing overlays the game already has slots for (OUTFITS in game.js):

    sundress_f  "Meadow Sundress"     female   -> assets/clothing/sundress_f/<every female_*.png>
    overalls_m  "Farmhand Overalls"   male     -> assets/clothing/overalls_m/<every male_*.png>

Usage (project root; needs numpy, scipy, pillow):   python tools/make_outfits.py

How it fits every frame (walk, attack, eat, bow, sword ...) without hand-drawing 150 images:
each overlay is computed from the body frame itself, so it has the same size, position and mirror, and keeps the body art's own shading.
  female: her grey top + shorts are found and recoloured into a sage-green dress; the midriff between them is filled in and a flared
          skirt is added down to above the knee; cream polka dots + hem trim.
  male:   his dark trunks are found and become denim; the legs below them become full-length denim with rolled cuffs; a bib, two
          shoulder straps and brass buttons are added on the chest (back view: straps only). The muscle shading shows through the cloth.
Overlay PNGs contain ONLY the clothing pixels (transparent elsewhere), exactly what game.js expects (clothingOverlayFor).
"""
import os, glob, sys, re
import numpy as np
from PIL import Image
from scipy import ndimage as ndi

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ASSETS = os.path.join(ROOT, 'assets')
OUTLINE = np.array([58, 44, 36])

def prep(path):
    a = np.array(Image.open(path).convert('RGBA')).astype(np.float32)
    rgb, al = a[..., :3], a[..., 3]
    mx, mn = rgb.max(2), rgb.min(2)
    sat = np.where(mx > 0, (mx - mn) / np.maximum(mx, 1), 0)
    lum = rgb @ np.array([0.299, 0.587, 0.114])
    body = al > 200
    ys = np.where(body.any(1))[0]
    return rgb, al, sat, lum, body, ys.min(), ys.max()

def garment(mask, body, y0, H, lo, hi, minfrac=0.004, open_it=2):
    """connected pieces of `mask` whose centre sits between lo..hi of the body height, outlines/specks removed"""
    m = ndi.binary_opening(mask, iterations=open_it)
    m = ndi.binary_dilation(m, iterations=open_it + 1) & mask
    lab, n = ndi.label(m); out = np.zeros_like(m)
    for i in range(1, n + 1):
        ys, xs = np.where(lab == i)
        if len(ys) < minfrac * body.sum(): continue
        cy = (ys.mean() - y0) / H
        if lo <= cy <= hi: out |= (lab == i)
    return out

def shade(base, lum, ref, gain=0.55, lo=0.7, hi=1.3):
    r = np.clip(lum / max(ref, 1), lo, hi)
    k = (1 + gain * (r - 1))[..., None]
    return np.clip(np.array(base, np.float32) * k, 0, 255)

def put(out, mask, rgb):
    out[mask, :3] = rgb[mask] if rgb.ndim == 3 else rgb
    out[mask, 3] = 255

def outline_around(out, region, body):
    ring = ndi.binary_dilation(region, iterations=2) & ~region & ~(out[..., 3] > 0)
    ring &= ~body                                   # only outside the body; the body art already has its own outline
    out[ring, :3] = OUTLINE; out[ring, 3] = 255

# --------------------------------------------------------------------------- female
SAGE, SAGE_D, CREAM = (128, 170, 110), (88, 128, 78), (246, 238, 206)
def sundress(path):
    rgb, al, sat, lum, body, y0, y1 = prep(path); H = y1 - y0 + 1; h, w = body.shape
    out = np.zeros((h, w, 4), np.float32); yy, xx = np.mgrid[0:h, 0:w]
    gray = body & (sat < 0.12) & (lum > 85) & (lum < 200)
    bra = garment(gray, body, y0, H, 0.22, 0.46); shorts = garment(gray, body, y0, H, 0.46, 0.68)
    if not bra.any() or not shorts.any(): return None
    ref_b, ref_s = lum[bra].mean(), lum[shorts].mean()
    by = np.where(bra.any(1))[0]; sy = np.where(shorts.any(1))[0]; bx = np.where(bra.any(0))[0]; sx = np.where(shorts.any(0))[0]
    put(out, bra, shade(SAGE, lum, ref_b))                                           # bodice: her top, recoloured (keeps its folds)
    # midriff: the body between top and waist becomes bodice too, shaded by her own skin so the waist curve still shows
    r0, r1 = by.max() + 1, sy.min() + 3
    side = (bx.max() - bx.min()) < 0.22 * H                                           # narrow torso = side view
    xa, xb = max(bx.min(), sx.min()), min(bx.max(), sx.max())
    band = np.zeros_like(body); band[r0:r1 + 1, xa:xb + 1] = True
    skin = body & ~bra
    mid = band & skin
    if side:                                                                          # side view: fill only the torso, not the arm hanging in front of it
        wide = np.zeros_like(body); wide[r0:r1 + 1, min(bx.min(), sx.min()):max(bx.max(), sx.max()) + 1] = True
        sk_l = np.median(lum[wide & body & ~bra & ~shorts]) if (wide & body & ~bra & ~shorts).any() else 150
        cand = wide & body & ~bra & ~shorts & (lum > 0.72 * sk_l)                      # the dark limb outlines are the walls between torso and arm
        lab, n = ndi.label(cand)
        if n:
            ys, xs = np.where(cand); seed = np.argmin((ys - (r0 + r1) / 2) ** 2 + (xs - (sx.min() + sx.max()) / 2) ** 2)
            torso = lab == lab[ys[seed], xs[seed]]
            if torso.sum() > 150: mid = ndi.binary_dilation(torso, iterations=2) & wide & body & ~bra & ~shorts
    put(out, mid, shade(SAGE, lum, lum[mid].mean() if mid.any() else 150, gain=0.7))
    # A-line skirt: waist -> above the knee, covering the shorts completely, flared, with a darker waistband and hem trim
    wt, hem = sy.min(), sy.max() + int(0.10 * H)
    top_rows = shorts[wt:wt + 8]; xt = np.where(top_rows.any(0))[0]; xl_t, xr_t = xt.min(), xt.max()
    flare = max(0.14 * (sx.max() - sx.min()), 0.035 * H)
    skirt = np.zeros_like(body)
    for y in range(wt, min(h, hem + 1)):
        t = (y - wt) / max(1, hem - wt)
        l = xl_t * (1 - t) + (sx.min() - flare) * t; r = xr_t * (1 - t) + (sx.max() + flare) * t
        row = np.where(shorts[y])[0] if y < h else []
        if len(row): l, r = min(l, row.min()), max(r, row.max())
        skirt[y, max(0, int(l)):min(w, int(r) + 1)] = True
    cx = (xl_t + xr_t) / 2; width = max(1, sx.max() - sx.min())
    fold = 1 + 0.09 * np.sin((xx - cx) / width * 20)
    sk = np.array(SAGE, np.float32) * fold[..., None] * (1 - 0.10 * np.clip((yy - wt) / max(hem - wt, 1), 0, 1))[..., None]
    sk = np.where(skirt[..., None], sk, 0)
    sk = np.where((skirt & body & (yy < sy.max()))[..., None], shade(SAGE, lum, ref_s, gain=0.5) * (fold[..., None]), sk)   # over the old shorts keep their own shading
    band_w = skirt & (yy < wt + 5); sk[band_w] = SAGE_D                                # waistband
    trim = skirt & (yy > hem - 6); sk[trim] = SAGE_D                                   # hem trim
    put(out, skirt, np.clip(sk, 0, 255)); outline_around(out, skirt, body)
    ring = skirt & ~ndi.binary_erosion(skirt, iterations=2) & (yy > wt + 8)             # a soft dark edge so the skirt reads against the legs
    out[ring & ~trim, :3] = out[ring & ~trim, :3] * 0.72
    # polka dots
    gx, gy = ((xx + 11 * ((yy // 22) % 2)) % 22), (yy % 22)
    dots = ((gx - 11) ** 2 + (gy - 11) ** 2 < 9) & (out[..., 3] > 0) & ~trim & ~band_w
    dots &= ndi.binary_erosion(out[..., 3] > 0, iterations=3)
    out[dots, :3] = CREAM
    return out.astype(np.uint8)

# --------------------------------------------------------------------------- male
DENIM, DENIM_D, CUFF, BRASS = (64, 102, 158), (44, 74, 122), (104, 142, 190), (222, 176, 66)
def overalls(path, name):
    rgb, al, sat, lum, body, y0, y1 = prep(path); H = y1 - y0 + 1; h, w = body.shape
    out = np.zeros((h, w, 4), np.float32); yy, xx = np.mgrid[0:h, 0:w]
    dark = body & (sat < 0.22) & (lum < 110)
    trunks = garment(dark, body, y0, H, 0.36, 0.70, minfrac=0.01, open_it=3)
    if not trunks.any(): return None
    cnt = trunks.sum(1); rows = np.where(cnt >= 0.30 * cnt.max())[0]            # the waist..hem rows are the ones that are really wide
    trunks[:rows.min()] = False; trunks[rows.max() + 1:] = False
    ty = np.where(trunks.any(1))[0]; tx = np.where(trunks.any(0))[0]
    top, bot, xl, xr = ty.min(), ty.max(), tx.min(), tx.max(); W = xr - xl + 1
    back = '_up' in name or 'stand_up' in name
    skin = body & ~trunks & (rgb[..., 0] > rgb[..., 1]) & (rgb[..., 1] > rgb[..., 2]) & (rgb[..., 0] - rgb[..., 2] > 30)
    skin_ref = lum[skin].mean() if skin.any() else 140
    side = ((W / H) < 0.16 or '_left' in name or '_right' in name or re.search(r'male_walk_\d', name) is not None) and not back
    action = any(k in name for k in ('attack', 'sword', 'bow_'))          # raised arms / bent torso: arms and face overlap the chest
    hanging = any(k in name for k in ('stand', 'walk', 'eat', '_down', '_up', '_left', '_right')) and not action   # arms hang at his sides
    upper = not action and not side                                       # bib + straps only where the chest is open and upright
    put(out, trunks, shade(DENIM, lum, lum[trunks].mean(), gain=0.5))                  # same cloth as the legs: one pair of overalls
    # legs: denim to the ankles. Near hip height only the legs' own width (so the hands hanging at his sides stay bare)
    ankle = y1 - int(0.085 * H); near = bot + int(0.10 * H)
    legs = skin & (yy > top + 0.6 * (bot - top)) & (yy <= ankle)
    if hanging: legs &= ((yy > near) | ((xx >= xl - 0.04 * W) & (xx <= xr + 0.04 * W)))   # keep the hanging hands bare
    put(out, legs, shade(DENIM, lum, skin_ref, gain=0.45))
    cuff = legs & (yy >= ankle - 7); put(out, cuff, shade(CUFF, lum, skin_ref, gain=0.35))
    out[legs & (yy == ankle - 8), :3] = DENIM_D                                          # cuff seam
    cx = (xl + xr) / 2; shoulder = y0 + int(0.225 * H)                                   # never paint above the shoulders (chin / face)
    bib_h = int(0.14 * H)
    if back and upper:
        panel = skin & (yy >= top - int(0.05 * H)) & (yy < top) & (xx >= xl) & (xx <= xr)
        put(out, panel, shade(DENIM, lum, skin_ref, gain=0.45))
    elif upper and not back:
        bib = skin & (yy >= top - bib_h) & (yy < top + int(0.04 * H)) & (xx >= xl + 0.10 * W) & (xx <= xr - 0.10 * W)
        put(out, bib, shade(DENIM, lum, skin_ref, gain=0.45))
        pk = bib & (yy > top - 0.085 * H) & (yy < top - 0.03 * H) & (abs(xx - cx) < 0.17 * W)       # chest pocket
        edge = pk & ~ndi.binary_erosion(pk, iterations=2); out[edge, :3] = DENIM_D
    sy0, sy1 = max(top - int(0.34 * H), shoulder), top - (0 if back else bib_h)
    sw = 0.13 * W
    cols = [(cx - 0.5 * sw, cx + 0.5 * sw)] if side else [(xl + 0.14 * W, xl + 0.14 * W + sw), (xr - 0.14 * W - sw, xr - 0.14 * W)]
    strap = np.zeros_like(body)
    for (a, b) in cols: strap |= (xx >= a) & (xx <= b)
    strap &= (yy >= sy0) & (yy < sy1) & skin
    if not upper: strap[:] = False
    put(out, strap, shade(DENIM, lum, skin_ref, gain=0.45))
    if upper and not back:                                                               # brass buttons at the bib corners
        r = max(2, int(0.022 * W))
        for (a, b) in cols:
            bx, by = (a + b) / 2, sy1 + 0.012 * H
            btn = ((xx - bx) ** 2 + (yy - by) ** 2) <= r * r
            out[btn, :3] = BRASS; out[btn, 3] = 255
    return out.astype(np.uint8)

def main():
    jobs = [('male', 'overalls_m', overalls), ('female', 'sundress_f', None)]
    for g, oid, fn in jobs:
        d = os.path.join(ASSETS, 'clothing', oid); os.makedirs(d, exist_ok=True)
        for f in glob.glob(os.path.join(d, '*.png')): os.remove(f)
        done = miss = 0
        for p in sorted(glob.glob(os.path.join(ASSETS, f'{g}_*.png'))):
            name = os.path.basename(p)
            o = overalls(p, name) if g == 'male' else sundress(p)
            if o is None: miss += 1; print('  no garment found in', name); continue
            Image.fromarray(o, 'RGBA').save(os.path.join(d, name), optimize=True); done += 1
        print(f'{oid}: {done} overlay frames, {miss} skipped')

if __name__ == '__main__':
    main()
