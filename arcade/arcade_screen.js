"use strict";
/* ==========================================================
   Moonlight Valley - ARCADE CABINET SCREEN.
   Opens the cabinet picture full screen; the white CRT window of the photo is transparent (arcade_frame.webp), and everything happens behind it.
   The game inside that screen is the LittleJS Arcade (arcade-littlejs/, 50+ games, MIT - see arcade-littlejs/LICENSE), loaded same-origin in a
   sandboxed iframe so its keyboard handling / save data / game loop can never clash with the farm's. It replaces the old built-in
   Whack-a-Mole / Memory Lights / How Fast? list.
   Close: the Exit button, Esc while the farm still has the keyboard (before you click into a game), or walking away / closing panels.
   ========================================================== */
var ArcadeShell = (function () {
    var FRAME = "arcade/arcade_frame.webp", RATIO = 2576 / 1449, HOLE = { l: 23.52, t: 15.25, r: 23.52, b: 14.15 };      // the screen window, in % of the picture
    var GAME_SRC = (window.LITTLEJS_ARCADE_CONFIG && window.LITTLEJS_ARCADE_CONFIG.path) || "arcade-littlejs/index.html";
    var root = null, screen = null, crt = null, frame = null, unlock = null, onKey = null, ro = null;

    var CSS = '' +
        '#mv-arcade{position:fixed;inset:0;z-index:9000;background:#05080c radial-gradient(ellipse at center,#101a26,#03060a);display:flex;align-items:center;justify-content:center;font-family:"Courier New",monospace;-webkit-user-select:none;user-select:none;touch-action:manipulation}' +
        '.mva-cab{position:relative;width:min(100vw,calc(100vh * ' + RATIO.toFixed(4) + '));aspect-ratio:' + RATIO.toFixed(4) + '}' +
        '.mva-screen{position:absolute;left:' + HOLE.l + '%;top:' + HOLE.t + '%;right:' + HOLE.r + '%;bottom:' + HOLE.b + '%;overflow:hidden;--u:8px}' +
        '.mva-crt{position:absolute;inset:0;background:#05090e;color:#bff3ff;box-sizing:border-box}' +
        '.mva-crt iframe{position:absolute;inset:0;width:100%;height:100%;border:0;background:#05090e}' +
        '.mva-boot{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;text-align:center;color:#9fe3ff;font-size:calc(var(--u) * 2.4);letter-spacing:.1em;background:#05090e;z-index:1}.mva-boot[hidden]{display:none}' +
        '.mva-scan{position:absolute;inset:0;pointer-events:none;background:repeating-linear-gradient(rgba(0,0,0,.28) 0 1px,transparent 1px 3px);mix-blend-mode:multiply;box-shadow:inset 0 0 calc(var(--u) * 6) rgba(0,0,0,.75)}' +
        '.mva-frame{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}' +
        '.mva-x{position:absolute;top:2%;right:3%;z-index:3;font:700 14px "Trebuchet MS",sans-serif;color:#cfe7ff;background:rgba(10,20,34,.8);border:2px solid #5b86b8;border-radius:8px;padding:5px 12px;cursor:pointer}' +
        '.mva-vs{position:absolute;top:2%;right:16%;z-index:3;font:700 13px "Trebuchet MS",sans-serif;color:#cfe7ff;background:rgba(10,20,34,.8);border:2px solid #5b86b8;border-radius:8px;padding:5px 10px;cursor:pointer}' +
        '.mva-bg{position:absolute;top:2%;right:30%;z-index:3;font:700 13px "Trebuchet MS",sans-serif;color:#cfe7ff;background:rgba(10,20,34,.8);border:2px solid #5b86b8;border-radius:8px;padding:5px 10px;cursor:pointer}';
    function injectCSS() { if (document.getElementById("mva-css")) return; var s = document.createElement("style"); s.id = "mva-css"; s.textContent = CSS; document.head.appendChild(s); }

    function sizeUnits() { if (!screen) return; screen.style.setProperty("--u", (screen.clientWidth / 100).toFixed(3) + "px"); }

    function close() {
        if (!root) return;
        window.removeEventListener("keydown", onKey, true); if (ro) ro.disconnect(); window.removeEventListener("resize", sizeUnits);
        if (typeof LittleJSVersus !== "undefined" && LittleJSVersus.isOpen) LittleJSVersus.close();   // never leave a booth orphaned behind a closed cabinet
        if (typeof BoardGames !== "undefined" && BoardGames.isOpen) BoardGames.close();
        if (frame) { try { frame.src = "about:blank"; } catch (e) { /* gone already */ } frame = null; }      // thrown away on every exit: nothing keeps running behind the farm
        root.remove(); root = screen = crt = null; if (unlock) { var u = unlock; unlock = null; u(); }
    }

    function open(game) {
        if (root) return; injectCSS();
        if (typeof MiniGames !== "undefined") unlock = MiniGames.lock(game, close);
        root = document.createElement("div"); root.id = "mv-arcade";
        root.innerHTML = '<div class="mva-cab"><div class="mva-screen"><div class="mva-crt"><div class="mva-boot">LOADING ARCADE...</div></div><div class="mva-scan"></div></div><img class="mva-frame" alt="" src="' + FRAME + '">' +
            '<button class="mva-bg" title="Networked board games">\ud83c\udfb2 Board Games</button><button class="mva-vs" title="Head-to-head score battle">\u2694\ufe0f Versus</button><button class="mva-x">\u2715 Exit</button></div>';
        document.body.appendChild(root); screen = root.querySelector(".mva-screen"); crt = root.querySelector(".mva-crt");
        root.querySelector(".mva-x").addEventListener("click", close);
        root.querySelector(".mva-vs").addEventListener("click", function () { if (typeof LittleJSVersus !== "undefined") LittleJSVersus.open(); });
        root.querySelector(".mva-bg").addEventListener("click", function () { if (typeof BoardGames !== "undefined") BoardGames.open(); });
        sizeUnits(); window.addEventListener("resize", sizeUnits); if (window.ResizeObserver) { ro = new ResizeObserver(sizeUnits); ro.observe(screen); }

        var boot = crt.querySelector(".mva-boot");
        frame = document.createElement("iframe");
        frame.title = "LittleJS Arcade"; frame.setAttribute("allow", "gamepad; autoplay; fullscreen");
        frame.setAttribute("sandbox", "allow-scripts allow-same-origin allow-pointer-lock allow-popups allow-forms");
        frame.addEventListener("load", function () { boot.hidden = true; });
        crt.appendChild(frame); frame.src = GAME_SRC;
        // not auto-focused on purpose: it is a launcher page, so Esc keeps closing the cabinet until the player clicks a game

        onKey = function (e) {
            e.stopPropagation();                                              // the farm must not see these keys (Q would drop an item, T would open travel...)
            if (e.key === "Escape") { e.preventDefault(); close(); }
        };
        window.addEventListener("keydown", onKey, true);
    }
    return { open: open, close: close, get isOpen() { return !!root; } };
})();
