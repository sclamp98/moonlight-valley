"use strict";
/* ==========================================================
   Moonlight Valley addition to Classic-Pool-Game (MIT, (c) Chen Shmilovich 2018) - AIM ASSIST
   Shared aim state + the dotted guide line. The guide is not an estimate: it RE-RUNS THE GAME'S OWN UPDATE LOOP (GameWorld.update -> handleCollision for every
   pair, then Ball.update for every ball: velocity 100*power px/s, -2% per 1/100 s, the 90*0.00482*speed push along the line of centres, x0.97, cushions
   x0.95, pockets) on copies of the balls. The game is deterministic, so the shot you see is the shot you get.
   ========================================================== */
var Aim = {
    wheelMode: true,         // true: aim with the on-screen wheel, shoot with the SHOOT button.  false: the classic mouse aim + click to shoot
    guideOn: true,
    angle: 0,                // the aim, in radians (0 = to the right, clockwise positive: canvas y points down)
    shootRequested: false,
    guide: null              // the last prediction drawn (read by the HUD and the tests)
};

var AIM_REF_POWER = 60;      // while no power is set yet the guide previews a firm shot (so you can line up before choosing the strength)
var AIM_MAX_FRAMES = 900;

Aim.simulate = function (world, angle, power, maxFrames) {
    var pol = Game.policy, D = DELTA, balls = world.balls, i, j, f;
    var S = balls.map(function (b) {
        var dead = b.inHole || !b.visible;
        return { ref: b, x: b.position.x, y: b.position.y, vx: b.velocity.x, vy: b.velocity.y, moving: b.moving, inHole: dead, ox: b.origin.x, oy: b.origin.y, path: [{ x: b.position.x, y: b.position.y }] };
    });
    var wi = balls.indexOf(world.whiteBall), W = S[wi], first = null, potted = [];
    W.vx = 100 * Math.cos(angle) * power; W.vy = 100 * Math.sin(angle) * power; W.moving = true;
    var frames = 0;
    for (f = 0; f < (maxFrames || AIM_MAX_FRAMES); f++) {
        frames = f;
        // 1. collisions (GameWorld.handleCollision)
        for (i = 0; i < S.length; i++) for (j = i + 1; j < S.length; j++) {
            var a = S[i], c = S[j];
            if (a.inHole || c.inHole) continue;
            if (!a.moving && !c.moving) continue;
            var ax = a.x + a.vx * D, ay = a.y + a.vy * D, cx = c.x + c.vx * D, cy = c.y + c.vy * D;
            var dx = ax - cx, dy = ay - cy;
            if (Math.sqrt(dx * dx + dy * dy) < BALL_SIZE) {
                var power2 = ((Math.abs(a.vx) + Math.abs(a.vy)) + (Math.abs(c.vx) + Math.abs(c.vy))) * 0.00482;
                var rot = Math.atan2(a.y - c.y, a.x - c.x);
                if (!first && (a === W || c === W)) {
                    var o = a === W ? c : a;
                    first = { frame: f, ghost: { x: W.x, y: W.y }, other: o, whiteIdx: W.path.length - 1 };
                }
                a.moving = true; c.moving = true;
                c.vx += 90 * Math.cos(rot + Math.PI) * power2; c.vy += 90 * Math.sin(rot + Math.PI) * power2; c.vx *= 0.97; c.vy *= 0.97;
                a.vx += 90 * Math.cos(rot) * power2;           a.vy += 90 * Math.sin(rot) * power2;           a.vx *= 0.97; a.vy *= 0.97;
            }
        }
        // 2. every ball moves (Ball.update -> updatePosition, then friction)
        var any = false;
        for (i = 0; i < S.length; i++) {
            var b = S[i];
            if (b.moving && !b.inHole) {
                var nx = b.x + b.vx * D, ny = b.y + b.vy * D, np = { x: nx, y: ny };
                if (pol.isInsideHole(np)) {
                    b.x = nx; b.y = ny; b.inHole = true; potted.push({ s: b, pos: { x: nx, y: ny } }); b.path.push({ x: nx, y: ny });
                } else {
                    var org = { x: b.ox, y: b.oy }, hit = false;
                    if (pol.isXOutsideLeftBorder(np, org)) { b.vx = -b.vx; b.x = pol.leftBorderX + b.ox; hit = true; }
                    else if (pol.isXOutsideRightBorder(np, org)) { b.vx = -b.vx; b.x = pol.rightBorderX - b.ox; hit = true; }
                    if (pol.isYOutsideTopBorder(np, org)) { b.vy = -b.vy; b.y = pol.topBorderY + b.oy; hit = true; }
                    else if (pol.isYOutsideBottomBorder(np, org)) { b.vy = -b.vy; b.y = pol.bottomBorderY - b.oy; hit = true; }
                    if (hit) { b.vx *= 0.95; b.vy *= 0.95; } else { b.x = nx; b.y = ny; }
                    b.path.push({ x: b.x, y: b.y });
                }
            }
            b.vx *= 0.98; b.vy *= 0.98;
            if (b.moving && Math.abs(b.vx) < 1 && Math.abs(b.vy) < 1) { b.moving = false; b.vx = 0; b.vy = 0; }
            if (b.moving && !b.inHole) any = true;
        }
        if (!any) break;
    }
    return { S: S, W: W, first: first, potted: potted, frames: frames, wi: wi };
};

Aim._take = function (path, from, maxLen) {                    // the part of a path that starts at index `from`, cut after maxLen px
    var out = [], len = 0, i;
    if (from >= path.length) return { pts: out, len: 0, full: true };
    out.push(path[from]);
    for (i = from + 1; i < path.length; i++) {
        len += Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y);
        out.push(path[i]);
        if (len >= maxLen) break;
    }
    return { pts: out, len: Math.min(len, maxLen), full: i >= path.length };
};
Aim._len = function (pts) { var l = 0; for (var i = 1; i < pts.length; i++) l += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y); return l; };

/* what will happen if the white ball is hit at `angle` with `power` (power 0 = not chosen yet: previewed with a firm shot) */
Aim.predict = function (world, angle, power) {
    var preview = !(power > 0), sim = Aim.simulate(world, angle, preview ? AIM_REF_POWER : power);
    var g = { angle: angle, power: power, preview: preview, sim: sim, cue: null, object: null, after: null, ghost: null, contact: null, hitBall: null, pottedBalls: [], scratch: false };
    var W = sim.W, fst = sim.first;
    if (fst) {
        var o = fst.other;
        g.cue = { pts: W.path.slice(0, fst.whiteIdx + 1) };
        g.ghost = fst.ghost; g.hitBall = o.ref;
        var ox = o.path[0].x, oy = o.path[0].y, dx = ox - fst.ghost.x, dy = oy - fst.ghost.y, dl = Math.hypot(dx, dy) || 1;
        g.n = { x: dx / dl, y: dy / dl };
        g.contact = { x: ox - g.n.x * (BALL_SIZE / 2), y: oy - g.n.y * (BALL_SIZE / 2) };
        g.object = Aim._take(o.path, 0, 520);
        g.after = Aim._take(W.path, fst.whiteIdx + 1, 420);
    } else {
        g.cue = { pts: W.path, open: true };                      // missed everything: the whole run of the white ball
    }
    sim.potted.forEach(function (p) { if (p.s === W) { g.scratch = true; g.scratchPos = p.pos; } else g.pottedBalls.push({ ref: p.s.ref, pos: p.pos }); });
    return g;
};

/* ---------------- drawing ---------------- */
Aim._dots = function (ctx, pts, color, radius, spacing, fadeFrom, fadeLen) {
    var carry = 0, total = 0, i, a, b, seg, dx, dy, t, x, y, al;
    ctx.fillStyle = color;
    for (i = 0; i + 1 < pts.length; i++) {
        a = pts[i]; b = pts[i + 1]; dx = b.x - a.x; dy = b.y - a.y; seg = Math.hypot(dx, dy);
        t = carry;
        while (t < seg) {
            x = a.x + dx * (t / seg); y = a.y + dy * (t / seg);
            al = fadeLen ? Math.max(0.12, Math.min(1, 1 - (total + t - fadeFrom) / fadeLen)) : 1;
            ctx.globalAlpha = al; ctx.beginPath(); ctx.arc(x, y, radius, 0, Math.PI * 2); ctx.fill();
            t += spacing;
        }
        carry = t - seg; total += seg;
    }
    ctx.globalAlpha = 1;
};

Aim.myTurn = function () {
    var w = Game.gameWorld, p = Game.policy;
    return !!(w && p && !GAME_STOPPED && w.stick.visible && !p.turnPlayed && !p.foul && !w.ballsMoving() && !(AI_ON && p.turn === AI_PLAYER_NUM));
};

Aim.draw = function (world) {
    if (!Aim.guideOn || !Aim.myTurn()) { Aim.guide = null; return; }
    var st = world.stick, g = Aim.predict(world, st.rotation, st.power);
    Aim.guide = g;
    var ctx = Canvas2D._canvasContext, sc = Canvas2D.scale, pulse = 0.55 + 0.45 * Math.sin(Date.now() / 220), L;
    ctx.save(); ctx.scale(sc.x, sc.y);
    // 1. where the white ball goes until it touches something (dots fade out where it would run out of speed)
    L = Aim._len(g.cue.pts);
    Aim._dots(ctx, g.cue.pts, "#ffffff", 3.4, 17, g.cue.open ? Math.max(0, L - 220) : 0, g.cue.open ? 220 : 0);
    // 2. the ghost ball = the white ball at the moment of contact, and the spot it strikes on the other ball
    if (g.ghost) {
        ctx.lineWidth = 2.4; ctx.strokeStyle = "rgba(255,255,255,0.95)"; ctx.beginPath(); ctx.arc(g.ghost.x, g.ghost.y, BALL_SIZE / 2, 0, Math.PI * 2); ctx.stroke();
        ctx.fillStyle = "#ff9a1f"; ctx.strokeStyle = "#3b1d00"; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(g.contact.x, g.contact.y, 5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        // 3. where the ball you hit goes (orange), and where the white ball goes afterwards (blue)
        if (g.object && g.object.pts.length > 1) Aim._dots(ctx, g.object.pts, "#ffb02e", 3.4, 15, Math.max(0, g.object.len - 140), 140);
        if (g.after && g.after.pts.length > 1) Aim._dots(ctx, g.after.pts, "#7fd3ff", 2.6, 15, Math.max(0, g.after.len - 110), 110);
    }
    // 4. a pocket that will take a ball lights up green; the white ball in a pocket (a scratch) lights up red
    g.pottedBalls.forEach(function (p) { ctx.strokeStyle = "rgba(80,255,120," + pulse.toFixed(2) + ")"; ctx.lineWidth = 5; ctx.beginPath(); ctx.arc(p.pos.x, p.pos.y, HOLE_RADIUS * 0.9, 0, Math.PI * 2); ctx.stroke(); });
    if (g.scratch) { ctx.strokeStyle = "rgba(255,70,70," + pulse.toFixed(2) + ")"; ctx.lineWidth = 5; ctx.beginPath(); ctx.arc(g.scratchPos.x, g.scratchPos.y, HOLE_RADIUS * 0.9, 0, Math.PI * 2); ctx.stroke(); }
    ctx.restore();
};
