#!/usr/bin/env python3
"""Generates the two modular clothing overlays (one male, one female) for every character frame the
game can show the player in (walk/stand/eat/attack, both directions, both genders — NOT the four
named-weapon clips, see note below).

Technique: for each base frame, find its own opaque silhouette, then re-hue a "top" (shirt) band and a
"bottom" (pants/skirt) band of that silhouette toward a target colour while keeping each pixel's own
brightness/shading (so every muscle-shadow and fold the base art already has reads as fabric shading
automatically, instead of a flat recolor). The head/hands/feet stay the original skin tone. Each
overlay PNG is written at the EXACT same canvas size as its source frame, so the game can draw it with
the same position/scale/mirror call used for the body and get pixel-perfect alignment for free.

Known limitation: the four male weapon-swing clips (male_sword_*/male_bow_*/male_crossbow_*/
male_pistol_*) are drawn from a separate, weapon-in-hand video and have no overlay art here — the
in-game overlay lookup simply finds nothing for those frames and draws the bare body during those
specific swings, which is the least-disruptive fallback rather than a broken image.

    python3 tools/build_clothing.py <game dir>
"""
import os
import sys
import numpy as np
from PIL import Image

G = sys.argv[1] if len(sys.argv) > 1 else "."
ASSETS = f"{G}/assets"


def seq(prefix, n):
    return [f"{prefix}_{i}.png" for i in range(n)]


MALE_FRAMES = (
    seq("male_walk_down", 8) + seq("male_walk_up", 8) + seq("male_walk", 8)
    + ["male_stand_down.png", "male_stand_up.png"]
    + seq("male_attack", 5) + seq("male_eat", 20)
    + ["male_down.png", "male_up.png", "male_left.png", "male_right.png"]
)
FEMALE_FRAMES = (
    seq("female_walk_down", 8) + seq("female_walk_up", 8) + seq("female_walk_right", 8)
    + ["female_stand_down.png", "female_stand_up.png", "female_stand_right.png"]
    + seq("female_attack", 10) + seq("female_eat", 24)
    + ["female_down.png", "female_up.png", "female_left.png", "female_right.png"]
)

# top/bottom = flat target RGB for the shirt-or-bodice band and the pants-or-skirt band (blended
# toward each pixel's own colour, see recolor() — keeping a fraction of the original pixel is what
# makes the base art's existing shading (muscle shadows, fold lines) read as fabric shading for free,
# while the strong flat target keeps the result clearly a *different, deliberate* colour from skin
# rather than a close hue-rotation of it that risks looking unchanged).
# waist = where the two bands meet (fraction of body height). head = how far down from the top of
# the silhouette the garment starts (clears the face/neck). feet = where it stops at the bottom
# (clears bare feet). sleeve = how far down the OUTER columns (arms) are covered, vs torso_half,
# the half-width (as a fraction of silhouette width) that counts as "torso" and gets covered all the
# way down regardless — this is what keeps the sleeves short (hands stay bare) while the torso/legs,
# which span the silhouette's full width anyway, still get full coverage.
OUTFITS = {
    "overalls_m": dict(gender="male", label="Farmhand Overalls", price=120, frames=MALE_FRAMES,
                        top=(108, 158, 96), bottom=(58, 78, 122), waist=0.58, head=0.23, feet=0.93,
                        sleeve=0.40, torso_half=0.34, inset=0.05, mix=0.74),
    "sundress_f": dict(gender="female", label="Meadow Sundress", price=120, frames=FEMALE_FRAMES,
                        top=(205, 120, 140), bottom=(232, 214, 176), waist=0.50, head=0.19, feet=0.90,
                        sleeve=0.34, torso_half=0.30, inset=0.05, mix=0.74),
}


def recolor(arr, ys, xs, target_rgb, mix):
    """Blend the given pixels toward a flat target colour, keeping a (1-mix) sliver of each pixel's
    own RGB so the base art's own highlight/shadow pattern still comes through as subtle shading,
    while the strong, deliberately-chosen target keeps the result unmistakably a different colour
    from bare skin (a pure hue-rotation can land too close to skin tone to read as a garment at all)."""
    if len(ys) == 0:
        return
    tr, tg, tb = target_rgb
    rgb = arr[ys, xs, :3].astype(np.float32)
    arr[ys, xs, 0] = np.clip(rgb[:, 0] * (1 - mix) + tr * mix, 0, 255)
    arr[ys, xs, 1] = np.clip(rgb[:, 1] * (1 - mix) + tg * mix, 0, 255)
    arr[ys, xs, 2] = np.clip(rgb[:, 2] * (1 - mix) + tb * mix, 0, 255)


def build_overlay(src_path, spec):
    im = Image.open(src_path).convert("RGBA")
    a = np.array(im)
    opaque = a[..., 3] > 10
    ys_all, xs_all = np.where(opaque)
    if len(ys_all) == 0:
        return Image.new("RGBA", im.size, (0, 0, 0, 0))
    y0, y1 = ys_all.min(), ys_all.max()
    x0, x1 = xs_all.min(), xs_all.max()
    h, w = y1 - y0 + 1, x1 - x0 + 1
    cx = (x0 + x1) / 2
    # overlay canvas starts fully transparent; only clothing pixels get painted in, everything else
    # (head, hands, feet, background) is left out so the base body shows through underneath
    out = np.zeros_like(a)
    inset = int(w * spec["inset"])
    xlo, xhi = x0 + inset, x1 - inset
    torso_half = w * spec["torso_half"]
    is_torso = np.abs(xs_all - cx) <= torso_half
    in_x = (xs_all >= xlo) & (xs_all <= xhi)
    top_y0 = y0 + int(h * spec["head"])
    waist_y = y0 + int(h * spec["waist"])
    feet_y = y0 + int(h * spec["feet"])
    sleeve_y1 = y0 + int(h * spec["sleeve"])  # outer (arm) columns stop here -> short sleeves, bare hands
    top_y_ok = (ys_all >= top_y0) & (ys_all < waist_y)
    sleeve_y_ok = (ys_all >= top_y0) & (ys_all < min(sleeve_y1, waist_y))
    top_mask = in_x & np.where(is_torso, top_y_ok, sleeve_y_ok)
    bot_mask = in_x & (ys_all >= waist_y) & (ys_all < feet_y)  # legs/skirt: full width, hands are well above this
    ty, tx = ys_all[top_mask], xs_all[top_mask]
    by, bx = ys_all[bot_mask], xs_all[bot_mask]
    out[ty, tx] = a[ty, tx]
    out[by, bx] = a[by, bx]
    recolor(out, ty, tx, spec["top"], spec["mix"])
    recolor(out, by, bx, spec["bottom"], spec["mix"])
    return Image.fromarray(out, "RGBA")


def main():
    for oid, spec in OUTFITS.items():
        outdir = f"{ASSETS}/clothing/{oid}"
        os.makedirs(outdir, exist_ok=True)
        made = 0
        for fname in spec["frames"]:
            src = f"{ASSETS}/{fname}"
            if not os.path.exists(src):
                print(f"  (skip, missing source) {fname}")
                continue
            ov = build_overlay(src, spec)
            ov.save(f"{outdir}/{fname}")
            made += 1
        print(f"{oid}: {made}/{len(spec['frames'])} overlay frames written to assets/clothing/{oid}/")


if __name__ == "__main__":
    main()
