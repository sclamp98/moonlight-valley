"use strict";
/* ==========================================================
   Moonlight Valley — the redesigned Main Hall + the new, separate Gaming Room.
   Art: assets/hall/* (cut straight out of the supplied sprite sheets by tools/build_hall_assets.py, listed in hallart.js).

   Rooms are "scenes" exactly like the cinema cellar: Game.inside holds the current room object, Game.fade { door } drives the transition,
   and updateInside / renderInside / passDoor are wrapped (never replaced).  Three interiors now exist:
        Main Hall    (this.homeRoom)    front door (bottom)  ·  cellar stairs (top-left, -> cinema)  ·  Gaming Room doorway (right wall)
        Gaming Room  (this.gamingRoom)  its own map, its own colliders, entered from the hall's right-hand doorway, one exit back
        Cinema       (cinema/room.js)   unchanged
   Co-op presence: a player's `where` is "home" | "gaming" | "cinema" | "out" — you only ever see / emote with a partner in the SAME room.
   The house exterior (home.js House) is not touched.
   ========================================================== */
const HallKit = (() => {
  const S = 3;                                                   // one art pixel = 3 screen pixels (same as the old house interior)
  const { blit } = WORLD;
  const ok = FP.ok;
  const FRAME = "#32333c";                                        // the pack's dark outer wall-top colour
  const img = {};
  delete HALL_ART.anim.dog; delete HALL_ART.anim.cat;           // the pets are gone: never load their sprite sheets
  for (const n of Object.keys(HALL_ART.static)) img[n] = Object.assign(new Image(), { src: `assets/hall/${n}.png` });
  for (const n of Object.keys(HALL_ART.anim)) img["a_" + n] = Object.assign(new Image(), { src: `assets/hall/a_${n}.png` });
  const dim = (n) => HALL_ART.static[n] || HALL_ART.anim[n];
  const TV_GLASS = { x: 140 + 5, y: 98 - 51 + 4, w: 56, h: 34 };  // "tv_news" is 65x51 (hallart.js); this is its screen area, art px, same inset as cinema/art.js's tv_stand.screen

  /* ---------- scenery description helpers ---------- */
  // it(name, x, bottom, opts): x = left edge, bottom = where the piece touches the floor (art px).  Default collider = the lower part of the sprite.
  const it = (n, x, bottom, o = {}) => Object.assign({ n, x, bottom }, o);
  const wallOf = (n, x, y, o = {}) => Object.assign({ n, x, y, wall: true, nocol: true }, o);
  const flatOf = (n, x, y, o = {}) => Object.assign({ n, x, y, flat: true, nocol: true }, o);

  /* ---------- how a farmer sits on each piece of furniture (art: assets/seat/*, built from seating_male_1_female_1.mp4 by tools/build_seating_assets.py) ----------
     v = "front" | "back"   which sitting pose to draw (facing us / back to us) -- sideways poses are not used any more.
     Anything not listed here sits "front". To change a seat, edit its line - nothing else needs touching. */
  const SEAT_VIEW = {
    stool_red:    { v: "back" },                                   // the piano stool: back to us, facing the piano
    chair_dn:     { v: "front" }, chair_dn2: { v: "front" },       // dining table: facing us across the table (the table hides the legs)
    sofa_teal:    { v: "front" }, sofa_navy: { v: "front" },       // sofas: facing us
    armchair_a:   { v: "front" }, armchair_b: { v: "front" },      // armchairs: facing us
    chair_gaming: { v: "back" },                                   // gaming chair: back to us, facing the screen
    beanbag_red:  { v: "front" }, beanbag_green: { v: "front" },
  };
  const seatView = (name) => ({ v: (SEAT_VIEW[name] || { v: "front" }).v, flip: false });
  const SEAT_DROP = 3;                                             // the sitter sinks 1 art pixel into the cushion
  const seatImgs = {};
  const seatImg = (spec) => { const im = seatImgs[spec.file] || (seatImgs[spec.file] = Object.assign(new Image(), { src: spec.file })); return ok(im) ? im : null; };
  if (typeof SEAT_ART !== "undefined") for (const g of ["m", "f"]) for (const spec of Object.values(SEAT_ART[g])) seatImg(spec);   // preload, so the very first sit already shows the new pose

  class Spot extends Interactable {
    constructor(o) { super({ x: o.x * S, y: o.y * S, w: o.w * S, h: o.h * S, name: o.label, prompt: o.prompt, solid: false }); this.act = o.act; this.slot = o.slot; this.say = o.say; this.hl = null; }
    onInteract(game) { HallKit.act(game, this); }
  }

  /* ---------- a room: floor + wall + frame + a list of pieces ---------- */
  class HallRoom {
    constructor(def) {
      this.def = def; this.isHall = true;
      const { RW, RH, floor } = def;
      this.world = { width: RW * S, height: RH * S };
      this.floor = floor;
      const fx = floor.x, fy = floor.y, fr = fx + floor.w, fb = fy + floor.h;
      const solids = [];
      const box = (x, y, w, h) => solids.push({ x: x * S, y: y * S, w: w * S, h: h * S });
      box(0, 0, fx, RH); box(fr, 0, RW - fr, RH);                // side walls (doorways are reached with a "press E" spot, not by walking out)
      solids.push({ x: 0, y: 0, w: RW * S, h: fy * S - 20 });    // back wall (the farmer's head may overlap it a little, like the old house)
      const lip = 12 / S;                                         // the farmer's feet may dip a little below the floor edge
      if (def.exitGap) { const [g0, g1] = def.exitGap; box(0, fb + lip, g0, RH - fb); box(g1, fb + lip, RW - g1, RH - fb); }
      else box(0, fb + lip, RW, RH - fb);
      for (const b of def.blocks || []) box(b[0], b[1], b[2], b[3]);
      this.solids = solids;
      this.things = []; this.spots = []; this.lights = (def.lights || []).map((l) => ({ x: l.x * S, y: l.y * S, r: l.r, c: l.c, flick: l.flick }));
      this.flats = []; this.walls = []; this.anims = []; this.seats = [];
      for (const d of def.items) this.add(d);
      for (const s of def.spots || []) this.spots.push(new Spot(s));
      if (def.bed) this.setupBed(def.bed);
      if (def.treadmill) this.treadmill = new Treadmill(this, def.treadmill);
    }
    add(d) {
      const m = dim(d.n), w = m.w, h = m.h, x = d.x, y = d.y != null ? d.y : d.bottom - h, bottom = y + h;
      const draw = (ctx, cam) => this.sprite(ctx, cam, d, x, y);
      if (d.flat) { this.flats.push({ draw }); return; }
      // seats: d.seat = x offsets (art px) of each place to sit, d.hip = where the sitter's hips are (art px below the sprite top)
      for (const [si, dx] of (d.seat || []).entries()) {
        const id = this.seats.length;
        this.seats.push({ id, cx: (x + dx) * S, hipY: (y + d.hip) * S, bottom, front: bottom * S + 6, view: seatView(d.n, si) });
        this.spots.push(new Spot({ x: x + dx - 12, y: d.back ? y - 2 : bottom + 1, w: 24, h: 13, act: "sit", slot: id, label: "Seat", prompt: "Sit down" }));   // d.back: the front is hidden behind a table, so you step up to it from behind
      }
      if (d.wall) { this.walls.push({ draw }); return; }
      if (!d.nocol) {
        const c = d.col || (h >= 40 ? [3, Math.round(h * 0.56), w - 6, Math.round(h * 0.44) - 1] : [1, Math.round(h * 0.4), w - 2, Math.round(h * 0.6) - 1]);
        this.solids.push({ x: (x + c[0]) * S, y: (y + c[1]) * S, w: c[2] * S, h: c[3] * S });
        if (d.act) this.spots.push(new Spot({ x: x + c[0] + c[2] / 2 - 12, y: y + c[1] + c[3] - 2, w: 24, h: 13, act: d.act, label: d.label, prompt: d.prompt || "Look", say: d.say }));
      }
      this.things.push({ y: (d.sortY != null ? d.sortY : bottom) * S, draw });
    }
    sprite(ctx, cam, d, x, y) {
      const a = d.anim, im = img[(a ? "a_" : "") + d.n]; if (!ok(im)) return;
      const m = dim(d.n);
      if (a) { const f = Math.floor(performance.now() / 60) % m.n; blit(ctx, im, f * m.w, 0, m.w, m.h, x * S - cam.x, y * S - cam.y, m.w * S, m.h * S); }
      else blit(ctx, im, 0, 0, m.w, m.h, x * S - cam.x, y * S - cam.y, m.w * S, m.h * S);
    }
    tile(ctx, cam, n, x0, y0, w, h, ty0) {                        // repeat a 64x64 art tile over a rectangle (art px), clipped
      const im = img[n]; if (!ok(im)) return;
      ctx.save(); ctx.beginPath(); ctx.rect(x0 * S - cam.x, y0 * S - cam.y, w * S, h * S); ctx.clip();
      for (let y = y0 + (ty0 || 0); y < y0 + h; y += 64) for (let x = x0; x < x0 + w; x += 64) blit(ctx, im, 0, 0, 64, 64, x * S - cam.x, y * S - cam.y, 64 * S, 64 * S);
      ctx.restore();
    }
    drawShell(ctx, cam) {
      const d = this.def, f = this.floor;
      ctx.fillStyle = FRAME; ctx.fillRect(-cam.x, -cam.y, d.RW * S, d.RH * S);
      this.tile(ctx, cam, d.floorTile, f.x, f.y, f.w, f.h);
      this.tile(ctx, cam, d.wallTile, f.x, f.y - 64, f.w, 64);
      for (const o of d.openings || []) o.draw(this, ctx, cam);
    }
    draw(ctx, cam, game) {
      ctx.fillStyle = "#120f16"; ctx.fillRect(0, 0, cam.w, cam.h);
      this.drawShell(ctx, cam);
      for (const w of this.walls) w.draw(ctx, cam);
      for (const f of this.flats) f.draw(ctx, cam);
      const list = this.things.slice(), p = game.player;
      const mine = game.seated && this.seats[game.seated.i];
      if (!game.lying && !game.tm) list.push(mine ? { y: mine.bottom * S + 1, draw: (c, cm) => this.drawSeated(c, cm, p, mine) } : { y: p.y + p.h, draw: (c, cm) => p.draw(c, cm) });
      const cr = typeof Cinema !== "undefined" ? Cinema.remote : null, theirs = cr && cr.sa > 0 && cr.where === (this.isGaming ? "gaming" : "home") && this.seats[cr.sa - 1];
      if (theirs) list.push({ y: theirs.bottom * S + 1, draw: (c, cm) => { cr._tmOwn = true; try { this.drawSeated(c, cm, cr, theirs); } finally { cr._tmOwn = false; } } });
      list.sort((a, b) => a.y - b.y);
      for (const d of list) d.draw(ctx, cam);
      if (game.nearestIn) { const r = game.nearestIn; ctx.strokeStyle = "rgba(255,246,194,.8)"; ctx.setLineDash([5, 4]); ctx.lineWidth = 2; ctx.strokeRect(r.x - cam.x, r.y - cam.y, r.w, r.h); ctx.setLineDash([]); }
    }
    // A seated farmer: the real sitting pose (side / front / back, per SEAT_VIEW) with its hip anchor on the seat. Furniture that is sorted in front of the
    // chair (the dining table) hides the legs by itself. Falls back to the old "standing body from the hips up" while the art loads or when an outfit /
    // costume is worn (the seated art is the bare body, so the clothes would vanish).
    drawSeated(ctx, cam, who, st) {
      const game = window.game, now = performance.now(), gender = who === game.player ? CONFIG.PLAYER_CHARACTER : who.gender;
      const set = typeof SEAT_ART !== "undefined" && SEAT_ART[gender === "female" ? "f" : "m"], spec = set && !who.outfit && st.view && set[st.view.v], im = spec && seatImg(spec);
      if (!im) return this.drawSeatedBody(ctx, cam, who, st);
      if (!who._seatLast || now - who._seatLast > 400 || who._seatId !== st.id) who._seatSince = now;          // a new sitting: fade in
      who._seatLast = now; who._seatId = st.id;
      const a = Math.min(1, (now - who._seatSince) / 150);
      if (a < 1) { ctx.save(); ctx.globalAlpha = 1 - a; this.drawSeatedBody(ctx, cam, who, st); ctx.restore(); }
      const k = CONFIG.SPRITE_H.player / SEAT_ART.refH, x = st.cx - cam.x, y = st.hipY - cam.y + SEAT_DROP;
      ctx.save(); ctx.globalAlpha *= a; ctx.translate(x, y); if (st.view.flip) ctx.scale(-1, 1);
      ctx.drawImage(im, -spec.hx * k, -spec.hy * k, spec.W * k, spec.H * k);
      ctx.restore();
      const name = who === game.player ? CONFIG.PLAYER_NAME : who.label;                                       // name tag over the head, same look as the standing one
      if (name) { ctx.save(); ctx.globalAlpha *= a; ctx.font = "bold 12px 'Trebuchet MS', sans-serif"; ctx.textAlign = "center"; ctx.lineWidth = 3; ctx.strokeStyle = "rgba(30,18,10,.85)"; ctx.fillStyle = "#fde6b2";
        const ty = y - spec.hy * k - 6; ctx.strokeText(name, x, ty); ctx.fillText(name, x, ty); ctx.restore(); }
    }
    drawSeatedBody(ctx, cam, who, st) {                             // the old look: the standing farmer from the hips up, in front of the backrest, behind the seat cushion
      ctx.save(); ctx.beginPath(); ctx.rect(-1e5, -1e5, 2e5, st.hipY - cam.y + 1e5); ctx.clip();
      try { who.draw(ctx, cam); } finally { ctx.restore(); }
    }
    /* the double bed (Main Hall only): same contract as the old house bed -> room.bed.sleepers / pillowXY / standPos / drawBed */
    setupBed(b) {
      this.bedDef = b; const m = dim("bed"), y = b.bottom - m.h;
      this.bed = { sleepers: [null, null] };
      this.solids.push({ x: (b.x + 1) * S, y: (y + 8) * S, w: (m.w - 2) * S, h: (m.h - 9) * S });
      this.pillows = [[b.x + 13, y + 17], [b.x + 36, y + 17]];
      this.things.push({ y: b.bottom * S, draw: (ctx, cam) => this.drawBed(ctx, cam) });
      this.pillows.forEach((p, i) => this.spots.push(new Spot({ x: p[0] - 9, y: b.bottom + 1, w: 18, h: 14, act: "bed", slot: i, label: "Double bed", prompt: "Lie down" })));
      // the foot strip is the only place the prompt used to appear (hidden under the HUD, behind the nightstand) - walking up to the bed from the side found nothing
      this.spots.push(new Spot({ x: b.x - 20, y: b.bottom - 34, w: 20, h: 30, act: "bed", slot: 0, label: "Double bed", prompt: "Lie down" }));
    }
    pillowXY(i) { const p = this.pillows[i]; return [p[0] * S, p[1] * S]; }
    standPos(i = 0) { return { x: this.pillows[i][0] * S - CONFIG.PLAYER_SIZE / 2, y: (this.bedDef.bottom + 7) * S }; }
    drawBed(ctx, cam) {
      const b = this.bedDef, m = dim("bed"), y = b.bottom - m.h, im = img.bed; if (!ok(im)) return;
      blit(ctx, im, 0, 0, m.w, m.h, b.x * S - cam.x, y * S - cam.y, m.w * S, m.h * S);
      this.bed.sleepers.forEach((who, i) => {
        if (!who) return;
        const [px, py] = this.pillowXY(i), h = CONFIG.SPRITE_H.player, top = py - cam.y - h * 0.2, sp = who.sprite && who.sprite.frame("down", 0);
        if (ok(sp)) { ctx.save(); ctx.beginPath(); ctx.rect(px - cam.x - 50, top - 6, 100, h * 0.44); ctx.clip(); drawSprite(ctx, sp, px - cam.x, top + h, h); ctx.restore(); }
        const t = performance.now() / 1000;
        ctx.save(); ctx.font = "bold 20px 'Trebuchet MS', sans-serif"; ctx.fillStyle = "#fde6b2"; ctx.strokeStyle = "rgba(60,38,22,.9)"; ctx.lineWidth = 4;
        for (let k = 0; k < 3; k++) { const u = (t * 0.6 + k / 3) % 1, zx = px - cam.x + 20 + u * 26, zy = py - cam.y - 40 - u * 46; ctx.globalAlpha = Math.sin(u * Math.PI); ctx.strokeText("z", zx, zy); ctx.fillText("z", zx, zy); }
        ctx.restore();
      });
      blit(ctx, im, 0, 22, m.w, m.h - 22, b.x * S - cam.x, (y + 22) * S - cam.y, m.w * S, (m.h - 22) * S);   // the blanket goes back over any sleepers
    }
  }

  /* ---------- doorway pictures (drawn inside the dark wall frame) ---------- */
  const sideDoorway = (side, y0, tileName) => ({
    draw(room, ctx, cam) {
      const f = room.floor, x = side === "right" ? f.x + f.w : 0;
      room.tile(ctx, cam, tileName, x, y0, 16, 48, 0);                      // the next room's own floor, seen through the opening
      ctx.fillStyle = FRAME; ctx.fillRect(x * S - cam.x, y0 * S - cam.y, 16 * S, 3); ctx.fillRect(x * S - cam.x, (y0 + 48) * S - cam.y - 3, 16 * S, 3);
      ctx.fillStyle = "rgba(0,0,0,.22)"; ctx.fillRect(x * S - cam.x, y0 * S - cam.y + 3, 16 * S, 8 * S);
    },
  });
  const frontDoorway = (x0) => ({
    draw(room, ctx, cam) {                                                    // the way out: a gap in the bottom wall with the garden showing through
      const f = room.floor, y = f.y + f.h;
      room.tile(ctx, cam, "floor_grass", x0, y, 32, 16, 0);
      ctx.fillStyle = FRAME; ctx.fillRect(x0 * S - cam.x - 3, y * S - cam.y, 3, 16 * S); ctx.fillRect((x0 + 32) * S - cam.x, y * S - cam.y, 3, 16 * S);
    },
  });

  /* ---------- MAIN HALL ---------- */
  const HALL = {
    RW: 352, RH: 272, floor: { x: 16, y: 80, w: 320, h: 176 }, floorTile: "floor_wood", wallTile: "wall_green",
    exitGap: [160, 192], blocks: [[16, 80, 46, 47]],                 // blocks = the stair shaft (the lip stays free so you can step up to it)
    openings: [sideDoorway("right", 136, "floor_grey"), frontDoorway(160)],
    lights: [
      { x: 101, y: 44, r: 230, c: [255, 215, 140] }, { x: 224, y: 74, r: 190, c: [255, 150, 70], flick: true },
      { x: 152, y: 70, r: 150, c: [150, 190, 255] }, { x: 296, y: 218, r: 120, c: [255, 200, 120], flick: true },
      { x: 176, y: 250, r: 120, c: [255, 215, 140] },
    ],
    bed: { x: 282, bottom: 246 },
    items: [
      // --- along the back wall, left to right ---
      flatOf("stairs_down", 16, 80),
      it("piano", 70, 100, { col: [1, 22, 61, 22], act: "piano", label: "Piano", prompt: "Play a tune", say: "You plink out a few notes. Lovely." }),
      wallOf("window_yellow", 79, 14),
      it("stool_red", 89, 124, { col: [3, 8, 19, 10], seat: [12], hip: 5 }),
      it("tv_console", 140, 98, { anim: true, n: "tv_news", col: [1, 28, 63, 22], act: "hall_tv", label: "Television", prompt: "Watch Together" }),
      wallOf("clock", 161, 20),
      it("fireplace", 212, 98, { anim: true, col: [0, 22, 55, 25], act: "fire", label: "Fireplace", prompt: "Warm your hands", say: "A cosy, crackling fire." }),
      wallOf("painting", 218, 22),
      it("bookshelf", 272, 104, { col: [2, 36, 33, 26], act: "books", label: "Bookshelf", prompt: "Browse", say: "Farming almanacs and a half-read adventure novel." }),
      it("cactus", 312, 100, { col: [4, 24, 16, 12] }),
      // --- living corner ---
      flatOf("rug_red", 136, 120),
      it("coffee_table", 151, 162, { col: [2, 12, 46, 16] }),
      it("armchair_a", 94, 172, { col: [3, 22, 29, 21], seat: [17], hip: 26 }),
      it("armchair_b", 227, 172, { col: [3, 22, 29, 21], seat: [17], hip: 26 }),
      it("sofa_teal", 145, 212, { col: [2, 14, 57, 22], seat: [17, 44], hip: 20 }),
      it("side_table", 262, 176, { col: [3, 16, 21, 14] }),
      // --- left side: music corner + dining table ---
      it("guitar", 22, 164, { col: [3, 28, 15, 14] }),
      it("dining_table", 22, 246, { col: [2, 22, 95, 18], act: "eat", label: "Dining table", prompt: "Eat a meal" }),
      it("chair_dn", 38, 220, { col: [3, 14, 17, 14], seat: [11], hip: 17, back: true }), it("chair_dn2", 82, 220, { col: [3, 14, 17, 14], seat: [11], hip: 17, back: true }),
      // --- right side ---
      it("nightstand", 252, 250, { col: [2, 16, 21, 17] }),
      it("plant_big", 208, 254, { col: [10, 38, 14, 16] }),
      // nocol: drawn like any other piece of furniture, but with no collider of its own - the room's
      // only floor lane past this row is narrow enough that a solid box here would wall off the
      // dining table from the rest of the room, so (same spirit as the stairs/door/gaming trigger
      // zones below, which also have no solid of their own) this is a look-but-walk-through spot.
      it("wardrobe", 108, 254, { nocol: true }),
      flatOf("mat_home", 161, 241),
    ],
    spots: [
      { x: 14, y: 127, w: 42, h: 22, act: "stairs", label: "Cellar stairs", prompt: "Go down to the cellar" },
      { x: 160, y: 240, w: 32, h: 16, act: "door", label: "Front door", prompt: "Go outside" },
      { x: 304, y: 140, w: 32, h: 40, act: "gaming", label: "Gaming Room", prompt: "Enter Gaming Room" },
      { x: 114, y: 252, w: 24, h: 13, act: "wardrobe", label: "Wardrobe", prompt: "Browse outfits" },
    ],
  };

  /* ---------- GAMING ROOM ---------- */
  const GAME = {
    treadmill: { x: 292, foot: 270 },
    RW: 408, RH: 320, floor: { x: 16, y: 80, w: 376, h: 224 }, floorTile: "floor_grey", wallTile: "wall_navy",
    openings: [sideDoorway("left", 184, "floor_wood")],
    lights: [
      { x: 70, y: 70, r: 170, c: [120, 255, 150] }, { x: 172, y: 78, r: 210, c: [120, 150, 255] }, { x: 256, y: 72, r: 200, c: [255, 120, 140] },
      { x: 255, y: 40, r: 180, c: [255, 230, 90] }, { x: 365, y: 82, r: 150, c: [110, 200, 255] }, { x: 205, y: 160, r: 150, c: [120, 255, 220] }, { x: 352, y: 230, r: 170, c: [255, 220, 150] },
    ],
    items: [
      // --- back wall: gaming desk, TV, arcade cabinets, server, aquarium ---
      it("desk_gaming", 24, 100, { col: [1, 26, 63, 20], act: "pc", label: "Gaming PC", prompt: "Look", say: "A very serious gaming rig. The fans are glowing." }),
      it("pc_tower_a", 92, 100, { anim: true, col: [1, 12, 16, 13] }),
      it("speaker", 113, 100, { col: [2, 24, 17, 16] }),
      it("tv_night", 140, 100, { anim: true, col: [1, 28, 63, 22], act: "tv", label: "Big TV", prompt: "Look", say: "The big screen is showing a game demo on loop." }),
      it("console_white", 211, 96, { col: [1, 4, 20, 7] }),
      it("arcade_blue", 240, 100, { anim: true, col: [2, 30, 27, 27], act: "arcade1", label: "LittleJS Arcade cabinet", prompt: "Play Arcade" }),
      it("arcade_red", 274, 100, { anim: true, col: [2, 30, 27, 27], act: "arcade2", label: "Neo Geo cabinet", prompt: "Play Arcade" }),
      it("server", 310, 100, { anim: true, col: [2, 28, 25, 25] }),
      it("aquarium", 342, 100, { anim: true, col: [1, 20, 41, 24], act: "fish", label: "Aquarium", prompt: "Watch the fish", say: "Little fish drifting by. Very relaxing." }),
      wallOf("neon_pad", 36, 22, { anim: true }), wallOf("poster_invader", 70, 22),
      wallOf("trophies", 156, 24), wallOf("neon_bolt", 259, 16, { anim: true }), wallOf("ac_a", 346, 22, { anim: true }),
      // --- centre: rug + bean bags + controller ---
      flatOf("rug_teal", 168, 130), flatOf("gamepad", 198, 150),
      it("chair_gaming", 62, 132, { col: [3, 20, 19, 14], seat: [12], hip: 24 }),
      it("foosball", 40, 182, { col: [2, 22, 41, 21], act: "foosball", label: "Foosball table", prompt: "Play foosball", say: "You spin the rods for a while. Goal!" }),
      it("beanbag_red", 150, 180, { col: [2, 8, 28, 16], seat: [16], hip: 11 }), it("beanbag_green", 230, 180, { col: [2, 8, 28, 16], seat: [16], hip: 11 }),
      it("robot_vac", 288, 168, { anim: true, col: [1, 6, 20, 8] }),
      // --- lower half ---
      flatOf("rug_blue", 312, 204),
      it("sofa_navy", 170, 232, { col: [2, 14, 57, 22], seat: [17, 44], hip: 20 }),
      it("ping_pong", 244, 252, { col: [1, 20, 67, 27], act: "pong", label: "Ping-pong table", prompt: "Play ping-pong", say: "Ping... pong... ping... pong." }),
      it("pool_table", 318, 250, { col: [1, 18, 71, 29], act: "pool", label: "8-ball pool table", prompt: "Play pool", say: "You line up the 8-ball. Corner pocket... almost!" }),
      // --- bottom row ---
      it("punching_bag", 24, 300, { col: [2, 30, 20, 18], act: "bag", label: "Punching bag", prompt: "Throw a punch", say: "Thwack! Good form." }),
      it("shelf_bottles", 62, 300, { col: [1, 8, 36, 16] }), it("bike_blue", 106, 300, { col: [1, 10, 47, 18] }),
      it("keyboard_piano", 172, 300, { col: [2, 12, 47, 14], act: "keys", label: "Keyboard", prompt: "Play a tune", say: "A bright little melody fills the room." }),
      it("plant_snake", 232, 300, { col: [4, 24, 15, 13] }), it("plant_cactus_b", 330, 302, { col: [4, 24, 16, 12] }),
      it("water_cooler", 368, 302, { col: [2, 26, 17, 18], act: "water", label: "Water cooler", prompt: "Have a drink", say: "Cool, refreshing water." }),
    ],
    spots: [
      { x: 14, y: 187, w: 36, h: 42, act: "mainhall", label: "Main Hall", prompt: "Back to the Main Hall" },
    ],
  };


  /* ---------- the treadmill (Gaming Room) ----------
     Art: assets/treadmill/* - cut from the supplied treadmill video (tools/build_treadmill_assets.py): treadmill_base.png is the machine on its own,
     treadmill_{male,female}_run_00..19.png are the 20 frames of one stride loop (machine + runner, one shared canvas).  Nothing was re-drawn.
     States (game.tm):  null = not on it  |  { run:false } = standing still on it  |  { run:true } = running.  `blend` (0..1) fades standing <-> running and
     also scales the stride speed, so starting / stopping eases in and out instead of snapping.  A partner's state arrives in the "pos" presence packet (tm: 0|1|2). */
  const cinema = () => (typeof Cinema !== "undefined" ? Cinema : null);      // cinema/room.js loads after this file (and is a lexical global, not on window)
  const TM = { ax: 128, pad: 52, refH: 275.5, loop: 20, fps: 24, ramp: 0.35, deck: [-34, -22, 68, 36] };   // canvas numbers are for the half-size art; deck = solid, in screen px around the standing point
  const tmImg = (f) => Object.assign(new Image(), { src: `assets/treadmill/${f}.png` });
  const tmArt = { base: tmImg("treadmill_base"), male: [], female: [] };
  for (const g of ["male", "female"]) for (let i = 0; i < TM.loop; i++) tmArt[g].push(tmImg(`treadmill_${g}_run_${String(i).padStart(2, "0")}`));
  const tmDrawImg = (ctx, im, ax, ay, alpha = 1) => {
    if (!ok(im) || alpha <= 0) return; const k = CONFIG.SPRITE_H.player / TM.refH, dw = im.naturalWidth * k, dh = im.naturalHeight * k;
    ctx.save(); ctx.globalAlpha = alpha; ctx.drawImage(im, ax - TM.ax * k, ay + TM.pad * k - dh, dw, dh); ctx.restore();
  };
  const tmStep = (st, dt) => {                                    // st = { run, blend, phase } (the local player's, or a mirror of the partner's)
    st.blend = Math.max(0, Math.min(1, st.blend + (st.run ? 1 : -1) * dt / TM.ramp));
    st.phase = (st.phase + dt * TM.fps * st.blend) % TM.loop;
  };
  class Treadmill {
    constructor(room, o) {
      this.room = room; this.ax = o.x * S; this.ay = o.foot * S; this.remote = null;
      const [dx, dy, dw, dh] = TM.deck; room.solids.push({ x: this.ax + dx, y: this.ay + dy, w: dw, h: dh });
      room.spots.push(new Spot({ x: o.x - 22, y: o.foot + 6, w: 44, h: 18, act: "treadmill", label: "Treadmill", prompt: "Use the treadmill" }));
      room.things.push({ y: this.ay + 2, draw: (ctx, cam, game) => this.draw(ctx, cam, window.game) });
    }
    occupiedByPartner() { const r = cinema() && cinema().remote; return !!(r && r.tm > 0 && r.seen); }
    step(game, dt) {                                              // the partner's mirror (the local player's state is stepped by drive())
      const r = cinema() && cinema().remote, m = this.remote;
      if (r && r.tm > 0 && r.seen) { const run = r.tm === 2; if (!m) this.remote = { run, blend: run ? 1 : 0, phase: 0 }; else { if (run && !m.run) m.phase = 0; m.run = run; tmStep(m, dt); } }
      else if (m) { m.run = false; tmStep(m, dt); if (m.blend <= 0) this.remote = null; }
    }
    draw(ctx, cam, game) {
      const ax = this.ax - cam.x, ay = this.ay - cam.y;
      tmDrawImg(ctx, tmArt.base, ax, ay);
      const occ = [];
      if (game.tm) occ.push({ st: game.tm, who: game.player, g: CONFIG.PLAYER_CHARACTER });
      const r = cinema() && cinema().remote;
      if (this.remote && r) occ.push({ st: this.remote, who: r, g: r.gender, partner: true });
      for (const o of occ) {
        const frames = tmArt[o.g === "female" ? "female" : "male"], st = o.st;
        if (st.blend < 1) { ctx.save(); ctx.globalAlpha = 1 - st.blend; o.who._tmOwn = true; try { o.who.draw(ctx, cam); } finally { o.who._tmOwn = false; } ctx.restore(); }   // the player's own standing sprite: clothes, name tag and all
        if (st.blend > 0) tmDrawImg(ctx, frames[Math.floor(st.phase) % TM.loop], ax, ay, st.blend);
      }
    }
    mount(game) {
      const p = game.player;
      if (game.fade || game.lying || game.tm) return;
      if (this.occupiedByPartner()) { game.showMessage("Your partner is using the treadmill.", 1800); return; }
      game.tm = { run: true, blend: 0, phase: 0, leave: false };
      p.x = this.ax - p.w / 2; p.y = this.ay - p.h; p.dirKey = "up"; p.moving = false; p.face = { x: 0, y: -1 };
      game.nearestIn = null; if (cinema() && cinema().sendPos) cinema().sendPos(true);
    }
    dismount(game) {
      const p = game.player; game.tm = null;
      p.x = this.ax - p.w / 2; p.y = this.ay + TM.deck[1] + TM.deck[3] + 2; p.dirKey = "down"; p.moving = false;
      for (let i = 0; i < 20 && this.room.solids.some((s) => p.overlaps(s)); i++) p.y += 3;
      if (cinema() && cinema().sendPos) cinema().sendPos(true);
    }
    drive(game, dt, inp) {                                        // runs INSTEAD of the normal walking update while the player is on the machine
      const p = game.player, st = game.tm, a = inp.axis();
      p.x = this.ax - p.w / 2; p.y = this.ay - p.h; p.dirKey = "up"; p.moving = false; p.walkDist = 0;   // pinned to the belt: no sliding, no walk cycle
      if (!st.leave) {
        if (inp.wasPressed("escape")) { st.run = false; st.leave = true; }
        else if (inp.wasPressed("e")) { if (!st.run) st.phase = 0; st.run = !st.run; }
        else if (!st.run && st.blend <= 0 && (a.x || a.y)) st.leave = true;     // stopped: any move steps off (while running you cannot walk away)
        if (this.occupiedByPartner() && cinema() && (cinema().self.name || "") > (cinema().remote.label || "")) { st.run = false; st.leave = true; game.showMessage("Your partner got on the treadmill first.", 1800); }
      }
      tmStep(st, dt);
      if (st.leave && st.blend <= 0) { this.dismount(game); return; }
      game.ui.setHint(st.leave ? "" : st.run ? "Press E — stop running  (Esc — step off)" : "Press E — run again  (move or Esc — step off)");
    }
    state(game) { return game.tm ? (game.tm.run ? 2 : 1) : 0; }
  }

  class MainHall extends HallRoom { constructor() { super(HALL); this.isMainHall = true; } entryPos() { return { x: 176 * S - CONFIG.PLAYER_SIZE / 2, y: 232 * S }; } returnFromGaming() { return { x: 306 * S - CONFIG.PLAYER_SIZE / 2, y: 158 * S }; }
    stairsFoot() { return { x: 36 * S - CONFIG.PLAYER_SIZE / 2, y: 137 * S }; } }
  class GamingRoom extends HallRoom {
    constructor() { super(GAME); this.isGaming = true; }
    entryPos() { return { x: 30 * S - CONFIG.PLAYER_SIZE / 2, y: 208 * S - CONFIG.PLAYER_SIZE / 2 }; }
    draw(ctx, cam, game) { return MainHall.prototype.draw.call(this, ctx, cam, game); }   // goes through cinema/room.js's patched draw, so a partner in this room is drawn
  }

  function act(game, spot) {
    const say = (t) => game.ui.popup({ cx: spot.cx, y: spot.y - 30 }, t);
    switch (spot.act) {
      case "gaming": game.enterGaming(); return;
      case "mainhall": game.leaveGaming(); return;
      case "arcade2": if (typeof NeoGeo !== "undefined") NeoGeo.open(game); return;                  // cinema/neogeo.js: Neo Geo game picker + emulator hand-off
      case "arcade1": if (typeof ArcadeShell !== "undefined") ArcadeShell.open(game); else if (typeof LittleJSArcade !== "undefined") LittleJSArcade.open(game); else if (typeof Arcade !== "undefined") Arcade.open(game); return;   // arcade/arcade_screen.js (cabinet screen with the LittleJS Arcade inside); falls back to cinema/littlejs_arcade.js, then cinema/arcade.js
      case "foosball": if (typeof MiniGames !== "undefined") MiniGames.open(game, "foosball"); else say(spot.say || "Cosy."); return;   // minigames/foosball: full-screen pixel foosball
      case "pool": if (typeof MiniGames !== "undefined") MiniGames.open(game, "pool"); else say(spot.say || "Cosy."); return;   // minigames/pool: full-screen 8-ball
      case "sit": game.sitHall(spot.slot); return;
      case "treadmill": if (game.inside.treadmill) game.inside.treadmill.mount(game); return;
      case "piano": if (typeof Piano !== "undefined") Piano.open(game, spot); else say(spot.say || "Cosy."); return;   // cinema/piano.js: sit + a two-octave keyboard
      case "hall_tv": if (typeof Cinema !== "undefined") Cinema.ui.open(); return;   // cinema/room.js: the same "Watch Together" library + co-op panel the Cinema room opens, right here in the Hall
      case "door": case "stairs": case "eat": case "bed": return HomeKit.act(game, spot);
      case "wardrobe": game.openWardrobeUI(); return;
      default: say(spot.say || "Cosy.");
    }
  }

  /* ---------- Game integration (wraps only) ---------- */
  const wrap = (name, fn) => { const o = Game.prototype[name]; Game.prototype[name] = function (...a) { return fn.call(this, o, ...a); }; };

  /* ---------- co-op: the treadmill rides on the existing "pos" presence packet (no new message type, nothing in cinema/*.js changes) ----------
     Installed once, at runtime, when the first frame runs (so it wraps whatever cinema/room.js + cinema/emotes.js are loaded):
       send    - Cinema.sendPos adds  tm: 1 (standing on it) | 2 (running)  to the packet while the player is on the machine
       receive - Cinema.onPos copies it onto Cinema.remote.tm; a partner on the machine is drawn by the treadmill (not twice by the normal avatar pass)
       emotes  - kiss / hug / kneel keys are ignored while on the machine (the same "busy" rule as lying in bed) */
  const hookCoop = () => {
    const cin = cinema(); if (!cin || cin._tmHooked || !cin.sendPos || !cin.onPos) return; cin._tmHooked = true;
    const sp = cin.sendPos, op = cin.onPos;
    cin.sendPos = function (force) {
      const g = window.game, l = this.link, st = g && g.tm ? (g.tm.run ? 2 : 1) : 0, sa = g && g.seated ? g.seated.i + 1 : 0;
      if (!l || !(st || sa) || typeof l.send !== "function") return sp.call(this, force);
      const os = l.send; l.send = function (t, m, ...rest) { if (t === "pos" && m && m.w !== "out") { if (st) m.tm = st; if (sa) m.sa = sa; } return os.call(this, t, m, ...rest); };
      try { return sp.call(this, force); } finally { l.send = os; }
    };
    cin.onPos = function (m) {
      const res = op.call(this, m), r = this.remote;
      if (r) {
        r.tm = m && m.w !== "out" && (m.tm === 1 || m.tm === 2) ? m.tm : 0;
        r.sa = m && m.w !== "out" && Number.isInteger(m.sa) && m.sa > 0 && m.sa < 64 ? m.sa : 0;     // which seat the partner is in (index + 1)
        if (!r._tmPatched) { r._tmPatched = true; const d = r.draw; r.draw = function (c, cm) { if ((this.tm > 0 || this.sa > 0) && !this._tmOwn) return; return d.call(this, c, cm); }; }
      }
      return res;
    };
    const up = Game.prototype.update;
    Game.prototype.update = function (dt) { if (this.tm || this.seated) for (const k of ["k", "h", "u", "g", "j"]) this.input.pressed.delete(k); return up.call(this, dt); };
  };
  wrap("update", function (o, dt) { hookCoop(); return o.call(this, dt); });
  HomeKit.Room = MainHall;                                       // cinema/room.js patches HomeKit.Room.prototype.draw (partner + emotes) — now the hall's
  Object.assign(Game.prototype, {
    enterGaming() { if (this.fade || this.lying) return; this.closeAllPanels(); this.fade = { phase: "out", t: 0, door: "gaming" }; },
    sitHall(i) {
      const room = this.inside, st = room && room.seats && room.seats[i], p = this.player;
      if (!st || this.fade || this.lying || this.tm || this.seated) return;
      const r = typeof Cinema !== "undefined" ? Cinema.remote : null;
      if (r && r.seen && r.sa === i + 1 && r.where === (room.isGaming ? "gaming" : "home")) { this.showMessage("Your partner is sitting there.", 1600); return; }
      this.seated = { i };
      p.x = st.cx - p.w / 2; p.y = st.hipY + CONFIG.SPRITE_H.player * 0.44 - p.h; p.dirKey = "down"; p.moving = false; p.walkDist = 0; p.face = { x: 0, y: 1 };
      this.nearestIn = null; if (r && Cinema.sendPos) Cinema.sendPos(true);
    },
    standHall() {
      const s = this.seated, room = this.inside; if (!s) return; this.seated = null;
      const st = room && room.seats && room.seats[s.i], p = this.player;
      if (st) { p.x = st.cx - p.w / 2; p.y = st.front; p.dirKey = "down"; for (let k = 0; k < 20 && room.solids.some((q) => p.overlaps(q)); k++) p.y += 3; }
      p.moving = false; if (typeof Cinema !== "undefined" && Cinema.sendPos) Cinema.sendPos(true);
    },
    leaveGaming() { if (this.fade) return; this.fade = { phase: "out", t: 0, door: "gamingBack" }; },
    updateHallRoom(dt) {
      const p = this.player, room = this.inside, inp = this.input;
      if (this.lying) {
        const a = inp.axis();
        if (a.x || a.y) this.getUp(); else if (inp.wasPressed("e")) this.sleep();
        this.nearestIn = null; this.ui.setHint(this.lying ? "Press E — sleep until morning" : "");
      } else if (this.seated && room.seats && room.seats[this.seated.i]) {
        p.hurtTimer = 0; p.attackTimer = 0; this.nearestIn = null;
        const a = inp.axis(), st = room.seats[this.seated.i], r = typeof Cinema !== "undefined" ? Cinema.remote : null;
        p.x = st.cx - p.w / 2; p.y = st.hipY + CONFIG.SPRITE_H.player * 0.44 - p.h; p.dirKey = "down"; p.moving = false; p.walkDist = 0;
        if (a.x || a.y || inp.wasPressed("escape")) this.standHall();
        else if (r && r.seen && r.sa === this.seated.i + 1 && r.where === (room.isGaming ? "gaming" : "home") && (Cinema.self.name || "") > (r.label || "")) { this.standHall(); this.showMessage("Your partner sat down first.", 1600); }
        this.ui.setHint(this.seated ? "Move to stand up" : "");
      } else if (this.tm && room.treadmill) {
        p.hurtTimer = 0; p.attackTimer = 0; this.nearestIn = null;
        room.treadmill.drive(this, dt, inp);                     // pinned on the machine: stand / run / step off
      } else {
        p.hurtTimer = 0; p.attackTimer = Math.max(0, p.attackTimer - dt);
        p.update(dt, inp, room.world, room.solids);
        if (room.isMainHall && p.cy > (room.floor.y + room.floor.h + 8) * S && inp.axis().y > 0) { this.leaveHome(); return; }
        let best = null, bd = CONFIG.INTERACT_RANGE;
        for (const o of room.spots) { const d = Math.hypot(o.cx - p.cx, o.cy - p.cy); if (d < bd) { best = o; bd = d; } }
        this.nearestIn = best;
        if (best && inp.wasPressed("e")) best.onInteract(this);
        this.ui.setHint(best ? `Press E — ${best.prompt}` : "");
      }
      if (room.treadmill) room.treadmill.step(this, dt);
      this.homeCam().follow(p, room.world, dt);
      FP.season = this.date.seasonKey;
      this.ui.setHealth(p.hp, p.maxHp); this.ui.setEnergy(this.energy, CONFIG.MAX_ENERGY); this.ui.setClock(this.time, this.date, this.weather); this.ui.setStats(this.coins); this.ui.setCoords(p);
      this.ui.setCan(false, this.water, CONFIG.CAN_MAX);
    },
    renderHallRoom() {
      const ctx = this.ctx, cam = this.homeCam(), room = this.inside;
      ctx.save(); ctx.scale(this.hZoom, this.hZoom);
      room.draw(ctx, cam, this);
      const lights = room.lights.slice(), p = this.player;
      lights.push({ x: p.cx, y: p.cy - 14, r: room.isGaming ? 90 : 120, c: [255, 214, 150], flick: true });
      FP.drawLighting(ctx, cam, room.isGaming ? 12 : Math.max(this.time, 6), room.isGaming ? "sun" : (this.weather === "storm" ? "cloud" : this.weather), lights);
      this.ui.drawPopups(ctx, cam); this.ui.drawFloaters(ctx, cam);
      ctx.restore();
      // the Hall TV's glass, in CSS px — lets cinema/room.js lay the "Watch Together" video over it, same as the dedicated Cinema room's own TV
      if (typeof Cinema !== "undefined") {
        if (room.isMainHall) {
          const gx = TV_GLASS.x * S - cam.x, gy = TV_GLASS.y * S - cam.y, gw = TV_GLASS.w * S, gh = TV_GLASS.h * S;
          const z = this.hZoom, cv = this.canvas.getBoundingClientRect();
          Cinema.hallScreenRect = { x: cv.left + gx * z, y: cv.top + gy * z, w: gw * z, h: gh * z };
        } else if (Cinema.hallScreenRect) Cinema.hallScreenRect = null;   // Gaming Room etc: the Hall TV isn't here, don't show its video
      }
    },
  });
  wrap("updateInside", function (o, dt) {
    if (this.tm && !(this.inside && this.inside.isGaming)) this.tm = null;
    if (this.seated && !(this.inside && this.inside.isHall)) this.seated = null;       // never stay "on the treadmill" after leaving the Gaming Room by any route
    if (typeof Cinema !== "undefined" && Cinema.hallScreenRect && !(this.inside && this.inside.isMainHall)) Cinema.hallScreenRect = null;   // left the Hall entirely (e.g. back to the farm): don't leave the "Watch Together" video floating over nothing
    return this.inside && this.inside.isHall ? this.updateHallRoom(dt) : o.call(this, dt);
  });
  wrap("bedPress", function (o, slot) { if (this.fade) return; return o.call(this, slot); });   // no re-triggering while the night / morning fade is running
  wrap("renderInside", function (o) { return this.inside && this.inside.isHall ? this.renderHallRoom() : o.call(this); });
  wrap("passDoor", function (o, dir) {
    const p = this.player; this.tm = null; this.seated = null;
    if (dir === "in") {
      if (!(this.homeRoom && this.homeRoom.isMainHall)) this.homeRoom = new MainHall();
      const r = o.call(this, dir), e = this.homeRoom.entryPos();
      p.x = e.x; p.y = e.y; p.dirKey = "up"; this.homeCam().follow(p, this.inside.world, 0, true);
      return r;
    }
    if (dir === "gaming") {
      this.gamingRoom = this.gamingRoom || new GamingRoom();
      this.inside = this.gamingRoom; this.lying = null; this.nearest = null; this.nearestIn = null;
      const e = this.gamingRoom.entryPos(); p.x = e.x; p.y = e.y; p.dirKey = "right";
      this.ui.place = "Gaming Room"; this.homeCam().follow(p, this.inside.world, 0, true);
      return;
    }
    if (dir === "gamingBack") {
      this.inside = this.homeRoom; this.nearestIn = null;
      const e = this.homeRoom.returnFromGaming(); p.x = e.x; p.y = e.y; p.dirKey = "left";
      this.ui.place = "Your Home"; this.homeCam().follow(p, this.inside.world, 0, true);
      return;
    }
    return o.call(this, dir);
  });
  wrap("doSleep", function (o, passedOut) {                       // dozing off in the Gaming Room: wake up in the hall's bed like anywhere else in the house
    this.tm = null; this.seated = null;
    if (this.inside && this.inside.isGaming) {
      this.inside = this.homeRoom; const p = this.player, e = this.homeRoom.returnFromGaming(); p.x = e.x; p.y = e.y;
    }
    return o.call(this, passedOut);
  });

  return { HALL, GAME, MainHall, GamingRoom, HallRoom, act };
})();
