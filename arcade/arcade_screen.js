"use strict";
/* ==========================================================
   Moonlight Valley - ARCADE CABINET SCREEN.
   Opens the cabinet picture full screen; the white CRT window of the photo is transparent (arcade_frame.webp), and everything happens behind it:
   first a GAME LIST with an icon for each game, then the game you pick is played in that same screen.
   Games here: Whack-a-Mole, Memory Lights, How Fast?   (add one with ArcadeShell.register({...}) - see the GAMES array below)
   Keys: arrows + Enter to choose, Esc = back (list) / close (cabinet).  Mouse and touch work everywhere.  Best scores are kept in localStorage.
   ========================================================== */
var ArcadeShell = (function () {
    var FRAME = "arcade/arcade_frame.webp", RATIO = 2576 / 1449, HOLE = { l: 23.52, t: 15.25, r: 23.52, b: 14.15 };      // the screen window, in % of the picture
    var root = null, screen = null, crt = null, current = null, listIdx = 0, unlock = null, onKey = null, ro = null, audio = null;
    var BEST_KEY = "mv-arcade-best";

    /* ---------- saved best scores ---------- */
    function bests() { try { return JSON.parse(localStorage.getItem(BEST_KEY) || "{}") || {}; } catch (e) { return {}; } }
    function getBest(id) { var v = bests()[id]; return typeof v === "number" ? v : null; }
    function setBest(id, v, lowIsBetter) {
        var b = bests(), old = b[id], better = old === undefined || (lowIsBetter ? v < old : v > old);
        if (better) { b[id] = v; try { localStorage.setItem(BEST_KEY, JSON.stringify(b)); } catch (e) { /* private mode */ } }
        return better;
    }

    /* ---------- sound: tiny WebAudio blips ---------- */
    function beep(f, d, type, vol, slide) {
        try {
            if (!audio) audio = new (window.AudioContext || window.webkitAudioContext)();
            var o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime;
            o.type = type || "square"; o.frequency.setValueAtTime(f, t); if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, f * slide), t + d);
            g.gain.setValueAtTime(vol || 0.05, t); g.gain.exponentialRampToValueAtTime(0.0001, t + d);
            o.connect(g); g.connect(audio.destination); o.start(t); o.stop(t + d + 0.02);
        } catch (e) { /* no audio */ }
    }

    /* ---------- icons (pixel art as inline SVG) ---------- */
    function px(rows, pal) {
        var out = "";
        rows.forEach(function (row, y) { for (var x = 0; x < row.length; x++) { var c = pal[row[x]]; if (c) out += '<rect x="' + x + '" y="' + y + '" width="1.02" height="1.02" fill="' + c + '"/>'; } });
        return '<svg viewBox="0 0 ' + rows[0].length + " " + rows.length + '" shape-rendering="crispEdges" xmlns="http://www.w3.org/2000/svg">' + out + "</svg>";
    }
    var ICONS = {
        whack: px(["................", "................", "......hhhh......", ".....hbbbbh.....", "....hbbbbbbh....", "...hbbbbbbbbh...", "...hbwKbbKwbh...", "...hbbbbbbbbh...", "...hbbbnnbbbh...", "...hbbnNNnbbh...", "...hbbbnnbbbh...", "....hbbwwbbh....", "..gggghhhhgggg..", ".gGGGGGGGGGGGGg.", "gGGGGGGGGGGGGGGg", "dddddddddddddddd"],
                  { h: "#3b2412", b: "#9b6a3c", w: "#ffffff", K: "#111111", n: "#e88aa0", N: "#d95f7f", g: "#3f9b47", G: "#2d7a35", d: "#1d1208" }),
        memory: px(["................", "..GGGGGG..RRRRR.", ".GGGGGGGG.RRRRRR", ".GGGggGGG.RRrrRR", ".GGGggGGG.RRrrRR", ".GGGGGGGG.RRRRRR", "..GGGGGG..RRRRR.", "................", "..YYYYYY..BBBBB.", ".YYYYYYYY.BBBBBB", ".YYYyyYYY.BBbbBB", ".YYYyyYYY.BBbbBB", ".YYYYYYYY.BBBBBB", "..YYYYYY..BBBBB.", "................", "................"],
                   { G: "#2ecc71", g: "#b8ffd4", R: "#e74c3c", r: "#ffb3aa", Y: "#f1c40f", y: "#fff3a6", B: "#3498db", b: "#b6defa" }),
        reaction: px(["................", "......kkkk......", "......kwwk......", "....kkkkkkkk....", "...kwwwwwwwwk...", "..kwwwwKwwwwwk..", "..kwwwwKwwwwwk..", "..kwwwwKKKwwwk..", "..kwwwwwwwwwwk..", "..kwwwwwwwwwwk..", "...kwwwwwwwwk...", "....kkkkkkkk....", "................", "......yy........", ".....yyy........", "....yyyyy.......", ".......yy......."],
                    { k: "#222", w: "#f4efe0", K: "#c0392b", y: "#ffd23f" })
    };

    /* ---------- the three games. Each: create(box, api) -> { destroy(), key(k) }. api: exit(), restart(), best(), setBest(v), beep() ---------- */
    function el(tag, cls, html) { var e = document.createElement(tag); if (cls) e.className = cls; if (html !== undefined) e.innerHTML = html; return e; }
    function bestText(api, unit) { var b = api.best(); return b === null ? "-" : b + (unit || ""); }

    function WhackGame(box, api) {
        var GAME_SECS = 30, holes = [], score = 0, timeLeft = GAME_SECS, elapsed = 0, over = false, timers = [], tick = null, started = false;
        box.innerHTML = '<div class="mva-hud"><span id="w-score">SCORE 0</span><span id="w-best">BEST ' + bestText(api) + '</span><span id="w-time">30</span></div><div class="mva-bar"><i id="w-bar"></i></div><div class="mva-wgrid" id="w-grid"></div><div class="mva-over" id="w-over" hidden></div>';
        var grid = box.querySelector("#w-grid");
        for (var i = 0; i < 9; i++) (function (i) {
            var h = el("div", "mva-hole", '<div class="mva-mole"><div class="eyes"></div><div class="nose"></div></div><div class="mva-dirt"></div><b class="mva-pop"></b>');
            h.addEventListener("pointerdown", function (e) { e.preventDefault(); whack(i); }); grid.appendChild(h); holes.push({ el: h, up: false, golden: false });
        })(i);
        function later(fn, ms) { var t = setTimeout(fn, ms); timers.push(t); return t; }
        function show(i, golden) {
            var h = holes[i]; if (h.up) return; h.up = true; h.golden = golden; h.el.classList.add("up"); h.el.classList.toggle("gold", golden);
            later(function () { hide(i); }, Math.max(430, 980 - elapsed * 18));
        }
        function hide(i) { var h = holes[i]; h.up = false; h.el.classList.remove("up", "hit"); }
        function spawn() {
            if (over) return;
            var free = holes.map(function (h, i) { return h.up ? -1 : i; }).filter(function (i) { return i >= 0; });
            if (free.length) show(free[Math.floor(Math.random() * free.length)], Math.random() < 0.1);
            if (elapsed > 12 && free.length > 4 && Math.random() < 0.4) show(free[Math.floor(Math.random() * free.length)], false);
            later(spawn, Math.max(300, 760 - elapsed * 14));
        }
        function pop(i, txt, cls) { var p = holes[i].el.querySelector(".mva-pop"); p.textContent = txt; p.className = "mva-pop show " + (cls || ""); setTimeout(function () { p.className = "mva-pop"; }, 450); }
        function whack(i) {
            if (over || !started) return;
            var h = holes[i];
            if (h.up && !h.el.classList.contains("hit")) {
                var pts = h.golden ? 30 : 10; score += pts; h.el.classList.add("hit"); pop(i, "+" + pts, h.golden ? "gold" : ""); api.beep(h.golden ? 880 : 520, 0.09, "square", 0.06, 1.5);
                setTimeout(function () { hide(i); }, 140); box.querySelector("#w-score").textContent = "SCORE " + score;
            } else { api.beep(120, 0.08, "sawtooth", 0.04); pop(i, "miss", "miss"); }
        }
        function finish() {
            over = true; clearInterval(tick); timers.forEach(clearTimeout); holes.forEach(function (h, i) { hide(i); });
            var newBest = score > 0 && api.setBest(score), o = box.querySelector("#w-over"); o.hidden = false; api.beep(newBest ? 988 : 330, 0.4, "square", 0.06);
            o.innerHTML = '<h2>TIME UP!</h2><p>Score <b>' + score + '</b></p><p>' + (newBest ? "NEW BEST!" : (api.best() === null ? "" : "Best " + api.best())) + '</p><div class="mva-btns"><button data-a="again">PLAY AGAIN</button><button data-a="menu">MENU</button></div>';
            o.querySelector("[data-a=again]").onclick = function () { api.restart(); }; o.querySelector("[data-a=menu]").onclick = function () { api.exit(); };
        }
        function begin() {
            started = true; var t0 = performance.now(); spawn();
            tick = setInterval(function () {
                elapsed = (performance.now() - t0) / 1000; timeLeft = Math.max(0, GAME_SECS - elapsed);
                box.querySelector("#w-time").textContent = Math.ceil(timeLeft); box.querySelector("#w-bar").style.width = (timeLeft / GAME_SECS * 100) + "%";
                if (timeLeft <= 0) finish();
            }, 50);
        }
        var go = el("div", "mva-over", '<h2>WHACK-A-MOLE</h2><p>Smack the moles!<br>Golden moles = 30</p><div class="mva-btns"><button data-a="go">START</button></div>'); box.appendChild(go);
        go.querySelector("button").onclick = function () { go.remove(); begin(); };
        return { destroy: function () { over = true; clearInterval(tick); timers.forEach(clearTimeout); },
                 key: function (k) { if (k >= "1" && k <= "9") whack("789456123".indexOf(k)); else if ((k === "enter" || k === " ") && go.parentNode) go.querySelector("button").click(); } };
    }

    function MemoryGame(box, api) {
        var COLORS = ["#2ecc71", "#e74c3c", "#f1c40f", "#3498db"], FREQ = [392, 330, 262, 523], seq = [], pos = 0, mode = "idle", round = 0, timers = [], over = false;
        box.innerHTML = '<div class="mva-hud"><span id="m-round">ROUND 0</span><span id="m-best">BEST ' + bestText(api) + '</span></div><div class="mva-msg" id="m-msg">&nbsp;</div><div class="mva-pads" id="m-pads"></div><div class="mva-over" id="m-over" hidden></div>';
        var pads = [], wrap = box.querySelector("#m-pads"), msg = box.querySelector("#m-msg");
        COLORS.forEach(function (c, i) {
            var p = el("div", "mva-pad"); p.style.setProperty("--c", c); p.innerHTML = "<i>" + (i + 1) + "</i>"; p.addEventListener("pointerdown", function (e) { e.preventDefault(); press(i); }); wrap.appendChild(p); pads.push(p);
        });
        function later(fn, ms) { var t = setTimeout(fn, ms); timers.push(t); }
        function light(i, ms) { pads[i].classList.add("lit"); api.beep(FREQ[i], ms / 1000, "triangle", 0.09); setTimeout(function () { pads[i].classList.remove("lit"); }, ms); }
        function nextRound() {
            round++; seq.push(Math.floor(Math.random() * 4)); pos = 0; mode = "show"; box.querySelector("#m-round").textContent = "ROUND " + round; msg.textContent = "WATCH...";
            var dur = Math.max(210, 440 - round * 14), gap = Math.max(110, 200 - round * 6);
            seq.forEach(function (s, k) { later(function () { light(s, dur); }, 700 + k * (dur + gap)); });
            later(function () { mode = "input"; msg.textContent = "YOUR TURN"; }, 700 + seq.length * (dur + gap));
        }
        function press(i) {
            if (mode !== "input" || over) return;
            light(i, 180);
            if (i !== seq[pos]) return fail();
            pos++; if (pos === seq.length) { mode = "wait"; msg.textContent = "NICE!"; later(nextRound, 800); }
        }
        function fail() {
            over = true; mode = "over"; api.beep(110, 0.5, "sawtooth", 0.07, 0.5); var score = round - 1, nb = score > 0 && api.setBest(score), o = box.querySelector("#m-over"); o.hidden = false;
            o.innerHTML = '<h2>GAME OVER</h2><p>Rounds cleared <b>' + Math.max(0, score) + '</b></p><p>' + (nb ? "NEW BEST!" : (api.best() === null ? "" : "Best " + api.best())) + '</p><div class="mva-btns"><button data-a="again">PLAY AGAIN</button><button data-a="menu">MENU</button></div>';
            o.querySelector("[data-a=again]").onclick = function () { api.restart(); }; o.querySelector("[data-a=menu]").onclick = function () { api.exit(); };
        }
        msg.textContent = "GET READY"; later(nextRound, 600);
        return { peek: function () { return seq.slice(); }, destroy: function () { over = true; timers.forEach(clearTimeout); },
                 key: function (k) { var m = { "1": 0, "2": 1, "3": 2, "4": 3, q: 0, w: 1, a: 2, s: 3 }; if (m[k] !== undefined) press(m[k]); } };
    }

    function ReactionGame(box, api) {
        var ROUNDS = 5, times = [], state = "ready", t0 = 0, timer = 0, over = false;
        box.innerHTML = '<div class="mva-hud"><span id="r-round">ROUND 1/5</span><span id="r-best">BEST ' + bestText(api, " ms") + '</span></div><div class="mva-rbtn" id="r-btn"><h2 id="r-h">HOW FAST?</h2><p id="r-p"></p></div><div class="mva-rlist" id="r-list"></div><div class="mva-over" id="r-over" hidden></div>';
        var btn = box.querySelector("#r-btn"), h = box.querySelector("#r-h"), p = box.querySelector("#r-p"), list = box.querySelector("#r-list");
        function setState(s, title, text) { state = s; btn.className = "mva-rbtn " + s; h.textContent = title; p.innerHTML = text; }
        function arm() {
            setState("wait", "WAIT...", "Get ready"); clearTimeout(timer);
            timer = setTimeout(function () { setState("go", "CLICK NOW!", ""); t0 = performance.now(); api.beep(880, 0.12, "square", 0.06); }, 1400 + Math.random() * 3200);
        }
        function act() {
            if (over) return;
            if (state === "ready" || state === "result" || state === "early") { if (times.length >= ROUNDS) return; arm(); }
            else if (state === "wait") { clearTimeout(timer); api.beep(140, 0.25, "sawtooth", 0.06); setState("early", "TOO SOON!", "Wait for green.<br>Tap to try again."); }
            else if (state === "go") {
                var ms = Math.round(performance.now() - t0); times.push(ms); api.beep(520, 0.08, "square", 0.05);
                var rating = ms < 200 ? "LIGHTNING!" : ms < 260 ? "Great" : ms < 340 ? "Good" : ms < 450 ? "Okay" : "Slow";
                list.innerHTML = times.map(function (t, i) { return "<span>" + (i + 1) + ": " + t + "ms</span>"; }).join("");
                box.querySelector("#r-round").textContent = "ROUND " + Math.min(ROUNDS, times.length + 1) + "/" + ROUNDS;
                if (times.length >= ROUNDS) return finish();
                setState("result", ms + " ms", rating + "<br>Tap for the next round");
            }
        }
        function finish() {
            over = true; var avg = Math.round(times.reduce(function (a, b) { return a + b; }, 0) / times.length), nb = api.setBest(avg), o = box.querySelector("#r-over"); o.hidden = false; api.beep(nb ? 988 : 440, 0.35, "square", 0.06);
            o.innerHTML = '<h2>AVERAGE</h2><p><b>' + avg + ' ms</b></p><p>' + (nb ? "NEW BEST!" : "Best " + api.best() + " ms") + '</p><div class="mva-btns"><button data-a="again">PLAY AGAIN</button><button data-a="menu">MENU</button></div>';
            o.querySelector("[data-a=again]").onclick = function () { api.restart(); }; o.querySelector("[data-a=menu]").onclick = function () { api.exit(); };
        }
        btn.addEventListener("pointerdown", function (e) { e.preventDefault(); act(); });
        setState("ready", "HOW FAST?", "Press when the light turns GREEN.<br>Tap / Space / Enter to start.");
        return { destroy: function () { over = true; clearTimeout(timer); }, key: function (k) { if (k === " " || k === "enter") act(); } };
    }

    var GAMES = [
        { id: "whack", name: "WHACK-A-MOLE", blurb: "30 seconds - smack them all", unit: "pts", low: false, create: WhackGame },
        { id: "memory", name: "MEMORY LIGHTS", blurb: "Repeat the growing pattern", unit: "rounds", low: false, create: MemoryGame },
        { id: "reaction", name: "HOW FAST?", blurb: "Test your reaction time", unit: "ms", low: true, create: ReactionGame }
    ];
    function register(g) { GAMES.push(g); if (g.icon) ICONS[g.id] = g.icon; }

    /* ---------- the cabinet ---------- */
    var CSS = '' +
        '#mv-arcade{position:fixed;inset:0;z-index:9000;background:#05080c radial-gradient(ellipse at center,#101a26,#03060a);display:flex;align-items:center;justify-content:center;font-family:"Courier New",monospace;-webkit-user-select:none;user-select:none;touch-action:manipulation}' +
        '.mva-cab{position:relative;width:min(100vw,calc(100vh * ' + RATIO.toFixed(4) + '));aspect-ratio:' + RATIO.toFixed(4) + '}' +
        '.mva-screen{position:absolute;left:' + HOLE.l + '%;top:' + HOLE.t + '%;right:' + HOLE.r + '%;bottom:' + HOLE.b + '%;overflow:hidden;--u:8px}' +
        '.mva-crt{position:absolute;inset:0;background:radial-gradient(ellipse at center,#12202e 0%,#070d14 75%,#03060a 100%);color:#bff3ff;font-size:calc(var(--u) * 2.1);padding:calc(var(--u) * 2.2) calc(var(--u) * 3.2) calc(var(--u) * 3.4);box-sizing:border-box;display:flex;flex-direction:column}' +
        '.mva-scan{position:absolute;inset:0;pointer-events:none;background:repeating-linear-gradient(rgba(0,0,0,.28) 0 1px,transparent 1px 3px);mix-blend-mode:multiply;box-shadow:inset 0 0 calc(var(--u) * 6) rgba(0,0,0,.75)}' +
        '.mva-frame{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}' +
        '.mva-x{position:absolute;top:2%;right:3%;z-index:3;font:700 14px "Trebuchet MS",sans-serif;color:#cfe7ff;background:rgba(10,20,34,.8);border:2px solid #5b86b8;border-radius:8px;padding:5px 12px;cursor:pointer}' +
        '.mva-title{text-align:center;font-weight:700;letter-spacing:.14em;font-size:calc(var(--u) * 3.6);color:#ffe27a;text-shadow:0 0 calc(var(--u) * 1.2) #ff9b1a,0 calc(var(--u) * .3) 0 #7a3b00}' +
        '.mva-sub{text-align:center;opacity:.75;margin:calc(var(--u) * .6) 0 calc(var(--u) * 1.6);font-size:calc(var(--u) * 1.7)}' +
        '.mva-list{flex:1;display:grid;grid-template-columns:repeat(3,1fr);gap:calc(var(--u) * 1.6);align-items:center;min-height:0}' +
        '.mva-tile{position:relative;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:calc(var(--u) * .7);border:calc(var(--u) * .3) solid #2d4a66;border-radius:calc(var(--u) * 1.2);background:linear-gradient(#0d1b2a,#08111b);cursor:pointer;padding:calc(var(--u) * 1) calc(var(--u) * .6);min-height:0;overflow:hidden;aspect-ratio:4/5}' +
        '.mva-tile svg{width:calc(var(--u) * 15);height:calc(var(--u) * 15);image-rendering:pixelated}' +
        '.mva-tile b{font-size:calc(var(--u) * 2.4);text-align:center;color:#e8fbff}' +
        '.mva-tile small{font-size:calc(var(--u) * 1.7);opacity:.7;text-align:center}' +
        '.mva-tile em{font-style:normal;font-size:calc(var(--u) * 1.8);color:#7dffb0}' +
        '.mva-tile.sel{border-color:#ffe27a;box-shadow:0 0 calc(var(--u) * 1.6) #ffb62e,inset 0 0 calc(var(--u) * 1.6) rgba(255,214,90,.25);transform:translateY(calc(var(--u) * -.3))}' +
        '.mva-foot{text-align:center;opacity:.6;margin-top:calc(var(--u) * 1.2);font-size:calc(var(--u) * 1.4)}' +
        '.mva-hud{display:flex;justify-content:space-between;font-weight:700;font-size:calc(var(--u) * 2.2);color:#ffe27a}' +
        '.mva-bar{height:calc(var(--u) * .8);background:#0b1a26;border:1px solid #2d4a66;margin:calc(var(--u) * .8) 0}.mva-bar i{display:block;height:100%;width:100%;background:linear-gradient(90deg,#ff6a3d,#ffd23f)}' +
        '.mva-wgrid{flex:1;display:grid;grid-template-columns:repeat(3,1fr);grid-template-rows:repeat(3,1fr);gap:calc(var(--u) * 1.4);min-height:0}' +
        '.mva-hole{position:relative;overflow:hidden;cursor:pointer;border-radius:calc(var(--u) * 1);background:#1a3a22;border:calc(var(--u) * .25) solid #0d2214}' +
        '.mva-dirt{position:absolute;left:8%;right:8%;bottom:6%;height:26%;border-radius:50%;background:#2a1a0d;box-shadow:inset 0 calc(var(--u) * .6) 0 #120a04}' +
        '.mva-mole{position:absolute;left:24%;right:24%;bottom:20%;height:62%;background:#9b6a3c;border-radius:50% 50% 12% 12%;transform:translateY(220%);transition:transform .08s;border:calc(var(--u) * .25) solid #3b2412;z-index:1}' +
        '.mva-mole .eyes{position:absolute;top:24%;left:0;right:0;height:calc(var(--u) * 2)}.mva-mole .eyes:before,.mva-mole .eyes:after{content:"";position:absolute;top:0;width:calc(var(--u) * 1.6);height:100%;background:#111;border-radius:50%}.mva-mole .eyes:before{left:24%}.mva-mole .eyes:after{right:24%}' +
        '.mva-mole .nose{position:absolute;top:50%;left:38%;right:38%;height:20%;background:#e07a95;border-radius:50%}' +
        '.mva-hole.up .mva-mole{transform:translateY(0)}.mva-hole.gold .mva-mole{background:#f5c518;border-color:#7a5b00;box-shadow:0 0 calc(var(--u) * 1.4) #ffe27a}' +
        '.mva-hole.hit .mva-mole{background:#e74c3c;transform:translateY(40%)}' +
        '.mva-pop{position:absolute;left:0;right:0;top:6%;text-align:center;font-size:calc(var(--u) * 2.4);color:#fff;opacity:0;z-index:2;pointer-events:none}.mva-pop.show{opacity:1;transition:none;transform:translateY(calc(var(--u) * -1))}.mva-pop.gold{color:#ffd23f}.mva-pop.miss{color:#ff8a80;font-size:calc(var(--u) * 1.6)}' +
        '.mva-over{position:absolute;inset:0;background:rgba(3,8,14,.9);display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:calc(var(--u) * .8);z-index:5}.mva-over[hidden]{display:none}' +
        '.mva-over h2{margin:0;font-size:calc(var(--u) * 4);color:#ffe27a;letter-spacing:.1em}.mva-over p{margin:0;font-size:calc(var(--u) * 2.2)}.mva-over b{color:#7dffb0}' +
        '.mva-btns{display:flex;gap:calc(var(--u) * 1.6);margin-top:calc(var(--u) * 1)}' +
        '.mva-btns button,.mva-over button{font:700 calc(var(--u) * 2) "Courier New",monospace;color:#07121b;background:linear-gradient(#ffe27a,#f0a52e);border:calc(var(--u) * .3) solid #7a4b00;border-radius:calc(var(--u) * .9);padding:calc(var(--u) * 1) calc(var(--u) * 2.4);cursor:pointer}' +
        '.mva-msg{text-align:center;font-size:calc(var(--u) * 2.2);color:#9fe3ff;margin:calc(var(--u) * .6) 0}' +
        '.mva-pads{flex:1;display:grid;grid-template-columns:1fr 1fr;grid-template-rows:1fr 1fr;gap:calc(var(--u) * 1.4);min-height:0;max-width:calc(var(--u) * 52);width:100%;margin:0 auto}' +
        '.mva-pad{position:relative;border-radius:calc(var(--u) * 2);background:color-mix(in srgb,var(--c) 38%,#06101a);border:calc(var(--u) * .35) solid color-mix(in srgb,var(--c) 70%,#000);cursor:pointer;display:flex;align-items:flex-start;justify-content:flex-start;transition:filter .05s}' +
        '.mva-pad i{font-style:normal;font-size:calc(var(--u) * 1.6);opacity:.5;padding:calc(var(--u) * .7) calc(var(--u) * 1.1)}' +
        '.mva-pad.lit{background:var(--c);box-shadow:0 0 calc(var(--u) * 3) var(--c),inset 0 0 calc(var(--u) * 3) rgba(255,255,255,.55)}' +
        '.mva-rbtn{flex:1;margin:calc(var(--u) * 1) 0;border-radius:calc(var(--u) * 1.6);display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;cursor:pointer;border:calc(var(--u) * .4) solid #2d4a66;background:#0b1d33;min-height:0}' +
        '.mva-rbtn h2{margin:0;font-size:calc(var(--u) * 5.2)}.mva-rbtn p{margin:calc(var(--u) * .8) 0 0;font-size:calc(var(--u) * 1.9)}' +
        '.mva-rbtn.wait{background:#7a1d16;border-color:#ff6a5a}.mva-rbtn.go{background:#12873a;border-color:#7dff9a;box-shadow:0 0 calc(var(--u) * 4) #3dff7a}.mva-rbtn.early{background:#8a5a10;border-color:#ffc04a}.mva-rbtn.result{background:#0f3a63;border-color:#7ec8ff}' +
        '.mva-rlist{display:flex;gap:calc(var(--u) * 1.2);justify-content:center;font-size:calc(var(--u) * 1.5);opacity:.85;min-height:calc(var(--u) * 2.4)}';
    function injectCSS() { if (document.getElementById("mva-css")) return; var s = document.createElement("style"); s.id = "mva-css"; s.textContent = CSS; document.head.appendChild(s); }

    function sizeUnits() { if (!screen) return; screen.style.setProperty("--u", (screen.clientWidth / 100).toFixed(3) + "px"); }
    function showList() {
        if (current) { current.destroy(); current = null; }
        crt.innerHTML = '<div class="mva-title">MOONLIGHT ARCADE</div><div class="mva-sub">SELECT A GAME</div><div class="mva-list" id="mva-list"></div><div class="mva-foot">ARROWS + ENTER &nbsp;|&nbsp; ESC = EXIT</div>';
        var list = crt.querySelector("#mva-list");
        GAMES.forEach(function (g, i) {
            var b = getBest(g.id), t = el("div", "mva-tile" + (i === listIdx ? " sel" : ""));
            t.innerHTML = (ICONS[g.id] || "") + "<b>" + g.name + "</b><small>" + g.blurb + "</small><em>" + (b === null ? "NEW" : "BEST " + b + " " + g.unit) + "</em>";
            t.addEventListener("pointermove", function (e) { if ((e.movementX || e.movementY) && i !== listIdx) { listIdx = i; paintSel(); } });     // only a REAL mouse move selects (a resting pointer must not steal the keyboard cursor)
            t.addEventListener("pointerdown", function (e) { e.preventDefault(); listIdx = i; paintSel(); launch(i); });
            list.appendChild(t);
        });
        list.style.gridTemplateColumns = "repeat(" + Math.min(3, GAMES.length) + ",1fr)";
    }
    function paintSel() { var tiles = crt.querySelectorAll(".mva-tile"); for (var i = 0; i < tiles.length; i++) tiles[i].classList.toggle("sel", i === listIdx); }
    function launch(i) {
        var g = GAMES[i]; crt.innerHTML = ""; var box = el("div", "mva-game"); box.style.cssText = "position:relative;flex:1;display:flex;flex-direction:column;min-height:0"; crt.appendChild(box);
        var api = { exit: showList, restart: function () { launch(i); }, best: function () { return getBest(g.id); }, setBest: function (v) { return setBest(g.id, v, g.low); }, beep: beep };
        if (current) current.destroy(); current = g.create(box, api); current.game = g;
    }
    function close() {
        if (!root) return;
        if (current) { current.destroy(); current = null; }
        window.removeEventListener("keydown", onKey, true); if (ro) ro.disconnect(); window.removeEventListener("resize", sizeUnits);
        root.remove(); root = screen = crt = null; if (unlock) { var u = unlock; unlock = null; u(); }
    }
    function open(game) {
        if (root) return; injectCSS();
        if (typeof MiniGames !== "undefined") unlock = MiniGames.lock(game, close);
        root = el("div"); root.id = "mv-arcade";
        root.innerHTML = '<div class="mva-cab"><div class="mva-screen"><div class="mva-crt"></div><div class="mva-scan"></div></div><img class="mva-frame" alt="" src="' + FRAME + '"><button class="mva-x">\u2715 Exit</button></div>';
        document.body.appendChild(root); screen = root.querySelector(".mva-screen"); crt = root.querySelector(".mva-crt");
        root.querySelector(".mva-x").addEventListener("click", close);
        sizeUnits(); window.addEventListener("resize", sizeUnits); if (window.ResizeObserver) { ro = new ResizeObserver(sizeUnits); ro.observe(screen); }
        listIdx = 0; showList();
        onKey = function (e) {
            var k = e.key.toLowerCase(); e.stopPropagation();                      // the farm must not see these keys (Q would drop an item, T would open travel...)
            if (["arrowup", "arrowdown", "arrowleft", "arrowright", " ", "enter", "escape"].indexOf(k) >= 0) e.preventDefault();
            if (current) { if (k === "escape") return showList(); if (current.key) current.key(k); return; }
            var n = GAMES.length;
            if (k === "arrowright" || k === "d") { listIdx = (listIdx + 1) % n; paintSel(); beep(420, 0.04, "square", 0.03); }
            else if (k === "arrowleft" || k === "a") { listIdx = (listIdx + n - 1) % n; paintSel(); beep(420, 0.04, "square", 0.03); }
            else if (k === "enter" || k === " ") launch(listIdx);
            else if (k === "escape") close();
        };
        window.addEventListener("keydown", onKey, true);
    }
    return { open: open, close: close, register: register, GAMES: GAMES, get isOpen() { return !!root; }, bests: bests, get current() { return current; } };
})();
