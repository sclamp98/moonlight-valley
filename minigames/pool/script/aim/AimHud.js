"use strict";
/* Moonlight Valley addition: the aim panel next to the table.
   - AIM WHEEL: drag the ring round like a dial (it follows your finger/mouse), or use the mouse wheel over it, the arrow keys (Shift = finer), or the < > buttons.
   - POWER slider (W / S still work too)   - SHOOT button (Space / Enter)   - Wheel / Mouse aim switch   - dotted guide line on/off (G)
   Shooting rules are the game's own: nothing is allowed while the balls move, during the computer's turn, or while placing the cue ball after a foul. */
(function () {
    var el = {}, dragging = false, dragStart = 0, rotStart = 0, powerDrag = false, held = null, heldTimer = 0, wasVisible = null;
    var TAU = Math.PI * 2, DEG = Math.PI / 180;

    function $(id) { return document.getElementById(id); }
    function norm(a) { a %= TAU; return a < 0 ? a + TAU : a; }
    function stick() { return Game.gameWorld && Game.gameWorld.stick; }

    function setAngle(a) { Aim.angle = norm(a); var s = stick(); if (s && Aim.wheelMode) s.rotation = Aim.angle; }
    function nudge(deg) { if (!canAim()) return; setAngle(Aim.angle + deg * DEG); }
    function canAim() { return Aim.myTurn() && Aim.wheelMode; }

    /* ---------- the wheel ---------- */
    function drawWheel() {
        var c = el.wheel, ctx = c.getContext("2d"), W = c.width, cx = W / 2, cy = W / 2, R = W / 2 - 6, enabled = canAim() || !Aim.wheelMode;
        var ang = Aim.wheelMode ? Aim.angle : (stick() ? stick().rotation : 0);
        ctx.clearRect(0, 0, W, W);
        var g = ctx.createRadialGradient(cx, cy, R * 0.2, cx, cy, R);
        g.addColorStop(0, "#2b2118"); g.addColorStop(1, "#4a3623");
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, R, 0, TAU); ctx.fill();
        ctx.lineWidth = 5; ctx.strokeStyle = enabled ? "#d9b36c" : "#7a6a4c"; ctx.stroke();
        for (var d = 0; d < 360; d += 5) {                                     // ticks every 5 deg, long every 30 deg
            var a = d * DEG, major = d % 30 === 0, r1 = R - (major ? 22 : 12), r2 = R - 5;
            ctx.strokeStyle = major ? "#f1d9a0" : "rgba(241,217,160,.55)"; ctx.lineWidth = major ? 3 : 1.6;
            ctx.beginPath(); ctx.moveTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1); ctx.lineTo(cx + Math.cos(a) * r2, cy + Math.sin(a) * r2); ctx.stroke();
        }
        ctx.save(); ctx.translate(cx, cy); ctx.rotate(ang);                    // the cue: points where the white ball will go
        ctx.fillStyle = "#e8d3a4"; ctx.fillRect(-R * 0.62, -3, R * 1.0, 6);
        ctx.fillStyle = "#c0392b"; ctx.beginPath(); ctx.moveTo(R * 0.42, -9); ctx.lineTo(R * 0.74, 0); ctx.lineTo(R * 0.42, 9); ctx.closePath(); ctx.fill();
        ctx.fillStyle = "#fff"; ctx.beginPath(); ctx.arc(0, 0, 11, 0, TAU); ctx.fill(); ctx.strokeStyle = "#222"; ctx.lineWidth = 2; ctx.stroke();
        ctx.restore();
        ctx.fillStyle = "#ffd36b"; ctx.beginPath(); ctx.arc(cx + Math.cos(ang) * (R - 14), cy + Math.sin(ang) * (R - 14), 9, 0, TAU); ctx.fill();   // the grab knob on the ring
        ctx.strokeStyle = "#5a3b12"; ctx.lineWidth = 2; ctx.stroke();
        if (!enabled) { ctx.fillStyle = "rgba(0,0,0,0.42)"; ctx.beginPath(); ctx.arc(cx, cy, R, 0, TAU); ctx.fill(); }
    }
    function pointerAngle(e) { var r = el.wheel.getBoundingClientRect(); return Math.atan2(e.clientY - (r.top + r.height / 2), e.clientX - (r.left + r.width / 2)); }

    function init() {
        ["hud", "wheel", "aimDeg", "aimMinus", "aimPlus", "guideToggle", "modeWheel", "modeMouse", "power", "powerVal", "shootBtn", "hudTip", "exitBtn"].forEach(function (id) { el[id] = $(id); });
        if (!el.hud) return false;
        var stop = function (e) { e.stopPropagation(); };                          // the game listens on document for clicks: HUD clicks must not count as table clicks
        ["mousedown", "mouseup", "mousemove", "touchstart"].forEach(function (t) { el.hud.addEventListener(t, stop); });

        el.wheel.style.touchAction = "none";
        el.wheel.addEventListener("pointerdown", function (e) {
            if (!canAim()) return; e.preventDefault(); dragging = true; el.wheel.setPointerCapture(e.pointerId);
            dragStart = pointerAngle(e); rotStart = Aim.angle;
        });
        el.wheel.addEventListener("pointermove", function (e) { if (dragging) { var d = pointerAngle(e) - dragStart; setAngle(rotStart + d); } });
        ["pointerup", "pointercancel"].forEach(function (t) { el.wheel.addEventListener(t, function () { dragging = false; }); });
        el.wheel.addEventListener("wheel", function (e) { if (!canAim()) return; e.preventDefault(); nudge((e.deltaY > 0 ? 1 : -1) * (e.shiftKey ? 0.2 : 1)); }, { passive: false });

        function holdBtn(btn, deg) {
            var start = function (e) { e.preventDefault(); if (!canAim()) return; held = deg; nudge(deg); clearInterval(heldTimer); var n = 0; heldTimer = setInterval(function () { n++; nudge(held * (n > 8 ? 3 : 1)); }, 60); };
            var end = function () { held = null; clearInterval(heldTimer); };
            btn.addEventListener("pointerdown", start); ["pointerup", "pointerleave", "pointercancel"].forEach(function (t) { btn.addEventListener(t, end); });
        }
        holdBtn(el.aimMinus, -0.25); holdBtn(el.aimPlus, 0.25);

        el.guideToggle.addEventListener("change", function () { Aim.guideOn = el.guideToggle.checked; });
        function mode(wheel) {
            if (wheel === Aim.wheelMode) return;
            Aim.wheelMode = wheel; var s = stick();
            if (wheel && s) Aim.angle = norm(s.rotation);
            if (!wheel && s) s.trackMouse = true;
            el.modeWheel.classList.toggle("on", wheel); el.modeMouse.classList.toggle("on", !wheel);
        }
        el.modeWheel.addEventListener("click", function () { mode(true); }); el.modeMouse.addEventListener("click", function () { mode(false); });

        el.power.addEventListener("pointerdown", function () { powerDrag = true; });
        ["pointerup", "pointercancel"].forEach(function (t) { window.addEventListener(t, function () { powerDrag = false; }); });
        el.power.addEventListener("input", function () { var s = stick(); if (s && Aim.myTurn()) s.setPower(parseFloat(el.power.value)); });

        el.shootBtn.addEventListener("click", function () { shoot(); });
        el.exitBtn.addEventListener("click", function () { if (window.parent !== window) window.parent.postMessage({ type: "mv-exit" }, "*"); else location.reload(); });

        window.addEventListener("keydown", function (e) {
            if (!Game.gameWorld || GAME_STOPPED) return;
            var k = e.key;
            if ((k === "ArrowLeft" || k === "ArrowRight") && Aim.wheelMode) { e.preventDefault(); nudge((k === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 0.1 : 0.5)); }
            else if ((k === " " || k === "Enter") && Aim.wheelMode) { e.preventDefault(); shoot(); }
            else if (k === "g" || k === "G") { Aim.guideOn = !Aim.guideOn; el.guideToggle.checked = Aim.guideOn; }
        });
        return true;
    }

    function shoot() {
        var s = stick();
        if (!s || !Aim.myTurn()) return;
        if (s.power <= 0) { tip("Set some power first - drag the Power slider (or hold W)."); return; }
        if (Aim.wheelMode) Aim.shootRequested = true;
        else { s.shoot(s.power, s.rotation); }
    }
    var tipTimer = 0;
    function tip(t) { el.hudTip.textContent = t; el.hudTip.classList.add("flash"); clearTimeout(tipTimer); tipTimer = setTimeout(function () { el.hudTip.classList.remove("flash"); }, 2200); }

    function status() {
        var w = Game.gameWorld, p = Game.policy;
        if (!w || !p) return "";
        if (AI_ON && p.turn === AI_PLAYER_NUM) return "Computer is playing...";
        if (p.turnPlayed || w.ballsMoving()) return "Watch the balls...";
        if (p.foul || !w.stick.visible) return "FOUL - ball in hand: click the table to place the white ball.";
        if (Aim.wheelMode) return w.stick.power > 0 ? "Press SHOOT (or Space)." : "Turn the wheel to aim, then raise the Power.";
        return "Aim with the mouse, hold W for power, click to shoot.";
    }

    function tick() {
        requestAnimationFrame(tick);
        if (!el.hud && !init()) return;
        var playing = !!(Game.gameWorld && Game.policy && !GAME_STOPPED);
        if (playing !== wasVisible) {
            wasVisible = playing; el.hud.hidden = !playing;
            if (typeof Canvas2D !== "undefined" && Canvas2D._canvas) Canvas2D.resize();                // the table gets the width the panel leaves free
        }
        if (!playing) return;
        var s = stick(), can = Aim.myTurn();
        if (!Aim.wheelMode && s) Aim.angle = norm(s.rotation);
        el.hud.classList.toggle("idle", !can);
        el.aimDeg.textContent = (Aim.angle / DEG).toFixed(1) + "\u00b0";
        if (!powerDrag && s) el.power.value = s.power;
        el.powerVal.textContent = s ? Math.round(s.power / 0.75) + "%" : "0%";
        el.power.disabled = !can; el.shootBtn.disabled = !can || !s || s.power <= 0;
        if (!el.hudTip.classList.contains("flash")) el.hudTip.textContent = status();
        drawWheel();
    }
    requestAnimationFrame(tick);
})();
