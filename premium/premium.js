"use strict";
/* Moonlight Arena — Premium Content page. Standalone: the game only links here, so account, queue, ad and launch logic lives in
   one place. All text is rendered with textContent; all state-changing calls carry the session's CSRF token. */
(function () {
  const API = "/api/v1", root = document.getElementById("app");
  let csrf = null, me = null, cfg = null, status = null, timers = [], hbTimer = null, adBusy = false, notice = "", noticeOk = false;

  const h = (tag, attrs, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) { if (v == null || v === false) continue; if (k.startsWith("on")) el.addEventListener(k.slice(2), v); else if (k === "class") el.className = v; else el.setAttribute(k, v === true ? "" : v); }
    const add = (c) => { if (c == null || c === false) return; if (Array.isArray(c)) return c.forEach(add); el.append(c instanceof Node ? c : document.createTextNode(String(c))); }; kids.forEach(add); return el;
  };
  async function api(method, path, body) {
    const opt = { method, credentials: "same-origin", headers: { Accept: "application/json" } }; if (csrf) opt.headers["X-CSRF-Token"] = csrf;
    if (body !== undefined) { opt.headers["Content-Type"] = "application/json"; opt.body = JSON.stringify(body); }
    let res; try { res = await fetch(API + path, opt); } catch (e) { const x = new Error("Can't reach the server. Check your connection."); x.status = 0; throw x; }
    let data = null; try { data = await res.json(); } catch (e) { /* none */ }
    if (!res.ok) { const x = new Error((data && data.message) || "Something went wrong."); x.status = res.status; x.code = data && data.error; if (res.status === 401 && me) { me = null; csrf = null; stop(); render(); } throw x; }
    return data;
  }
  const fmt = (s) => { s = Math.max(0, Math.round(s)); const m = Math.floor(s / 60); return m + ":" + String(s % 60).padStart(2, "0"); };
  const stop = () => { timers.forEach(clearInterval); timers = []; clearTimeout(hbTimer); hbTimer = null; };

  /* ------------------------------------------------ account screens */
  function authView(mode, msg) {
    const err = h("div", { class: "err", role: "alert" }, msg || "");
    const f = { email: h("input", { type: "email", name: "email", required: true, autocomplete: "email", id: "f-email" }), pass: h("input", { type: "password", name: "password", required: true, minlength: mode === "login" ? 1 : 10, autocomplete: mode === "login" ? "current-password" : "new-password", id: "f-pass" }), name: h("input", { name: "displayName", maxlength: 60, id: "f-name" }) };
    const go = async (e) => {
      e.preventDefault(); err.textContent = ""; btn.disabled = true;
      try {
        if (mode === "forgot") { await api("POST", "/auth/forgot-password", { email: f.email.value }); notice = "If that address has an account, a reset link is on its way."; noticeOk = true; return render(); }
        const body = { email: f.email.value, password: f.pass.value }; if (mode === "register") body.displayName = f.name.value || undefined;
        const r = await api("POST", mode === "register" ? "/auth/register" : "/auth/login", body);
        if (mode === "register") { notice = r.message || "Check your email to confirm your address, then sign in."; noticeOk = true; return render("login"); }   // registering never signs in (identical response whether or not the address was new)
        csrf = r.csrfToken || null; notice = ""; await load();
      } catch (x) { err.textContent = x.message; btn.disabled = false; }
    };
    const btn = h("button", { type: "submit", id: "f-submit" }, mode === "login" ? "Sign in" : mode === "register" ? "Create account" : "Send reset link");
    const tab = (m, l) => h("button", { type: "button", class: mode === m ? "on" : "", "data-mode": m, onclick: () => { notice = ""; noticeOk = false; render(m); } }, l);
    return h("div", { class: "card" }, h("div", { class: "tabs" }, tab("login", "Sign in"), cfg.registrationOpen ? tab("register", "Create account") : null),
      notice ? h("p", { class: noticeOk ? "ok" : "err", role: noticeOk ? "status" : "alert", id: "auth-notice" }, notice) : null,
      h("form", { onsubmit: go }, h("label", {}, h("span", {}, "Email"), f.email), mode !== "forgot" ? h("label", {}, h("span", {}, mode === "register" ? "Password (at least 10 characters)" : "Password"), f.pass) : null,
        mode === "register" ? h("label", {}, h("span", {}, "Display name (optional)"), f.name) : null, err, h("div", { class: "row" }, btn, mode === "login" ? h("button", { type: "button", class: "ghost", onclick: () => render("forgot") }, "Forgot password?") : null)),
      cfg.googleClientId ? h("div", { id: "google-slot", style: "margin-top:12px" }) : null);
  }
  function resetView(token) {
    const err = h("div", { class: "err", role: "alert" }), pass = h("input", { type: "password", required: true, minlength: 10, autocomplete: "new-password", id: "r-pass" });
    return h("div", { class: "card" }, h("h2", {}, "Choose a new password"), h("form", { onsubmit: async (e) => { e.preventDefault(); try { await api("POST", "/auth/reset-password", { token, password: pass.value }); history.replaceState(null, "", location.pathname); notice = "Password changed. Sign in with the new one."; noticeOk = true; render("login"); } catch (x) { err.textContent = x.message; } } },
      h("label", {}, h("span", {}, "New password (at least 10 characters)"), pass), err, h("button", { type: "submit", id: "r-submit" }, "Change password")));
  }
  function googleInit() {
    if (!cfg.googleClientId || document.getElementById("gsi") || !document.getElementById("google-slot")) return;
    const s = h("script", { id: "gsi", src: "https://accounts.google.com/gsi/client", async: true, defer: true });
    s.onload = () => { try { google.accounts.id.initialize({ client_id: cfg.googleClientId, callback: async (r) => { try { const x = await api("POST", "/auth/google", { idToken: r.credential }); csrf = x.csrfToken || null; await load(); } catch (e) { notice = e.message; render(); } } }); google.accounts.id.renderButton(document.getElementById("google-slot"), { theme: "filled_black", size: "large" }); } catch (e) { /* Google unavailable: password sign-in still works */ } };
    document.head.append(s);
  }

  /* ------------------------------------------------ premium screens */
  const rules = () => h("p", { class: "mute" }, "Watch " + status.adsRequired + " short ad" + (status.adsRequired === 1 ? "" : "s") + " to unlock " + status.accessMinutes + " minutes of access. " + status.capacity.total + " seat" + (status.capacity.total === 1 ? "" : "s") + " at a time" + (status.queueEnabled ? "; if all are taken you wait in line." : "."));
  async function act(fn) { noticeOk = false; try { await fn(); notice = ""; } catch (x) { notice = x.message; } await refresh(); }

  function adBlock() {
    const out = h("div", { id: "ad-area" });
    const btn = h("button", { id: "watch-ad", disabled: adBusy, onclick: () => runAd(out, btn) }, adBusy ? "Playing…" : "Watch an ad (" + status.adsVerified + " of " + status.adsRequired + " done)");
    return h("div", {}, h("p", {}, status.adsRemaining + " more ad" + (status.adsRemaining === 1 ? "" : "s") + " to go. Your seat is held for " + fmt(status.reserveSecondsLeft) + "."), h("div", { class: "bar" }, h("i", { style: "width:" + Math.round((status.adsVerified / status.adsRequired) * 100) + "%" })), btn, out);
  }
  async function runAd(out, btn) {
    adBusy = true; btn.disabled = true; out.replaceChildren(h("p", { class: "mute" }, "Requesting an ad…"));
    try {
      const ad = await api("POST", "/ads/request", {});
      if (ad.provider.kind === "test") {
        await api("POST", "/ads/" + ad.adSessionId + "/start", {});
        for (let s = ad.minWatchS; s > 0; s--) { out.replaceChildren(h("p", {}, "Test ad playing… " + s + "s")); await new Promise((r) => setTimeout(r, 1000)); }
        await api("POST", "/ads/" + ad.adSessionId + "/complete", {});
      } else {
        // Real ad networks plug in here: window.MV_AD_RENDERERS[slug]({ adSessionId, nonce, minWatchS, container }) must show the ad and resolve when it has played.
        // The reward is granted ONLY by the network's signed server-to-server callback; this page just waits for the server to confirm.
        const render = (window.MV_AD_RENDERERS || {})[ad.provider.slug];
        if (!render) { await api("POST", "/ads/" + ad.adSessionId + "/fail", { reason: "no_renderer" }); throw new Error("This ad provider isn't available in your browser right now."); }
        await api("POST", "/ads/" + ad.adSessionId + "/start", {}); await render({ adSessionId: ad.adSessionId, nonce: ad.nonce, minWatchS: ad.minWatchS, container: out });
        for (let i = 0; i < 30; i++) { await new Promise((r) => setTimeout(r, 1000)); const s = await api("GET", "/premium/status"); if (s.adsVerified > status.adsVerified || s.state !== "reserved") break; }
      }
    } catch (x) { notice = x.message; } finally { adBusy = false; await refresh(); }
  }

  function premiumView() {
    const s = status, box = h("div", { class: "card", id: "state-" + s.state });
    if (!s.enabled) { box.append(h("p", {}, "Premium Content isn't available right now. Please check back later.")); return box; }
    if (s.state === "none" || s.state === "ended") {
      if (s.state === "ended") box.append(h("p", { class: "mute" }, "Your last session ended (" + (s.endReason || "finished").replace(/_/g, " ") + ")."));
      box.append(h("h2", {}, "Premium Content"), rules(), h("p", { class: "mute" }, s.capacity.free + " seat" + (s.capacity.free === 1 ? "" : "s") + " free now" + (s.queueLength ? ", " + s.queueLength + " waiting." : ".")),
        h("button", { id: "join", onclick: () => act(() => api("POST", "/premium/join", {})) }, s.capacity.free > 0 ? "Get a seat" : s.queueEnabled ? "Join the queue" : "Currently full"));
    } else if (s.state === "waiting") box.append(h("h2", {}, "You're in line"), h("div", { class: "big", id: "pos" }, "#" + s.position), h("p", { class: "mute" }, s.ahead + " ahead of you. Keep this page open; leaving it for too long drops you from the queue."), h("button", { class: "ghost", id: "leave", onclick: () => act(() => api("POST", "/premium/leave", {})) }, "Leave the queue"));
    else if (s.state === "offered") box.append(h("h2", {}, "A seat is ready"), h("p", {}, "Accept within " + fmt(s.offerSecondsLeft) + " or it goes to the next person."), h("div", { class: "row" }, h("button", { id: "accept", onclick: () => act(() => api("POST", "/premium/accept", {})) }, "Accept seat"), h("button", { class: "ghost", onclick: () => act(() => api("POST", "/premium/leave", {})) }, "No thanks")));
    else if (s.state === "reserved") box.append(h("h2", {}, "Unlock your session"), adBlock(), h("button", { class: "ghost", style: "margin-top:10px", onclick: () => act(() => api("POST", "/premium/leave", {})) }, "Give up my seat"));
    else if (s.state === "active") box.append(h("h2", {}, "You're in"), h("div", { class: "big", id: "left" }, fmt(s.secondsLeft)), h("p", { class: "mute" }, "left in this session."), h("div", { class: "row" }, h("button", { id: "launch", onclick: launch }, "Open premium content"), h("button", { class: "ghost", onclick: () => act(() => api("POST", "/premium/leave", {})) }, "End session")));
    return box;
  }
  async function launch() {
    try { const r = await api("POST", "/premium/launch", {}); if (!r.url) { notice = "No premium content is set up yet."; return render(); }
      const u = new URL(r.url); u.searchParams.set("mv_token", r.token); const w = window.open(u.toString(), "_blank", "noopener,noreferrer"); if (!w) notice = "Your browser blocked the new tab. Allow pop-ups for this page and try again."; render(); } catch (x) { notice = x.message; render(); }
  }

  function accountBar() {
    return h("div", { class: "row", style: "margin-bottom:12px" }, h("span", { class: "mute", id: "who" }, me.email), h("span", { class: "sp" }), h("button", { class: "ghost", id: "signout", onclick: async () => { try { await api("POST", "/auth/logout", {}); } catch (e) { /* ignore */ } me = null; csrf = null; status = null; stop(); render("login"); } }, "Sign out"));
  }
  function verifyBanner() {
    if (me.verified) return null; const msg = h("span", { class: "mute" });
    return h("div", { class: "card" }, h("p", {}, "Confirm your email to use Premium Content. We sent you a link."), h("button", { class: "ghost", id: "resend", onclick: async () => { try { await api("POST", "/auth/resend-verification", {}); msg.textContent = " Sent."; } catch (x) { msg.textContent = " " + x.message; } } }, "Send it again"), msg);
  }

  /* ------------------------------------------------ plumbing */
  async function refresh() { try { status = await api("GET", "/premium/status"); } catch (x) { if (x.status !== 401) notice = x.message; } render(); }
  function schedule() {
    stop(); if (!me || !status || !status.enabled) return;
    timers.push(setInterval(() => { if (!adBusy) refresh(); }, 4000));
    const every = (status.heartbeatEverySec || 0) * 1000; if (every > 0 && ["waiting", "offered", "reserved", "active"].includes(status.state)) timers.push(setInterval(() => { api("POST", "/premium/heartbeat", {}).catch(() => {}); }, Math.max(3000, every)));
    const secEl = ["active"].includes(status.state); if (secEl) { let left = status.secondsLeft; timers.push(setInterval(() => { left = Math.max(0, left - 1); const el = document.getElementById("left"); if (el) el.textContent = fmt(left); }, 1000)); }
  }
  function render(mode) {
    const hash = location.hash || ""; let body;
    const m = /^#reset=([A-Za-z0-9_-]{10,100})$/.exec(hash), v = /^#verify=([A-Za-z0-9_-]{10,100})$/.exec(hash);
    if (!me) { stop(); body = m ? resetView(m[1]) : authView(mode || "login", ""); }
    else body = h("div", {}, accountBar(), verifyBanner(), notice ? h("p", { class: noticeOk ? "ok" : "err", role: "alert", id: "notice" }, notice) : null, status ? premiumView() : h("p", { class: "mute" }, "Loading…"));
    root.replaceChildren(h("h1", {}, "Premium Content"), body); if (!me) googleInit(); if (me) schedule();
    if (v && !me) { /* verification handled in boot */ }
  }
  async function load() {
    try { const r = await api("GET", "/auth/me"); me = r.user; csrf = r.csrfToken; status = await api("GET", "/premium/status"); } catch (e) { me = null; }
    render();
  }
  async function boot() {
    try { cfg = await api("GET", "/config"); } catch (e) { root.replaceChildren(h("p", { class: "err" }, "The service is unavailable right now.")); return; }
    const v = /^#verify=([A-Za-z0-9_-]{10,100})$/.exec(location.hash || "");
    if (v) { try { await api("POST", "/auth/verify-email", { token: v[1] }); notice = "Email confirmed. Thank you!"; noticeOk = true; } catch (x) { notice = x.message; noticeOk = false; } history.replaceState(null, "", location.pathname); }
    await load();
  }
  boot();
})();
