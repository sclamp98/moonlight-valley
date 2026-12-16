"use strict";
/* ==========================================================
   Moonlight Valley - MINI-GAME HOST.
     MiniGames.open(game, "pool" | "foosball" | "piano", onClose?)   opens that game FULL SCREEN (in an iframe, so its code can never clash with the farm's)
     MiniGames.lock(game, closer)                used by arcade/arcade_screen.js: freezes the farm while a screen is open, returns unlock()
   While a mini-game is open the world is frozen (game.uiMode = "minigame"), your keys don't reach the farm, and Esc / the Close button of the
   mobile controls / the game's own Exit button / the X in the corner all close it. Closing gives you back control exactly where you stood.
   ========================================================== */
var MiniGames = (function () {
    var GAMES = {
        pool:     { src: "minigames/pool/index.html",     title: "8-Ball Pool" },
        foosball: { src: "minigames/foosball/index.html", title: "Pixel Foosball" },
        piano:    { src: "piano-app/index.html",          title: "Piano" }
    };
    var active = null, overlay = null, onMsg = null, onClosed = null;

    function lock(game, closer) {
        if (typeof game.closeAllPanels === "function") game.closeAllPanels();
        game.uiMode = "minigame";
        if (game.input) { game.input.down.clear(); game.input.pressed.clear(); }
        var mine = { game: game, closer: closer };
        active = mine;
        return function unlock() {
            if (active === mine) active = null;
            if (game.uiMode === "minigame") game.uiMode = null;
            if (game.input) { game.input.down.clear(); game.input.pressed.clear(); }     // no key can stay "held" from while the screen was open
        };
    }

    function close() {
        if (!overlay) return;
        window.removeEventListener("message", onMsg);
        overlay.remove(); overlay = null; onMsg = null;
        if (onClosed) { var cb = onClosed; onClosed = null; try { cb(); } catch (e) { /* ignore */ } }
        if (active && active.closer === close) { var a = active; a.unlock && a.unlock(); }
    }

    function open(game, kind, onClose) {
        var def = GAMES[kind]; if (!def || overlay) return;
        var unlock = lock(game, close); active.unlock = unlock; onClosed = onClose || null;
        overlay = document.createElement("div"); overlay.id = "mv-minigame";
        overlay.style.cssText = "position:fixed;inset:0;z-index:9000;background:#000;display:flex;align-items:center;justify-content:center";
        overlay.innerHTML = '<div style="position:absolute;color:#cdb98a;font:600 16px \'Trebuchet MS\',sans-serif">Loading ' + def.title + '...</div>' +
            '<iframe title="' + def.title + '" allow="autoplay; fullscreen" style="position:relative;width:100%;height:100%;border:0;background:transparent"></iframe>' +
            '<button aria-label="Close" style="position:absolute;top:8px;left:8px;z-index:2;width:34px;height:34px;border-radius:50%;border:2px solid rgba(253,230,178,.8);background:rgba(30,18,10,.75);color:#fde6b2;font:700 15px sans-serif;cursor:pointer">\u2715</button>';
        var frame = overlay.querySelector("iframe"), x = overlay.querySelector("button");
        x.addEventListener("click", close);
        frame.addEventListener("load", function () { try { frame.contentWindow.focus(); } catch (e) { /* cross-origin: ignore */ } });
        overlay.addEventListener("pointerdown", function () { try { frame.contentWindow.focus(); } catch (e) { /* ignore */ } }, true);
        onMsg = function (e) { if (e.data && e.data.type === "mv-exit" && e.source === frame.contentWindow) close(); };
        window.addEventListener("message", onMsg);
        document.body.appendChild(overlay); frame.src = def.src;
    }

    // Esc (or the mobile Close button, which sends Esc) -> Game.update -> closeAllPanels(): close whatever screen is open
    if (typeof Game !== "undefined") {
        var orig = Game.prototype.closeAllPanels;
        Game.prototype.closeAllPanels = function () {
            if (active) { var a = active; active = null; try { a.closer(); } catch (e) { /* already gone */ } }
            return orig.apply(this, arguments);
        };
    }
    return { open: open, close: close, lock: lock, get isOpen() { return !!overlay; }, GAMES: GAMES };
})();
