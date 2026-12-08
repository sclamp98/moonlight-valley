#!/usr/bin/env python3
"""Cuts the SEATED poses out of seating_male_1_female_1.mp4 for the Main Hall / Gaming Room seats.

Usage (project root; needs ffmpeg, numpy, scipy, pillow):
    python tools/build_seating_assets.py seating_male_1_female_1.mp4  [--work /tmp/seat_work]

Writes   assets/seat/<m|f>_<side|front|back>.png     six sprites: one calm frame of each pose, background removed
         seatart.js                                  SEAT_ART: size + HIP ANCHOR of each sprite (loaded before hall.js)

The video (24 fps, 1280x720, grey background): male  = side (frames 1-36), front (48-68), back (75-100)
                                               female = side (112-146), front (158-179), back (188-238).
The side poses face RIGHT (hall.js mirrors them for seats that face left).

Anchor = where the sitter touches the seat: the bottom edge and centre column of the shorts / trunks. hall.js puts that point on the seat.
Scale: a seated person is ~87% of a standing one, and both farmers stand 96 px tall in the game, so both genders share refH
(the video height, in output px, that equals one 96 px standing farmer).
"""
import sys, os, glob, json, argparse, subprocess
import numpy as np
from PIL import Image
from scipy import ndimage as ndi

OUT_SCALE = 0.5
POSES = {'m_side': 20, 'm_front': 58, 'm_back': 85, 'f_side': 130, 'f_front': 168, 'f_back': 215}     # the calm frame chosen for each pose
REF_H_VIDEO = 660.0       # video px that equal one standing farmer (96 px in game)

def extract(video, work):
    d = os.path.join(work, 'v_seat')
    if glob.glob(os.path.join(d, 'f_*.png')): return d
    os.makedirs(d, exist_ok=True)
    subprocess.run(['ffmpeg', '-loglevel', 'error', '-i', video, '-vsync', '0', os.path.join(d, 'f_%03d.png')], check=True)
    return d

def cutout(path, T=40, pocket=120, erode=2):
    """RGBA of the person: flood-fill the flat background from the borders (+ big enclosed pockets), erode a little and bleed the interior colour
    outward, so the video's compression halo never shows."""
    rgb = np.array(Image.open(path).convert('RGB')).astype(int)
    corners = np.concatenate([rgb[:30, :30].reshape(-1, 3), rgb[-30:, -30:].reshape(-1, 3), rgb[:30, -30:].reshape(-1, 3)])
    bg = np.median(corners, axis=0)
    near = np.abs(rgb - bg).sum(2) < T
    lab, n = ndi.label(near)
    border = set(np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]]))); border.discard(0)
    bgm = np.isin(lab, list(border))
    for i, sz in enumerate(ndi.sum(near, lab, range(1, n + 1)), 1):
        if sz > pocket: bgm |= (lab == i)
    fg = ~bgm
    l2, n2 = ndi.label(fg); keep = np.zeros_like(fg)
    for i, s in enumerate(ndi.sum(fg, l2, range(1, n2 + 1)), 1):
        if s >= 40: keep |= (l2 == i)
    core = ndi.binary_erosion(keep, iterations=erode)
    _, (iy, ix) = ndi.distance_transform_edt(~core, return_indices=True)
    col = rgb[iy, ix].astype(np.uint8)
    alpha = ndi.gaussian_filter(core.astype(np.float32), 0.7); alpha[~ndi.binary_dilation(core, iterations=1)] = 0
    return np.dstack([col, np.clip(alpha * 255, 0, 255).astype(np.uint8)])

def hip_anchor(a, male):
    """(centre x, bottom y) of the trunks (male: dark) / shorts (female: grey): the lowest big piece of that colour"""
    rgb = a[..., :3].astype(np.float32); al = a[..., 3] > 200
    mx, mn = rgb.max(2), rgb.min(2); sat = np.where(mx > 0, (mx - mn) / np.maximum(mx, 1), 0); lum = rgb @ np.array([0.299, 0.587, 0.114])
    mask = al & ((sat < 0.22) & (lum < 110) if male else (sat < 0.12) & (lum > 85) & (lum < 200))
    m = ndi.binary_opening(mask, iterations=3); m = ndi.binary_dilation(m, iterations=4) & mask
    lab, n = ndi.label(m); best = None
    for i in range(1, n + 1):
        ys, xs = np.where(lab == i)
        if len(ys) < 0.004 * al.sum(): continue
        if best is None or ys.mean() > best[0]: best = (ys.mean(), xs.min(), xs.max(), ys.max())      # the lowest (by centre) big piece
    assert best, 'no trunks / shorts found'
    return (best[1] + best[2]) / 2.0, float(best[3])

def main():
    ap = argparse.ArgumentParser(); ap.add_argument('video'); ap.add_argument('--work', default='/tmp/seat_work'); a = ap.parse_args()
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    vdir = extract(a.video, a.work); outdir = os.path.join(root, 'assets', 'seat'); os.makedirs(outdir, exist_ok=True)
    art = {'refH': round(REF_H_VIDEO * OUT_SCALE, 1), 'm': {}, 'f': {}}
    for name, k in POSES.items():
        g, view = name.split('_'); rgba = cutout(os.path.join(vdir, f'f_{k:03d}.png'))
        hx, hy = hip_anchor(rgba, g == 'm')
        ys, xs = np.where(rgba[..., 3] > 40); x0, x1, y0, y1 = xs.min() - 3, xs.max() + 3, ys.min() - 3, ys.max() + 3
        crop = rgba[y0:y1 + 1, x0:x1 + 1]
        im = Image.fromarray(crop, 'RGBA').resize((int(crop.shape[1] * OUT_SCALE), int(crop.shape[0] * OUT_SCALE)), Image.LANCZOS)
        im = im.quantize(colors=256, method=Image.Quantize.FASTOCTREE, dither=Image.Dither.NONE)
        im.save(os.path.join(outdir, f'{name}.png'), optimize=True)
        art[g][view] = dict(file=f'assets/seat/{name}.png', W=im.width, H=im.height, hx=round((hx - x0) * OUT_SCALE, 1), hy=round((hy - y0) * OUT_SCALE, 1))
        print(name, art[g][view])
    open(os.path.join(root, 'seatart.js'), 'w').write('/* generated by tools/build_seating_assets.py */\nconst SEAT_ART = ' + json.dumps(art, separators=(',', ':')) + ';\n')
    print('wrote seatart.js + 6 sprites in assets/seat/')

if __name__ == '__main__':
    main()
