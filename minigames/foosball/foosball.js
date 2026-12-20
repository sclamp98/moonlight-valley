"use strict";
/* ==========================================================
   Moonlight Valley - PIXEL FOOSBALL (original code, no third-party assets; everything is drawn here).
   Inspired by the "pixelfoosball" Unity game's rules: every figure of your team slides up and down together, a DASH button gives a burst of speed
   (and a harder kick) with a cooldown, 1 player vs the computer or 2 players on one keyboard / screen, first to the goal limit or the most goals when time is up.
     Player 1: W / S + Space      Player 2: Arrow Up / Arrow Down + Enter      Esc: menu / exit      M: sound
   ========================================================== */
var Foosball = (function () {
    var W = 480, H = 270, FX = 40, FY = 44, FW = 400, FH = 200, CY = FY + FH / 2, GOAL_HALF = 34;
    var FIG_R = 7, BALL_R = 4, MAX_BALL = 340, ROD_SPEED = 118, DASH_SPEED = 215, DASH_TIME = 0.35, DASH_COOLDOWN = 1.3;
    var TEAM_COL = [["#2f6fd6", "#9cc3ff", "#173b78"], ["#d6392f", "#ff9c94", "#781d17"]];        // body, light, dark
    var DIFF = [{ name: "EASY", speed: 82, react: 0.24, err: 30, dash: 0.15 }, { name: "NORMAL", speed: 118, react: 0.13, err: 13, dash: 0.45 }, { name: "HARD", speed: 170, react: 0.05, err: 4, dash: 0.9 }];
    var GOALS = [5, 7, 10], TIMES = [120, 180, 300];

    var cv, ctx, state = "menu", menu = { mode: 0, diff: 1, goals: 1, time: 1, row: 0 }, keys = {}, touchKeys = {}, rngSeed = 1;
    var game = null, audio = null, muted = false, lastT = 0, running = false, shake = 0, flash = "", flashT = 0;

    function rnd() { rngSeed = (rngSeed * 1664525 + 1013904223) >>> 0; return rngSeed / 4294967296; }
    function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

    /* ---------------- sound (tiny WebAudio blips, created on the first key / tap) ---------------- */
    function beep(f, d, type, vol, slide) {
        if (muted) return;
        try {
            if (!audio) audio = new (window.AudioContext || window.webkitAudioContext)();
            var o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime;
            o.type = type || "square"; o.frequency.setValueAtTime(f, t); if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, f * slide), t + d);
            g.gain.setValueAtTime(vol || 0.05, t); g.gain.exponentialRampToValueAtTime(0.0001, t + d);
            o.connect(g); g.connect(audio.destination); o.start(t); o.stop(t + d + 0.02);
        } catch (e) { /* no audio available */ }
    }
    var sfx = { kick: function (p) { beep(180 + p * 160, 0.07, "square", 0.05, 0.6); }, wall: function () { beep(110, 0.05, "triangle", 0.05); },
                goal: function () { beep(523, 0.15, "square", 0.06); setTimeout(function () { beep(659, 0.15, "square", 0.06); }, 140); setTimeout(function () { beep(784, 0.35, "square", 0.06); }, 280); },
                whistle: function () { beep(1500, 0.25, "sine", 0.05, 1.15); }, dash: function () { beep(300, 0.12, "sawtooth", 0.03, 2.2); }, menu: function () { beep(420, 0.05, "square", 0.04); } };

    /* ---------------- the game ---------------- */
    function makeTeam(side, human) {
        var rods = [{ x: 26, n: 1, sp: 0 }, { x: 88, n: 2, sp: 66 }, { x: 160, n: 3, sp: 52 }].map(function (r) {
            return { x: side === 0 ? FX + r.x : FX + FW - r.x, n: r.n, sp: r.sp };
        });
        return { side: side, dir: side === 0 ? 1 : -1, human: human, rods: rods, oy: 0, vy: 0, dashT: 0, dashCd: 0, aiT: 0, aiTarget: 0, aiErr: 0, kickFlash: 0 };
    }
    function rodLimit(r) { return FH / 2 - FIG_R - 3 - (r.n - 1) * r.sp / 2; }
    function figures(team) {
        var out = [];
        team.rods.forEach(function (r, ri) {
            var lim = rodLimit(r), off = clamp(team.oy, -lim, lim);
            for (var i = 0; i < r.n; i++) out.push({ x: r.x, y: CY + off + (i - (r.n - 1) / 2) * r.sp, rod: ri, team: team.side });
        });
        return out;
    }
    function newGame(opts) {
        return { mode: opts.mode, diff: DIFF[opts.diff], goalLimit: GOALS[opts.goals], timeLeft: TIMES[opts.time], score: [0, 0], overtime: false,
                 teams: [makeTeam(0, true), makeTeam(1, opts.mode === 1)], ball: { x: FX + FW / 2, y: CY, vx: 0, vy: 0 }, phase: "ready", phaseT: 1.1, winner: -1, stuck: 0, trail: [] };
    }
    function serve(g, towards) {
        g.ball.x = FX + FW / 2; g.ball.y = CY + (rnd() - 0.5) * 60;
        var a = (rnd() - 0.5) * 0.7; g.ball.vx = Math.cos(a) * 90 * towards; g.ball.vy = Math.sin(a) * 90; g.stuck = 0; g.trail = [];
    }

    function inputFor(team) {                                           // -1 / 0 / 1 and dash
        var p = team.side;
        var up = keys[p === 0 ? "w" : "arrowup"] || touchKeys[p === 0 ? "p1up" : "p2up"], dn = keys[p === 0 ? "s" : "arrowdown"] || touchKeys[p === 0 ? "p1dn" : "p2dn"];
        var dash = keys[p === 0 ? " " : "enter"] || touchKeys[p === 0 ? "p1dash" : "p2dash"];
        return { dy: (dn ? 1 : 0) - (up ? 1 : 0), dash: !!dash };
    }

    function aiControl(g, team, dt) {                                  // returns {dy, dash}
        var d = g.diff, b = g.ball;
        team.aiT -= dt;
        if (team.aiT <= 0) {
            team.aiT = d.react; team.aiErr = (rnd() - 0.5) * 2 * d.err;
            // the rod the ball is about to meet: the nearest rod that the ball has not passed yet (else the keeper)
            var best = null, bestDx = 1e9;
            team.rods.forEach(function (r) { var dx = (r.x - b.x) * team.dir * -1; if (dx > -6 && dx < bestDx) { bestDx = dx; best = r; } });
            if (!best) best = team.rods[0];
            var lead = clamp(b.vy * d.react * 2, -40, 40), want = b.y + lead + team.aiErr, bestOy = 0, bestDiff = 1e9, lim = rodLimit(best);
            for (var i = 0; i < best.n; i++) {
                var fy = (i - (best.n - 1) / 2) * best.sp, oy = clamp(want - CY - fy, -lim, lim);
                if (Math.abs(oy - team.oy) < bestDiff) { bestDiff = Math.abs(oy - team.oy); bestOy = oy; }
            }
            team.aiTarget = bestOy; team.aiRod = best;
        }
        var err = team.aiTarget - team.oy, dy = Math.abs(err) < 3 ? 0 : (err > 0 ? 1 : -1);
        var r = team.aiRod, near = r && Math.abs(b.x - r.x) < 26 && Math.abs(err) < 14;
        var dash = false;
        if (Math.abs(err) > 40 && team.dashCd <= 0 && rnd() < d.dash * dt * 2.5) dash = true;               // sprint to catch up
        if (near && team.dashCd <= 0 && rnd() < d.dash * dt * 4) dash = true;                              // strike
        return { dy: dy, dash: dash };
    }

    function moveTeam(g, team, ctrl, dt, speedCap) {
        if (ctrl.dash && team.dashCd <= 0 && team.dashT <= 0) { team.dashT = DASH_TIME; team.dashCd = DASH_COOLDOWN; sfx.dash(); }
        team.dashT = Math.max(0, team.dashT - dt); team.dashCd = Math.max(0, team.dashCd - dt); team.kickFlash = Math.max(0, team.kickFlash - dt);
        var sp = (team.dashT > 0 ? DASH_SPEED : ROD_SPEED); if (speedCap) sp = Math.min(sp, speedCap * (team.dashT > 0 ? 1.7 : 1));
        var target = team.oy + ctrl.dy * sp * dt, prev = team.oy;
        var lim = rodLimit(team.rods[0]);                                // the goalkeeper has the widest range: everyone else is clamped by their own limit
        team.oy = clamp(target, -lim, lim); team.vy = (team.oy - prev) / dt;
    }

    function step(g, dt) {
        if (g.phase === "over") return;
        flashT = Math.max(0, flashT - dt); shake = Math.max(0, shake - dt * 3);
        g.teams.forEach(function (t) { var c = t.human ? inputFor(t) : aiControl(g, t, dt); moveTeam(g, t, c, dt, t.human ? 0 : g.diff.speed); });
        if (g.phase === "ready") { g.phaseT -= dt; if (g.phaseT <= 0) { g.phase = "play"; serve(g, g.serveTo || (rnd() < 0.5 ? 1 : -1)); sfx.whistle(); } return; }
        if (g.phase === "goal") { g.phaseT -= dt; if (g.phaseT <= 0) { g.phase = "ready"; g.phaseT = 1.0; g.ball.x = FX + FW / 2; g.ball.y = CY; g.ball.vx = g.ball.vy = 0; } return; }
        if (!g.overtime) { g.timeLeft -= dt; if (g.timeLeft <= 0) { g.timeLeft = 0; if (g.score[0] === g.score[1]) { g.overtime = true; showFlash("GOLDEN GOAL!"); } else return finish(g); } }
        // ball: 4 sub-steps so even a fast ball can never tunnel through a figure
        var N = 4, h = dt / N, b = g.ball, figs = [].concat(figures(g.teams[0]), figures(g.teams[1]));
        for (var s = 0; s < N; s++) {
            b.x += b.vx * h; b.y += b.vy * h;
            var drag = Math.pow(0.86, h); b.vx *= drag; b.vy *= drag;                                   // gentle friction (0.86 per second)
            if (b.y < FY + BALL_R) { b.y = FY + BALL_R; b.vy = Math.abs(b.vy) * 0.9; wallSnd(b); }
            if (b.y > FY + FH - BALL_R) { b.y = FY + FH - BALL_R; b.vy = -Math.abs(b.vy) * 0.9; wallSnd(b); }
            var inMouth = Math.abs(b.y - CY) < GOAL_HALF - 1;
            if (b.x < FX + BALL_R && !inMouth) { b.x = FX + BALL_R; b.vx = Math.abs(b.vx) * 0.9; wallSnd(b); }
            if (b.x > FX + FW - BALL_R && !inMouth) { b.x = FX + FW - BALL_R; b.vx = -Math.abs(b.vx) * 0.9; wallSnd(b); }
            if (b.x < FX - 6) return goal(g, 1);
            if (b.x > FX + FW + 6) return goal(g, 0);
            for (var i = 0; i < figs.length; i++) {
                var f = figs[i], dx = b.x - f.x, dy = b.y - f.y, d2 = dx * dx + dy * dy, R = FIG_R + BALL_R;
                if (d2 < R * R) {
                    var d = Math.sqrt(d2) || 0.001, nx = dx / d, ny = dy / d, team = g.teams[f.team];
                    b.x = f.x + nx * R; b.y = f.y + ny * R;
                    var rvx = b.vx, rvy = b.vy - team.vy, vn = rvx * nx + rvy * ny;
                    if (vn < 0) { b.vx -= 1.85 * vn * nx; b.vy -= 1.85 * vn * ny; }
                    var kick = 55 + (team.dashT > 0 ? 95 : 0);                                           // a dash makes the strike much harder
                    b.vx += team.dir * kick * (0.5 + 0.5 * Math.abs(nx) * (nx * team.dir < 0 ? 0 : 1)); b.vy += team.vy * 0.45;
                    team.kickFlash = 0.12; sfx.kick(Math.min(1, Math.hypot(b.vx, b.vy) / MAX_BALL));
                }
            }
            var sp = Math.hypot(b.vx, b.vy); if (sp > MAX_BALL) { b.vx *= MAX_BALL / sp; b.vy *= MAX_BALL / sp; }
        }
        if (Math.hypot(b.vx, b.vy) < 9) { g.stuck += dt; if (g.stuck > 2.2) { g.stuck = 0; b.vx += (rnd() - 0.5) * 120; b.vy += (rnd() - 0.5) * 120; } } else g.stuck = 0;
        g.trail.push({ x: b.x, y: b.y }); if (g.trail.length > 7) g.trail.shift();
    }
    var wallT = 0; function wallSnd(b) { var now = performance.now(); if (now - wallT > 70 && Math.hypot(b.vx, b.vy) > 60) { wallT = now; sfx.wall(); } }

    function goal(g, scorer) {
        g.score[scorer]++; g.phase = "goal"; g.phaseT = 1.5; g.serveTo = scorer === 0 ? 1 : -1;     // the team that conceded gets the ball
        g.ball.vx = g.ball.vy = 0; shake = 0.4; showFlash(scorer === 0 ? "GOAL! BLUE" : "GOAL! RED"); sfx.goal();
        if (g.score[scorer] >= g.goalLimit || g.overtime) finish(g);
    }
    function finish(g) { g.phase = "over"; g.winner = g.score[0] > g.score[1] ? 0 : (g.score[1] > g.score[0] ? 1 : -1); state = "over"; sfx.whistle(); }
    function showFlash(t) { flash = t; flashT = 1.4; }

    /* ---------------- drawing (480x270, scaled up by the browser with hard pixels) ---------------- */
    function rect(x, y, w, h, c) { ctx.fillStyle = c; ctx.fillRect(Math.round(x), Math.round(y), w, h); }
    function text(t, x, y, size, color, align) { ctx.font = "bold " + size + "px 'Courier New', monospace"; ctx.textAlign = align || "left"; ctx.fillStyle = "#000"; ctx.fillText(t, Math.round(x) + 1, Math.round(y) + 1); ctx.fillStyle = color; ctx.fillText(t, Math.round(x), Math.round(y)); }
    function figure(x, y, side, kicking) {
        var c = TEAM_COL[side], dir = side === 0 ? 1 : -1;
        rect(x - 4, y + 7, 8, 2, "rgba(0,0,0,.3)");
        rect(x - 3, y + 2, 2, 5, "#2a2a2a"); rect(x + 1, y + 2, 2, 5, "#2a2a2a");
        rect(x - 4, y - 4, 8, 7, c[0]); rect(x - 4, y - 4, 8, 2, c[1]); rect(x - 4, y + 1, 8, 2, c[2]);
        rect(x - 3, y - 8, 6, 5, "#f1c9a0"); rect(x - 3, y - 8, 6, 2, "#4a2f1a");
        rect(x - 1 + dir * 2, y - 6, 1, 1, "#111");
        if (kicking) rect(x + dir * 4, y + 3, 3, 2, "#2a2a2a");
    }
    function drawTable() {
        rect(0, 0, W, H, "#14100d");
        for (var i = 0; i < 12; i++) rect(0, i * 24, W, 1, "#1b1511");
        rect(FX - 14, FY - 14, FW + 28, FH + 28, "#3a2412"); rect(FX - 12, FY - 12, FW + 24, FH + 24, "#6b4423"); rect(FX - 10, FY - 10, FW + 20, FH + 20, "#8a5a2e");
        for (var y = 0; y < FH; y += 20) rect(FX, FY + y, FW, 20, (y / 20) % 2 ? "#2f8a3d" : "#35963f");
        rect(FX + FW / 2 - 1, FY, 2, FH, "rgba(255,255,255,.45)");
        ctx.strokeStyle = "rgba(255,255,255,.45)"; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(FX + FW / 2, CY, 30, 0, 6.2832); ctx.stroke();
        [0, 1].forEach(function (s) { var gx = s === 0 ? FX : FX + FW - 46; ctx.strokeRect(gx + 0.5, CY - 52 + 0.5, 46, 104); });
        rect(FX - 10, CY - GOAL_HALF, 10, GOAL_HALF * 2, "#0d0a08"); rect(FX + FW, CY - GOAL_HALF, 10, GOAL_HALF * 2, "#0d0a08");
        rect(FX - 10, CY - GOAL_HALF, 10, 2, "#e8e8e8"); rect(FX - 10, CY + GOAL_HALF - 2, 10, 2, "#e8e8e8"); rect(FX + FW, CY - GOAL_HALF, 10, 2, "#e8e8e8"); rect(FX + FW, CY + GOAL_HALF - 2, 10, 2, "#e8e8e8");
    }
    function drawGame(g) {
        var ox = shake > 0 ? (rnd() - 0.5) * 6 * shake : 0, oy = shake > 0 ? (rnd() - 0.5) * 6 * shake : 0;
        ctx.save(); ctx.translate(Math.round(ox), Math.round(oy));
        drawTable();
        g.teams.forEach(function (t) {
            t.rods.forEach(function (r) { rect(r.x - 1, FY - 8, 2, FH + 16, "#b9bcc2"); rect(r.x, FY - 8, 1, FH + 16, "#8d9097"); rect(r.x - 3, FY - 13 + (t.side === 0 ? 0 : FH + 20), 6, 5, TEAM_COL[t.side][0]); });
        });
        var b = g.ball; g.trail.forEach(function (p, i) { ctx.fillStyle = "rgba(255,255,255," + (0.04 + i * 0.03).toFixed(2) + ")"; ctx.fillRect(Math.round(p.x - 2), Math.round(p.y - 2), 4, 4); });
        g.teams.forEach(function (t) { figures(t).forEach(function (f) { figure(f.x, f.y, t.side, t.kickFlash > 0 && Math.abs(f.x - b.x) < 16); }); });
        rect(b.x - 3, b.y + 3, 6, 2, "rgba(0,0,0,.3)"); rect(b.x - BALL_R, b.y - BALL_R, 8, 8, "#fafafa"); rect(b.x - 2, b.y - 2, 2, 2, "#cfd3d8"); rect(b.x + 1, b.y + 1, 2, 2, "#9aa0a8");
        ctx.restore();
        rect(W / 2 - 60, 2, 120, 33, "#2b1a0c"); rect(W / 2 - 58, 4, 116, 29, "#0e0907");
        text(String(g.score[0]), W / 2 - 34, 22, 20, "#6fa8ff", "center"); text(":", W / 2, 21, 18, "#fff", "center"); text(String(g.score[1]), W / 2 + 34, 22, 20, "#ff8a80", "center");
        var tl = g.overtime ? "GOLDEN GOAL" : Math.floor(g.timeLeft / 60) + ":" + ("0" + Math.floor(g.timeLeft % 60)).slice(-2);
        text(tl, W / 2, 31, 8, "#f5d98b", "center");
        text("BLUE" + (g.mode === 0 ? "" : " P1"), 22, 22, 11, "#6fa8ff"); text((g.mode === 0 ? "CPU " + g.diff.name : "RED P2"), W - 22, 22, 11, "#ff8a80", "right");
        text("first to " + g.goalLimit, W - 22, 33, 8, "#b8a98a", "right");
        g.teams.forEach(function (t) { var w = 50, x = t.side === 0 ? 22 : W - 22 - w, f = 1 - t.dashCd / DASH_COOLDOWN; rect(x, 258, w, 5, "#2b1a0c"); rect(x, 258, Math.round(w * clamp(f, 0, 1)), 5, f >= 1 ? "#ffd36b" : "#8a6a30"); text("DASH", x + (t.side === 0 ? 0 : w), 256, 7, "#b8a98a", t.side === 0 ? "left" : "right"); });
        if (g.phase === "ready") text("GET READY", W / 2, CY + 4, 20, "#fff", "center");
        if (flashT > 0) text(flash, W / 2, CY - 6, 26, "#ffd36b", "center");
        if (g.phase === "play" || g.phase === "ready") text("W/S + SPACE   |   " + (g.mode ? "UP/DOWN + ENTER" : "CPU"), W / 2, 266, 7, "#7a6c52", "center");
    }
    function drawMenu() {
        var g0 = menu; drawTable();
        rect(60, 20, 360, 232, "rgba(20,12,6,.88)"); rect(62, 22, 356, 228, "rgba(70,44,22,.55)");
        text("PIXEL FOOSBALL", W / 2, 54, 26, "#ffd36b", "center");
        var rows = [["MODE", ["1 PLAYER vs CPU", "2 PLAYERS"][g0.mode]], ["DIFFICULTY", DIFF[g0.diff].name], ["GOALS TO WIN", String(GOALS[g0.goals])], ["TIME", Math.floor(TIMES[g0.time] / 60) + ":00"], ["", "START"]];
        rows.forEach(function (r, i) {
            var y = 92 + i * 30, sel = g0.row === i;
            if (sel) rect(76, y - 15, 328, 24, "rgba(255,211,107,.22)");
            if (i < 4) { text(r[0], 92, y, 13, sel ? "#ffd36b" : "#d8c9a6"); text("< " + r[1] + " >", 388, y, 13, sel ? "#fff" : "#cbbd9c", "right"); }
            else text("START  \u25B6", W / 2, y + 4, 18, sel ? "#9dffb0" : "#78c98a", "center");
            r.hit = { x: 76, y: y - 15, w: 328, h: 24 };
        });
        menu.hits = rows.map(function (r) { return r.hit; });
        text("W/S or arrows to choose  -  Enter to start  -  Esc to leave", W / 2, 232, 9, "#a89878", "center");
        text("1P: W / S + SPACE (dash)    2P: red uses UP / DOWN + ENTER", W / 2, 244, 8, "#7a6c52", "center");
    }
    function drawOver(g) {
        drawGame(g); rect(90, 78, 300, 112, "rgba(10,6,3,.9)"); rect(92, 80, 296, 108, "rgba(70,44,22,.6)");
        var w = g.winner; text(w < 0 ? "DRAW" : (w === 0 ? (g.mode === 0 ? "YOU WIN!" : "BLUE WINS!") : (g.mode === 0 ? "CPU WINS" : "RED WINS!")), W / 2, 114, 26, w === 1 ? "#ff8a80" : "#9dffb0", "center");
        text(g.score[0] + "  :  " + g.score[1], W / 2, 146, 22, "#fff", "center");
        text("Enter = rematch    Esc = menu", W / 2, 174, 10, "#d8c9a6", "center");
    }

    /* ---------------- loop + input ---------------- */
    function frame(t) {
        requestAnimationFrame(frame);
        var dt = Math.min(0.05, (t - lastT) / 1000 || 0.016); lastT = t;
        if (state === "menu") drawMenu();
        // Moonlight Valley addition: on the GUEST side of a networked match, this device never runs its own
        // physics (host-authoritative - see cinema/foosball_net.js) - it only draws whatever `game` snapshot
        // was just written into it from the network, so two independent real-time loops can't drift apart.
        else if (state === "play") { if (!window.__mvFoosballRenderOnly) step(game, dt); drawGame(game); }
        else if (state === "over") { drawOver(game); }
        else if (state === "paused") { drawGame(game); rect(150, 100, 180, 60, "rgba(10,6,3,.9)"); text("PAUSED", W / 2, 128, 20, "#ffd36b", "center"); text("Esc = resume   Q = menu", W / 2, 148, 9, "#d8c9a6", "center"); }
    }
    function start() { game = newGame(menu); state = "play"; showFlash("KICK OFF"); sfx.whistle(); updateTouch(); }
    function updateTouch() { var two = state !== "menu" && game && game.mode === 1; ["p2up", "p2dn", "p2dash"].forEach(function (k) { var b = document.querySelector('[data-k="' + k + '"]'); if (b) b.style.display = two ? "" : "none"; }); }
    function menuChange(d) {
        var m = menu, row = m.row; sfx.menu();
        if (row === 0) m.mode = (m.mode + d + 2) % 2; else if (row === 1) m.diff = (m.diff + d + 3) % 3; else if (row === 2) m.goals = (m.goals + d + 3) % 3; else if (row === 3) m.time = (m.time + d + 3) % 3;
    }
    function leave() { if (window.parent !== window) window.parent.postMessage({ type: "mv-exit" }, "*"); }
    function onKey(e, down) {
        var k = e.key.toLowerCase(); keys[k] = down;
        if (["arrowup", "arrowdown", "arrowleft", "arrowright", " ", "enter"].indexOf(k) >= 0) e.preventDefault();
        if (!down) return;
        if (k === "m") { muted = !muted; return; }
        if (state === "menu") {
            if (k === "arrowup" || k === "w") { menu.row = (menu.row + 4) % 5; sfx.menu(); }
            else if (k === "arrowdown" || k === "s") { menu.row = (menu.row + 1) % 5; sfx.menu(); }
            else if (k === "arrowleft" || k === "a") menuChange(-1); else if (k === "arrowright" || k === "d") menuChange(1);
            else if (k === "enter" || k === " ") { if (menu.row === 4) start(); else menuChange(1); }
            else if (k === "escape") leave();
        } else if (state === "play") { if (k === "escape") state = "paused"; }
        else if (state === "paused") { if (k === "escape") state = "play"; else if (k === "q") { state = "menu"; updateTouch(); } }
        else if (state === "over") { if (k === "enter" || k === " ") start(); else if (k === "escape") { state = "menu"; updateTouch(); } }
    }
    function toGame(e) { var r = cv.getBoundingClientRect(); return { x: (e.clientX - r.left) / r.width * W, y: (e.clientY - r.top) / r.height * H }; }
    function onClick(e) {
        if (state === "over") { start(); return; }
        if (state !== "menu" || !menu.hits) return;
        var p = toGame(e);
        for (var i = 0; i < menu.hits.length; i++) { var h = menu.hits[i]; if (h && p.x >= h.x && p.x <= h.x + h.w && p.y >= h.y && p.y <= h.y + h.h) { menu.row = i; if (i === 4) start(); else menuChange(p.x < W / 2 ? -1 : 1); return; } }
    }

    function init() {
        cv = document.getElementById("c"); ctx = cv.getContext("2d");
        if (matchMedia("(pointer: coarse)").matches) document.body.classList.add("coarse");
        window.addEventListener("keydown", function (e) { onKey(e, true); }); window.addEventListener("keyup", function (e) { onKey(e, false); });
        window.addEventListener("blur", function () { keys = {}; });
        cv.addEventListener("pointerdown", onClick);
        document.getElementById("exit").addEventListener("click", leave);
        document.querySelectorAll("#touch button").forEach(function (b) {
            var k = b.dataset.k, on = function (e) { e.preventDefault(); touchKeys[k] = true; b.classList.add("on"); }, off = function () { touchKeys[k] = false; b.classList.remove("on"); };
            b.addEventListener("pointerdown", on); ["pointerup", "pointercancel", "pointerleave"].forEach(function (t) { b.addEventListener(t, off); });
        });
        updateTouch(); running = true; requestAnimationFrame(frame);
    }
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
    // exposed for the automated tests
    return { newGame: newGame, step: step, figures: figures, serve: serve, DIFF: DIFF, consts: { W: W, H: H, FX: FX, FY: FY, FW: FW, FH: FH, CY: CY, GOAL_HALF: GOAL_HALF, FIG_R: FIG_R, BALL_R: BALL_R },
             get game() { return game; }, set game(v) { game = v; }, get state() { return state; }, set state(v) { state = v; }, menu: menu, keys: keys, touchKeys: touchKeys, start: start, seed: function (s) { rngSeed = s; } };
})();
