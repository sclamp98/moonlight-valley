#!/usr/bin/env python3
"""Copies the three CraftPix "Free 3 Cyberpunk Sprites" characters into the game as full-body costumes.

    python tools/add_cyber_costumes.py "path/to/Free_3_Cyberpunk_Sprites_Pixel_Art"        (the unzipped pack folder)

Writes assets/clothing/cyber_biker|cyber_punk|cyber_cyborg/{idle,run,attack,hurt,death}.png (the pack's own 48x48 strips, untouched)
plus thumb.png (the shop / wardrobe icon), and assets/clothing/CRAFTPIX_LICENSE.txt (the pack's licence note).
Strips: idle 4 frames, run 6, attack (= the pack's attack1) 6, hurt 2, death 6 - game.js reads them via COSTUME_CLIPS.
"""
import os, sys, shutil
from PIL import Image
src = sys.argv[1]; root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CH = {'cyber_biker': ('1 Biker', 'Biker'), 'cyber_punk': ('2 Punk', 'Punk'), 'cyber_cyborg': ('3 Cyborg', 'Cyborg')}
CLIPS = {'idle': 'idle', 'run': 'run', 'attack': 'attack1', 'hurt': 'hurt', 'death': 'death'}
for oid, (folder, name) in CH.items():
    out = os.path.join(root, 'assets', 'clothing', oid); os.makedirs(out, exist_ok=True)
    for dst, s in CLIPS.items(): shutil.copyfile(os.path.join(src, folder, f'{name}_{s}.png'), os.path.join(out, f'{dst}.png'))
    f0 = Image.open(os.path.join(src, folder, f'{name}_idle.png')).convert('RGBA').crop((0, 0, 48, 48))
    bb = f0.getbbox(); f0 = f0.crop(bb)
    k = 4; big = f0.resize((f0.width * k, f0.height * k), Image.NEAREST)
    th = Image.new('RGBA', (128, 160), (0, 0, 0, 0)); th.alpha_composite(big, ((128 - big.width) // 2, 160 - big.height - 8))
    th.save(os.path.join(out, 'thumb.png'))
    print(oid, 'ok')
shutil.copyfile(os.path.join(src, 'license.txt'), os.path.join(root, 'assets', 'clothing', 'CRAFTPIX_LICENSE.txt'))
