"use strict";
/* ==========================================================
   Moonlight Valley — Movie Library: the DOM.
   A streaming-style browse/search UI for CinemaAdminLibrary (cinema/admin_library.js), mounted inside the
   existing #cin-stage wrapper (same reasoning as the co-op panel / chat — see cinema/ui.js's comment on
   #cin-stage). Everyone gets the browse grid + search + one-click play; the Add/Edit/Delete controls and the
   whole Add/Edit sheet only ever render when CinemaAdminLibrary.Store#isAdmin is true — and the server checks
   the real session cookie again on every write regardless (cinema/admin_library.js, api/library-save.js,
   api/library-delete.js), so hiding these buttons is a UI nicety, never the actual security boundary.
   ========================================================== */
const CinemaAdminLibraryUI = (() => {
  const C = CinemaCore;
  const $ = (r, s) => r.querySelector(s);
  const $$ = (r, s) => Array.from(r.querySelectorAll(s));
  const esc = (s) => String(s == null ? "" : s);
  const css = document.createElement("style");
  css.textContent = `
  #cin-lib { position: fixed; z-index: 42; inset: 0; background: radial-gradient(ellipse at 50% -10%, #241533 0%, #0b0712 60%, #060409 100%);
    color: #f1e6ff; font: 14px 'Trebuchet MS', sans-serif; display: flex; flex-direction: column; box-sizing: border-box; }
  #cin-lib[hidden] { display: none; }
  .clib-top { flex: 0 0 auto; padding: 16px 22px 10px; display: flex; align-items: center; gap: 14px; flex-wrap: wrap; border-bottom: 1px solid rgba(255,255,255,.08); }
  .clib-title { font-size: 21px; font-weight: 800; letter-spacing: .3px; margin: 0; background: linear-gradient(90deg,#ffd77a,#ff9fd0 60%,#9fd0ff); -webkit-background-clip: text; background-clip: text; color: transparent; }
  .clib-search { flex: 1 1 220px; position: relative; min-width: 140px; }
  .clib-search input { width: 100%; box-sizing: border-box; padding: 10px 14px 10px 34px; border-radius: 99px; border: 1px solid rgba(255,255,255,.14);
    background: rgba(255,255,255,.07); color: #fff; font: 14px 'Trebuchet MS', sans-serif; outline: none; }
  .clib-search input:focus { border-color: #b07cf6; background: rgba(255,255,255,.1); }
  .clib-search::before { content: "🔍"; position: absolute; left: 12px; top: 50%; transform: translateY(-50%); font-size: 13px; opacity: .7; pointer-events: none; }
  .clib-sel { background: rgba(255,255,255,.07); color: #e8dcff; border: 1px solid rgba(255,255,255,.14); border-radius: 8px; padding: 8px 10px; font: 13px 'Trebuchet MS', sans-serif; }
  .clib-add { border: 0; border-radius: 10px; padding: 10px 18px; font: 700 13px 'Trebuchet MS', sans-serif; cursor: pointer; color: #1b0f28;
    background: linear-gradient(90deg,#ffd77a,#ffb86c); box-shadow: 0 3px 14px rgba(255,184,108,.35); }
  .clib-add:hover { filter: brightness(1.06); }
  .clib-admin-btn { border: 1px solid rgba(255,255,255,.18); background: rgba(255,255,255,.06); color: #cbb8e8; border-radius: 8px; padding: 8px 12px; font: 700 12px 'Trebuchet MS', sans-serif; cursor: pointer; }
  .clib-admin-btn.on { background: linear-gradient(90deg,#6d4ee8,#b07cf6); color: #fff; border-color: transparent; }
  .clib-x { margin-left: auto; border: 1px solid rgba(255,255,255,.18); background: rgba(255,255,255,.06); color: #fff; border-radius: 8px; width: 34px; height: 34px; cursor: pointer; font-size: 15px; }
  .clib-x:hover { background: rgba(255,255,255,.14); }
  .clib-body { flex: 1 1 auto; overflow-y: auto; padding: 16px 22px 40px; }
  .clib-shelf-title { font-size: 14px; font-weight: 700; margin: 6px 0 10px; color: #e8dcff; display: flex; align-items: center; gap: 8px; }
  .clib-shelf { display: flex; gap: 12px; overflow-x: auto; padding-bottom: 14px; margin-bottom: 18px; scrollbar-width: thin; }
  .clib-shelf .clib-card { flex: 0 0 150px; }
  .clib-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(148px, 1fr)); gap: 16px 14px; }
  .clib-card { position: relative; cursor: pointer; border-radius: 10px; overflow: hidden; background: #15101f; box-shadow: 0 2px 10px rgba(0,0,0,.4);
    transition: transform .15s ease, box-shadow .15s ease; outline: 2px solid transparent; }
  .clib-card:hover, .clib-card:focus-visible { transform: translateY(-4px) scale(1.035); box-shadow: 0 12px 26px rgba(0,0,0,.55); outline-color: rgba(176,124,246,.6); z-index: 2; }
  .clib-poster { width: 100%; aspect-ratio: 2/3; object-fit: cover; display: block; background: linear-gradient(145deg,#3a2560,#19102b); }
  .clib-poster-ph { width: 100%; aspect-ratio: 2/3; display: flex; align-items: center; justify-content: center; text-align: center; padding: 10px; box-sizing: border-box;
    background: linear-gradient(145deg, var(--ph1,#5b3ea8), var(--ph2,#241540)); color: #fff; font-weight: 800; font-size: 15px; line-height: 1.25; }
  .clib-meta { padding: 8px 9px 10px; }
  .clib-meta h4 { margin: 0 0 3px; font-size: 12.5px; font-weight: 700; color: #fff; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .clib-meta .clib-sub { font-size: 10.5px; color: #b6a2d8; display: flex; justify-content: space-between; gap: 6px; }
  .clib-badge { position: absolute; top: 6px; left: 6px; background: rgba(0,0,0,.6); color: #fff; font-size: 10px; font-weight: 700; padding: 2px 7px; border-radius: 99px; backdrop-filter: blur(2px); }
  .clib-badge.cat { background: rgba(138,92,246,.85); }
  .clib-dur { position: absolute; bottom: 44px; right: 6px; background: rgba(0,0,0,.65); color: #fff; font-size: 10px; padding: 2px 6px; border-radius: 5px; font-variant-numeric: tabular-nums; }
  .clib-prog { position: absolute; left: 0; right: 0; bottom: 40px; height: 3px; background: rgba(255,255,255,.2); }
  .clib-prog i { display: block; height: 100%; background: linear-gradient(90deg,#ffd77a,#ff9fd0); }
  .clib-actions { position: absolute; top: 6px; right: 6px; display: flex; gap: 4px; opacity: 0; transition: opacity .12s; }
  .clib-card:hover .clib-actions, .clib-card:focus-within .clib-actions { opacity: 1; }
  .clib-ic { border: 0; width: 23px; height: 23px; border-radius: 6px; background: rgba(0,0,0,.65); color: #fff; font-size: 11px; cursor: pointer; line-height: 1; display: flex; align-items: center; justify-content: center; }
  .clib-ic:hover { background: rgba(0,0,0,.85); }
  .clib-ic.danger:hover { background: #9a2c3b; }
  .clib-confirm { position: absolute; inset: 0; background: rgba(10,6,16,.94); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; padding: 8px; text-align: center; z-index: 3; }
  .clib-confirm p { margin: 0; font-size: 11px; color: #f1e6ff; }
  .clib-confirm .row { display: flex; gap: 6px; }
  .clib-confirm button { border: 0; border-radius: 6px; padding: 5px 11px; font: 700 11px 'Trebuchet MS', sans-serif; cursor: pointer; }
  .clib-confirm .yes { background: #c3394b; color: #fff; } .clib-confirm .no { background: #e8dcff; color: #241540; }
  .clib-empty { text-align: center; padding: 60px 20px; color: #cbb8e8; }
  .clib-empty .big { font-size: 40px; margin-bottom: 10px; }
  .clib-empty .clib-add { margin-top: 14px; }

  /* ---- Add / Edit movie modal, and the (tiny) Admin login modal ---- */
  #cin-lib-edit, #cin-lib-login { position: fixed; z-index: 43; inset: 0; background: rgba(5,3,9,.72); display: flex; align-items: center; justify-content: center; padding: 16px; box-sizing: border-box; }
  #cin-lib-edit[hidden], #cin-lib-login[hidden] { display: none; }
  .clib-sheet { width: min(640px, 100%); max-height: calc(100vh - 32px); overflow-y: auto; background: #140d20; border: 1px solid rgba(255,255,255,.1);
    border-radius: 16px; padding: 20px 22px 22px; box-shadow: 0 20px 60px rgba(0,0,0,.6); color: #f1e6ff; }
  .clib-sheet.small { width: min(340px, 100%); }
  .clib-sheet h3 { margin: 0 0 14px; font-size: 18px; }
  .clib-field { margin-bottom: 13px; }
  .clib-field label { display: block; font-size: 11.5px; font-weight: 700; color: #cbb8e8; margin-bottom: 5px; text-transform: uppercase; letter-spacing: .04em; }
  .clib-field input[type=text], .clib-field input[type=password], .clib-field input[type=number], .clib-field input[type=url], .clib-field textarea, .clib-field select {
    width: 100%; box-sizing: border-box; padding: 9px 11px; border-radius: 8px; border: 1px solid rgba(255,255,255,.16); background: rgba(255,255,255,.06); color: #fff; font: 13.5px 'Trebuchet MS', sans-serif; }
  .clib-field textarea { resize: vertical; min-height: 54px; }
  .clib-field input:focus, .clib-field select:focus, .clib-field textarea:focus { outline: none; border-color: #b07cf6; background: rgba(255,255,255,.1); }
  .clib-row2 { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  .clib-src-tabs { display: flex; gap: 6px; margin-bottom: 10px; }
  .clib-src-tab { flex: 1; border: 1px solid rgba(255,255,255,.14); background: rgba(255,255,255,.04); color: #cbb8e8; padding: 8px; border-radius: 8px; cursor: pointer; font: 700 12px 'Trebuchet MS', sans-serif; }
  .clib-src-tab.on { background: linear-gradient(90deg,#8a5cf6,#c15cf6); color: #fff; border-color: transparent; }
  .clib-check-row { display: flex; gap: 8px; align-items: center; margin-top: 6px; flex-wrap: wrap; }
  .clib-check-row button { flex: 0 0 auto; border: 1px solid rgba(255,255,255,.18); background: rgba(255,255,255,.08); color: #fff; padding: 8px 12px; border-radius: 8px; font: 700 12px 'Trebuchet MS', sans-serif; cursor: pointer; }
  .clib-check-row button:disabled { opacity: .5; cursor: default; }
  .clib-verify { font-size: 12px; min-height: 16px; }
  .clib-verify.ok { color: #7fe6a0; } .clib-verify.bad { color: #ff9b9b; } .clib-verify.wait { color: #d9bd8c; }
  .clib-poster-pick { display: flex; gap: 10px; align-items: center; }
  .clib-poster-preview { width: 56px; height: 84px; border-radius: 6px; object-fit: cover; background: #241540; flex: 0 0 auto; }
  .clib-field .hint { font-size: 11px; color: #9a86c2; margin-top: 4px; }
  .clib-sub-grid { display: grid; grid-template-columns: 1fr auto; gap: 8px; align-items: end; }
  .clib-sheet-actions { display: flex; justify-content: flex-end; gap: 10px; margin-top: 18px; }
  .clib-btn { border: 0; border-radius: 9px; padding: 9px 18px; font: 700 13px 'Trebuchet MS', sans-serif; cursor: pointer; }
  .clib-btn.primary { background: linear-gradient(90deg,#ffd77a,#ffb86c); color: #1b0f28; }
  .clib-btn.ghost { background: rgba(255,255,255,.08); color: #fff; }
  .clib-btn:disabled { opacity: .5; cursor: default; }
  .clib-err { color: #ff9b9b; font-size: 12px; min-height: 16px; margin-top: 4px; }
  @media (max-width: 560px) {
    .clib-top { padding: 12px 12px 8px; } .clib-body { padding: 12px 12px 30px; }
    .clib-title { font-size: 17px; } .clib-row2 { grid-template-columns: 1fr; }
    .clib-grid { grid-template-columns: repeat(auto-fill, minmax(118px, 1fr)); gap: 12px 10px; }
  }
  `;
  document.head.appendChild(css);

  const el = (html) => { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content.firstChild; };
  const PH_COLORS = [["#6d4ee8", "#241540"], ["#e85e8f", "#2a1030"], ["#2fa88a", "#0f2a28"], ["#e8a23c", "#30200f"], ["#4ea0e8", "#0f1e30"]];
  const phColors = (seed) => PH_COLORS[Math.abs([...String(seed)].reduce((a, c) => a + c.charCodeAt(0), 0)) % PH_COLORS.length];
  const fmtDur = (s) => { if (!s) return ""; s = Math.round(s); const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60); return h ? `${h}h ${m}m` : `${m}m`; };
  const sourceUrl = CinemaAdminLibrary.sourceUrl;

  class LibraryUI {
    // headerMount: the existing Watch Together panel's header row (cin-panel's .cin-head) — the Library button
    // lives there, next to Chat / Fullscreen / Close, so it only ever appears while inside the Cinema Room with
    // that panel open (it inherits that panel's own button styling automatically, being a DOM descendant of it).
    constructor({ library, getSession, getUI, self, stage, headerMount, headerAnchor }) {
      this.lib = library; this.getSession = getSession; this.getUI = getUI; this.self = self;
      this.open = false; this.query = ""; this.category = ""; this.sort = "recent";
      this.editing = null; this._trackMovie = null; this._trackAt = 0;

      this.btn = el(`<button id="cin-lib-btn" class="alt" title="Movie Library" aria-label="Open movie library">🎬 Library</button>`);
      if (headerMount) headerMount.insertBefore(this.btn, headerAnchor || null);
      this.panel = el(`<div id="cin-lib" role="dialog" aria-label="Movie Library" hidden>
        <div class="clib-top">
          <h2 class="clib-title">Cinema Library</h2>
          <div class="clib-search"><input id="clib-q" type="text" placeholder="Search title, category, year…" maxlength="120" autocomplete="off"></div>
          <select id="clib-cat" class="clib-sel" aria-label="Category"><option value="">All categories</option></select>
          <select id="clib-sort" class="clib-sel" aria-label="Sort"><option value="recent">Recently added</option><option value="title">Title A–Z</option></select>
          <button class="clib-add" id="clib-add-btn" hidden>+ Add Movie</button>
          <button class="clib-admin-btn" id="clib-admin-btn">🔑 Admin</button>
          <button class="clib-x" id="clib-close" title="Close" aria-label="Close">✕</button>
        </div>
        <div class="clib-body"><div id="clib-content"></div></div>
      </div>`);
      this.editPanel = el(`<div id="cin-lib-edit" hidden></div>`);
      this.loginPanel = el(`<div id="cin-lib-login" hidden></div>`);
      stage.append(this.panel, this.editPanel, this.loginPanel);
      this._wire();
      this.lib.onChange(() => { this._syncAdminUi(); if (this.open) this._renderGrid(); });
      // Deliberately lazy: a live Ably socket + the Admin whoami check only start the first time a player
      // actually opens the library — not for every single player on every visit to the cinema (most never
      // touch it), and so a copy of the game with no real network path to Ably never attempts one.
    }

    _wire() {
      const p = this.panel, q = (s) => $(p, s);
      for (const n of [this.panel, this.editPanel, this.loginPanel]) { n.addEventListener("wheel", (e) => e.stopPropagation(), { passive: true }); n.addEventListener("mousedown", (e) => e.stopPropagation()); n.addEventListener("keydown", (e) => e.stopPropagation()); }
      this.btn.addEventListener("click", () => this.toggle());
      q("#clib-close").addEventListener("click", () => this.close(true));
      q("#clib-add-btn").addEventListener("click", () => this.openEdit(null));
      q("#clib-admin-btn").addEventListener("click", () => this.lib.isAdmin ? this._signOut() : this._openLogin());
      q("#clib-q").addEventListener("input", (e) => { this.query = e.target.value; this._renderGrid(); });
      q("#clib-q").addEventListener("keydown", (e) => { if (e.key === "Enter") e.preventDefault(); });
      q("#clib-cat").addEventListener("change", (e) => { this.category = e.target.value; this._renderGrid(); });
      q("#clib-sort").addEventListener("change", (e) => { this.sort = e.target.value; this._renderGrid(); });
    }
    _syncAdminUi() {
      const p = this.panel;
      $(p, "#clib-add-btn").hidden = !this.lib.isAdmin;
      const b = $(p, "#clib-admin-btn"); b.classList.toggle("on", this.lib.isAdmin); b.textContent = this.lib.isAdmin ? "🔑 Admin (sign out)" : "🔑 Admin";
    }
    async _signOut() { await this.lib.logout(); this._syncAdminUi(); this._renderGrid(); if (window.game) window.game.showMessage("Signed out of Admin.", 2000); }

    toggle() { this.open ? this.close(true) : this.openLib(); }
    openLib() {
      if (this.open) return;
      this.open = true; this.panel.hidden = false;
      const ui = this.getUI();
      if (ui) { if (ui.cinOpen) ui.close(); ui.libOpen = true; ui.onLibEscape = () => this._onEscape(); }
      const g = window.game; if (g && g.input) { g.input.down.clear(); g.input.pressed.clear(); }
      if (!this._inited) { this._inited = true; this.lib.whoami().then(() => this._syncAdminUi()); this.lib.startLive(); }
      this._fillCategories(); this._renderGrid(); this.lib.refresh().then(() => { this._fillCategories(); this._renderGrid(); });
      setTimeout(() => $(this.panel, "#clib-q").focus(), 0);
    }
    _onEscape() { if (!this.loginPanel.hidden) return this.closeLogin(); if (!this.editPanel.hidden) return this.closeEdit(); this.close(true); }
    close(reopenCinPanel) {
      if (!this.open) return;
      this.open = false; this.panel.hidden = true; this.closeEdit(); this.closeLogin();
      const ui = this.getUI(); if (ui) { ui.libOpen = false; ui.onLibEscape = null; }
      const g = window.game; if (g && g.input) { g.input.down.clear(); g.input.pressed.clear(); }
      if (reopenCinPanel) { if (ui && !ui.cinOpen) ui.open(); }
    }

    _fillCategories() {
      const sel = $(this.panel, "#clib-cat"); const cur = sel.value;
      sel.innerHTML = '<option value="">All categories</option>' + this.lib.categories.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join("");
      if ([...sel.options].some((o) => o.value === cur)) sel.value = cur; else this.category = "";
    }

    /* ---------- grid ---------- */
    _renderGrid() {
      const host = $(this.panel, "#clib-content"); host.innerHTML = "";
      if (!this.lib.configured) { host.appendChild(this._notConfigured()); return; }
      const showShelves = !this.query && !this.category;
      if (showShelves) {
        const cw = this.lib.continueWatching(8);
        if (cw.length) host.appendChild(this._shelf("Continue Watching", cw.map((x) => x.m)));
        const recent = this.lib.recentlyAdded(10);
        if (recent.length) host.appendChild(this._shelf("Recently Added", recent));
      }
      const list = this.lib.list({ query: this.query, category: this.category, sort: this.sort });
      if (!list.length) { host.appendChild(this._empty()); return; }
      const label = document.createElement("div"); label.className = "clib-shelf-title"; label.textContent = showShelves ? "All Movies" : (this.query ? `Results for “${this.query}”` : "Library");
      host.appendChild(label);
      const grid = document.createElement("div"); grid.className = "clib-grid";
      for (const m of list) grid.appendChild(this._card(m));
      host.appendChild(grid);
    }
    _notConfigured() {
      const d = document.createElement("div"); d.className = "clib-empty";
      d.innerHTML = `<div class="big">🎬</div><div>The Movie Library isn't set up for this copy of the game yet.<br>The site owner needs to add a database connection and an Admin password (see MOVIE-LIBRARY-ADMIN-SETUP.md).</div>`;
      return d;
    }
    _shelf(title, movies) {
      const wrap = document.createElement("div");
      const h = document.createElement("div"); h.className = "clib-shelf-title"; h.textContent = title; wrap.appendChild(h);
      const row = document.createElement("div"); row.className = "clib-shelf"; for (const m of movies) row.appendChild(this._card(m)); wrap.appendChild(row);
      return wrap;
    }
    _empty() {
      const q = this.query;
      const d = document.createElement("div"); d.className = "clib-empty";
      d.innerHTML = `<div class="big">🎞️</div><div>${q ? `No movies match “${esc(q)}”.` : "The library is empty."}</div>`;
      if (this.lib.isAdmin) { const b = document.createElement("button"); b.className = "clib-add"; b.textContent = "+ Add Movie"; b.addEventListener("click", () => this.openEdit(null)); d.appendChild(b); }
      return d;
    }
    _card(m) {
      const card = document.createElement("div"); card.className = "clib-card"; card.tabIndex = 0;
      const prog = this.lib.getProgress(m);
      const [c1, c2] = phColors(m.id);
      const posterHtml = m.poster ? `<img class="clib-poster" src="${esc(m.poster)}" alt="" loading="lazy">` : `<div class="clib-poster-ph" style="--ph1:${c1};--ph2:${c2}">${esc(m.title).slice(0, 48)}</div>`;
      card.innerHTML = `${posterHtml}
        <span class="clib-badge cat">${esc(m.category)}</span>
        ${m.durationSec ? `<span class="clib-dur">${fmtDur(m.durationSec)}</span>` : ""}
        ${prog ? `<div class="clib-prog"><i style="width:${Math.min(100, Math.round(prog.pos / prog.dur * 100))}%"></i></div>` : ""}
        <div class="clib-meta"><h4>${esc(m.title)}</h4><div class="clib-sub"><span>${m.year || ""}</span><span>${m.provider === "gdrive" ? "Drive" : m.provider === "direct" ? "Link" : "YouTube"}</span></div></div>
        ${this.lib.isAdmin ? `<div class="clib-actions"><button class="clib-ic" data-act="edit" title="Edit">✎</button><button class="clib-ic danger" data-act="del" title="Delete">🗑</button></div>` : ""}`;
      card.addEventListener("click", (e) => { if (e.target.closest(".clib-ic") || e.target.closest(".clib-confirm")) return; this.play(m); });
      card.addEventListener("keydown", (e) => { if (e.key === "Enter") this.play(m); });
      const editBtn = card.querySelector('[data-act="edit"]'); if (editBtn) editBtn.addEventListener("click", (e) => { e.stopPropagation(); this.openEdit(m); });
      const delBtn = card.querySelector('[data-act="del"]'); if (delBtn) delBtn.addEventListener("click", (e) => { e.stopPropagation(); this._confirmDelete(card, m); });
      return card;
    }
    _confirmDelete(card, m) {
      if (card.querySelector(".clib-confirm")) return;
      const box = el(`<div class="clib-confirm"><p>Delete "${esc(m.title).slice(0, 40)}"?</p><div class="row"><button class="yes">Delete</button><button class="no">Cancel</button></div></div>`);
      box.querySelector(".yes").addEventListener("click", async (e) => { e.stopPropagation(); const r = await this.lib.deleteMovie(m.id); if (!r.ok && window.game) window.game.showMessage(r.error || "Couldn't delete that movie.", 2600); this._fillCategories(); this._renderGrid(); });
      box.querySelector(".no").addEventListener("click", (e) => { e.stopPropagation(); box.remove(); });
      card.appendChild(box);
    }

    /* ---------- one-click play: hands off to the EXISTING session + UI, never a new player ---------- */
    async play(m) {
      const ui = this.getUI(), session = this.getSession();
      this.close();
      ui.open();
      ui.uiMsg = null; ui.refresh();
      const r = await session.loadVideo(sourceUrl(m));
      if (!r.ok) { ui.uiMsg = { text: r.error, kind: r.kind === "config" ? "config" : "unsupported" }; ui.refresh(); return; }
      this._trackMovie = m; this._trackAt = 0;
      this._applyWhenReady(m);
    }
    _applyWhenReady(m) {
      const session = this.getSession();
      let tries = 0;
      const unsub = session.onChange(() => {
        tries++;
        if (session.adapterStatus === "failed" || tries > 400) { unsub(); return; }
        if (session.adapterStatus !== "ready" || session.loadedVideo !== m.videoId) return;
        unsub();
        const prog = this.lib.getProgress(m);
        if (prog && prog.pos > 3 && session.adapter && session.adapter.seek) { try { session.adapter.seek(prog.pos); } catch (e) { /* ignore */ } }
        if (m.subtitle && m.subtitle.enabled !== false) this._applySubtitle(session, m);
        const res = session.play();
        if (res && res.ok === false && window.game) window.game.showMessage(res.error, 2600);
        this._startProgressTracking(m);
      });
    }
    async _applySubtitle(session, m) {
      const ad = session.adapter; if (!ad || !ad.addSubtitles) return;
      const sub = m.subtitle;
      try {
        if (sub.kind === "file" && sub.vtt) { ad.addSubtitles(sub.vtt, sub.label || "Subtitles"); return; }
        if (sub.kind === "url" && sub.url) {
          const res = await fetch(sub.url); if (!res.ok) throw new Error();
          const text = await res.text();
          const vtt = /^WEBVTT/.test(text.trim()) ? text : C.srtToVtt(text);
          if (vtt) ad.addSubtitles(vtt, sub.label || "Subtitles");
        }
      } catch (e) { if (window.game) window.game.showMessage("Couldn't load this movie's subtitles (the link may be unreachable or blocked by the host).", 3000); }
    }
    _startProgressTracking(m) {
      const session = this.getSession();
      if (this._untrack) this._untrack();
      this._untrack = session.onChange(() => {
        if (this._trackMovie !== m || session.loadedVideo !== m.videoId) return;
        const now = performance.now(); if (now - this._trackAt < 4000) return; this._trackAt = now;
        const i = session.info(); if (i.duration > 0) this.lib.saveProgress(m, i.time, i.duration);
      });
    }

    /* ---------- Admin login ---------- */
    _openLogin() {
      this.loginPanel.innerHTML = "";
      this.loginPanel.appendChild(el(`<div class="clib-sheet small">
        <h3>Admin sign-in</h3>
        <div class="clib-field"><label>Password</label><input id="clib-admin-pw" type="password" autocomplete="current-password"></div>
        <div class="clib-err" id="clib-admin-err"></div>
        <div class="clib-sheet-actions"><button type="button" class="clib-btn ghost" id="clib-admin-cancel">Cancel</button><button type="button" class="clib-btn primary" id="clib-admin-go">Sign in</button></div>
      </div>`));
      this.loginPanel.hidden = false;
      const q = (s) => $(this.loginPanel, s);
      const go = async () => {
        const pw = q("#clib-admin-pw").value; if (!pw) return;
        q("#clib-admin-go").disabled = true;
        const r = await this.lib.login(pw);
        q("#clib-admin-go").disabled = false;
        if (!r.ok) { q("#clib-admin-err").textContent = r.error || "Couldn't sign in."; return; }
        this.closeLogin(); this._syncAdminUi(); this._fillCategories(); this._renderGrid();
        if (window.game) window.game.showMessage("Signed in as Admin.", 2000);
      };
      q("#clib-admin-cancel").addEventListener("click", () => this.closeLogin());
      q("#clib-admin-go").addEventListener("click", go);
      q("#clib-admin-pw").addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
      this.loginPanel.addEventListener("mousedown", (e) => { if (e.target === this.loginPanel) this.closeLogin(); });
      setTimeout(() => q("#clib-admin-pw").focus(), 0);
    }
    closeLogin() { this.loginPanel.hidden = true; }

    /* ---------- add / edit modal (Admin only — the open-edit entry points are themselves admin-gated above) ---------- */
    openEdit(movie) {
      this.editing = movie ? movie.id : null;
      this._srcTab = movie ? movie.provider : "gdrive";
      this._verified = movie ? { ok: true } : null;
      this._posterData = movie ? movie.poster : "";
      this._subData = movie ? movie.subtitle : null;
      this._renderEditSheet(movie);
      this.editPanel.hidden = false;
      const g = window.game; if (g && g.input) { g.input.down.clear(); g.input.pressed.clear(); }
    }
    closeEdit() { this.editPanel.hidden = true; this.editing = null; }
    _renderEditSheet(movie) {
      const m = movie || {};
      this.editPanel.innerHTML = "";
      this.editPanel.appendChild(el(`<div class="clib-sheet">
        <h3>${this.editing ? "Edit Movie" : "Add Movie"}</h3>
        <div class="clib-field"><label>Video Source</label>
          <div class="clib-src-tabs">
            <button type="button" class="clib-src-tab ${this._srcTab === "gdrive" ? "on" : ""}" data-src="gdrive">Google Drive</button>
            <button type="button" class="clib-src-tab ${this._srcTab === "direct" ? "on" : ""}" data-src="direct">Direct Video Link</button>
          </div>
          <input id="clib-src-url" type="text" placeholder="${this._srcTab === "gdrive" ? "Paste a Google Drive share link…" : "Paste a direct .mp4 / .webm / .ogg / .mov link…"}" value="${this.editing ? esc(sourceUrl(m)) : ""}" autocomplete="off" spellcheck="false">
          <div class="clib-check-row"><button type="button" id="clib-check">Check link</button><button type="button" id="clib-preview">▶ Preview</button><span class="clib-verify" id="clib-verify">${this.editing ? "Currently set — check again if you change it." : ""}</span></div>
        </div>
        <div class="clib-field"><label>Title</label><input id="clib-f-title" type="text" maxlength="120" value="${esc(m.title || "")}" placeholder="Movie title"></div>
        <div class="clib-field"><label>Description</label><textarea id="clib-f-desc" maxlength="500" placeholder="What's it about?">${esc(m.desc || "")}</textarea></div>
        <div class="clib-row2">
          <div class="clib-field"><label>Category</label><input id="clib-f-cat" list="clib-cat-list" type="text" maxlength="40" value="${esc(m.category || "")}" placeholder="Movie, Documentary, Anime…"><datalist id="clib-cat-list">${this.lib.categories.map((c) => `<option value="${esc(c)}">`).join("")}</datalist></div>
          <div class="clib-field"><label>Release year (optional)</label><input id="clib-f-year" type="number" min="1870" max="2200" value="${m.year || ""}" placeholder="2024"></div>
        </div>
        <div class="clib-field"><label>Poster</label>
          <div class="clib-poster-pick"><img class="clib-poster-preview" id="clib-poster-prev" src="${this._posterData || ""}" style="${this._posterData ? "" : "display:none"}">
            <input id="clib-f-poster-url" type="text" placeholder="Poster image URL (https://…)" value="${/^https:/.test(this._posterData || "") ? esc(this._posterData) : ""}" style="flex:1">
            <input id="clib-f-poster-file" type="file" accept="image/*" hidden><button type="button" id="clib-poster-pick-btn" class="clib-btn ghost">Upload</button></div>
          <div class="hint">Uploaded images are resized and stored in the central library — every player sees the same poster.</div>
        </div>
        <div class="clib-field"><label>Subtitles</label>
          <select id="clib-sub-kind" class="clib-sel" style="width:100%;margin-bottom:8px">
            <option value="none" ${!this._subData ? "selected" : ""}>None</option>
            <option value="url" ${this._subData && this._subData.kind === "url" ? "selected" : ""}>Subtitle link (.srt/.vtt URL)</option>
            <option value="file" ${this._subData && this._subData.kind === "file" ? "selected" : ""}>Upload a .srt/.vtt file</option>
          </select>
          <div id="clib-sub-fields"></div>
        </div>
        <div class="clib-err" id="clib-err"></div>
        <div class="clib-sheet-actions"><button type="button" class="clib-btn ghost" id="clib-cancel">Cancel</button><button type="button" class="clib-btn primary" id="clib-save">${this.editing ? "Save Changes" : "Add to Library"}</button></div>
      </div>`));
      this._wireEditSheet();
      this._renderSubFields();
    }
    _wireEditSheet() {
      const p = this.editPanel, q = (s) => $(p, s);
      q("#clib-cancel").addEventListener("click", () => this.closeEdit());
      this.editPanel.addEventListener("mousedown", (e) => { if (e.target === this.editPanel) this.closeEdit(); });
      $$(p, ".clib-src-tab").forEach((b) => b.addEventListener("click", () => { this._srcTab = b.dataset.src; this._verified = null; this._renderEditSheet(this.editing ? this.lib.get(this.editing) : null); }));
      q("#clib-check").addEventListener("click", () => this._checkLink());
      q("#clib-preview").addEventListener("click", () => this._previewLink());
      q("#clib-f-poster-url").addEventListener("input", (e) => { const v = e.target.value.trim(); if (/^https:\/\//.test(v)) { this._posterData = v; const im = q("#clib-poster-prev"); im.src = v; im.style.display = ""; } });
      q("#clib-poster-pick-btn").addEventListener("click", () => q("#clib-f-poster-file").click());
      q("#clib-f-poster-file").addEventListener("change", (e) => this._onPosterFile(e));
      q("#clib-sub-kind").addEventListener("change", () => this._renderSubFields());
      q("#clib-save").addEventListener("click", () => this._save());
    }
    _renderSubFields() {
      const p = this.editPanel, q = (s) => $(p, s), kind = q("#clib-sub-kind").value, host = q("#clib-sub-fields");
      const s = this._subData || {};
      if (kind === "none") { host.innerHTML = ""; return; }
      if (kind === "url") {
        host.innerHTML = `<div class="clib-sub-grid"><input id="clib-sub-url" type="text" placeholder="https://…/subtitles.vtt" value="${s.kind === "url" ? esc(s.url) : ""}"></div>
          <div class="clib-row2" style="margin-top:8px"><input id="clib-sub-lang" type="text" maxlength="12" placeholder="Language (e.g. en)" value="${s.lang && s.kind === "url" ? esc(s.lang) : ""}"><input id="clib-sub-label" type="text" maxlength="60" placeholder="Label (e.g. English)" value="${s.label && s.kind === "url" ? esc(s.label) : ""}"></div>`;
      } else {
        host.innerHTML = `<input id="clib-sub-file" type="file" accept=".srt,.vtt,text/vtt,application/x-subrip">
          <div class="clib-row2" style="margin-top:8px"><input id="clib-sub-lang" type="text" maxlength="12" placeholder="Language (e.g. en)" value="${s.lang && s.kind === "file" ? esc(s.lang) : ""}"><input id="clib-sub-label" type="text" maxlength="60" placeholder="Label (e.g. English)" value="${s.label && s.kind === "file" ? esc(s.label) : ""}"></div>
          <div class="hint" id="clib-sub-file-msg">${s.kind === "file" && s.vtt ? "A subtitle file is already attached — pick a new one to replace it." : ""}</div>`;
        $(this.editPanel, "#clib-sub-file").addEventListener("change", (e) => this._onSubFile(e));
      }
    }
    async _onPosterFile(e) {
      const f = e.target.files && e.target.files[0]; e.target.value = ""; if (!f) return;
      if (!/^image\//.test(f.type)) return this._editErr("Pick an image file for the poster.");
      try {
        const data = await resizeImage(f, 300, 450, 0.82);
        this._posterData = data;
        const q = (s) => $(this.editPanel, s); q("#clib-poster-prev").src = data; q("#clib-poster-prev").style.display = ""; q("#clib-f-poster-url").value = "";
      } catch (err) { this._editErr("Couldn't read that image."); }
    }
    async _onSubFile(e) {
      const f = e.target.files && e.target.files[0]; e.target.value = ""; if (!f) return;
      if (!/\.(srt|vtt)$/i.test(f.name)) return this._editErr("Use a .srt or .vtt subtitle file.");
      if (f.size > 2 * 1024 * 1024) return this._editErr("That subtitle file is too big (over 2 MB).");
      let buf; try { buf = await f.arrayBuffer(); } catch (x) { return this._editErr("Couldn't read that file."); }
      let text; try { text = new TextDecoder("utf-8", { fatal: true }).decode(buf); } catch (x) { text = new TextDecoder("windows-1252").decode(buf); }
      const vtt = C.srtToVtt(text); if (!vtt) return this._editErr("Couldn't find any subtitles in that file.");
      this._pendingSubVtt = vtt;
      const msg = $(this.editPanel, "#clib-sub-file-msg"); if (msg) msg.textContent = `"${f.name}" ready (${Math.round(vtt.length / 1024)} KB).`;
      this._editErr("");
    }
    _editErr(t) { const e = $(this.editPanel, "#clib-err"); if (e) e.textContent = t || ""; }

    async _checkLink() {
      const p = this.editPanel, q = (s) => $(p, s), url = q("#clib-src-url").value.trim(), v = q("#clib-verify");
      v.className = "clib-verify wait"; v.textContent = "Checking…"; q("#clib-check").disabled = true;
      try {
        if (this._srcTab === "gdrive") {
          const parsed = C.parseDrive(url); if (!parsed.ok) { v.className = "clib-verify bad"; v.textContent = parsed.error || "Not a Drive video link."; return; }
          const avail = CinemaDrive.available(); if (!avail.ok) { v.className = "clib-verify bad"; v.textContent = avail.error; return; }
          let token; try { token = await CinemaDrive.getToken({ interactive: true }); } catch (e) { v.className = "clib-verify bad"; v.textContent = (e && e.message) || "Sign-in failed."; return; }
          const meta = await CinemaDrive.fetchMeta(parsed.videoId, token);
          this._verified = { ok: true, provider: "gdrive", videoId: parsed.videoId, name: meta.name, durationSec: meta.durationMs ? meta.durationMs / 1000 : 0 };
          v.className = "clib-verify ok"; v.textContent = `✓ Verified playable — "${meta.name}"${meta.durationMs ? " (" + fmtDur(meta.durationMs / 1000) + ")" : ""}`;
          if (!q("#clib-f-title").value) q("#clib-f-title").value = meta.name.replace(/\.[a-z0-9]{2,4}$/i, "");
        } else {
          const parsed = C.parseDirectVideo(url); if (!parsed.ok) { v.className = "clib-verify bad"; v.textContent = parsed.error; return; }
          this._verified = { ok: true, provider: "direct", videoId: parsed.videoId, durationSec: 0 };
          try {
            const res = await fetch(parsed.videoId, { method: "HEAD" });
            if (res.ok && /^video\//i.test(res.headers.get("content-type") || "")) { v.className = "clib-verify ok"; v.textContent = "✓ Verified reachable — the server confirms this is a video."; }
            else if (res.ok) { v.className = "clib-verify wait"; v.textContent = "Link is reachable but didn't report a video type — it may still play when clicked."; }
            else { v.className = "clib-verify bad"; v.textContent = `The server replied with an error (HTTP ${res.status}). Double-check the link.`; this._verified.ok = false; }
          } catch (e) { v.className = "clib-verify wait"; v.textContent = "Couldn't verify from here (often a cross-site/CORS restriction some hosts apply) — it may still play when clicked."; }
        }
      } finally { q("#clib-check").disabled = false; }
    }
    // "Preview movies before publishing": plays the pasted link right now, through the SAME existing
    // session/player, without saving anything — so the Admin can check picture/subtitles before anyone sees it.
    async _previewLink() {
      const p = this.editPanel, q = (s) => $(p, s), url = q("#clib-src-url").value.trim();
      const parsed = this._srcTab === "gdrive" ? C.parseDrive(url) : C.parseDirectVideo(url);
      if (!parsed.ok) return this._editErr(parsed.error || "Paste a video link first.");
      const session = this.getSession(), ui = this.getUI();
      this.closeEdit(); this.close();
      ui.open(); ui.uiMsg = null; ui.refresh();
      const r = await session.loadVideo(url);
      if (!r.ok) { ui.uiMsg = { text: r.error, kind: "unsupported" }; ui.refresh(); return; }
      if (window.game) window.game.showMessage("Previewing — this isn't saved to the library yet.", 2600);
    }

    async _save() {
      const p = this.editPanel, q = (s) => $(p, s);
      const url = q("#clib-src-url").value.trim();
      let parsed = this._srcTab === "gdrive" ? C.parseDrive(url) : C.parseDirectVideo(url);
      if (!this.editing && !url) return this._editErr("Paste a video link first.");
      if (url && !parsed.ok) return this._editErr(parsed.error);
      const title = q("#clib-f-title").value.trim();
      if (!title) return this._editErr("Give the movie a title.");
      const subKind = q("#clib-sub-kind").value;
      let subtitle = null;
      if (subKind === "url") { const su = q("#clib-sub-url").value.trim(); if (su) subtitle = { kind: "url", url: su, lang: q("#clib-sub-lang").value.trim(), label: q("#clib-sub-label").value.trim() || "Subtitles", enabled: true }; }
      else if (subKind === "file") { const vtt = this._pendingSubVtt || (this._subData && this._subData.kind === "file" ? this._subData.vtt : ""); if (vtt) subtitle = { kind: "file", vtt, lang: q("#clib-sub-lang").value.trim(), label: q("#clib-sub-label").value.trim() || "Subtitles", enabled: true }; }
      const existing = this.editing ? this.lib.get(this.editing) : null;
      const data = {
        id: this.editing || undefined,
        provider: parsed && parsed.ok ? parsed.provider : (existing ? existing.provider : undefined),
        videoId: parsed && parsed.ok ? parsed.videoId : (existing ? existing.videoId : undefined),
        title, desc: q("#clib-f-desc").value.trim(), category: q("#clib-f-cat").value.trim(),
        year: q("#clib-f-year").value ? parseInt(q("#clib-f-year").value, 10) : null,
        poster: this._posterData || "", durationSec: this._verified && this._verified.durationSec ? this._verified.durationSec : (existing ? existing.durationSec : 0),
        subtitle,
      };
      q("#clib-save").disabled = true;
      const r = await this.lib.saveMovie(data);
      q("#clib-save").disabled = false;
      if (!r.ok) return this._editErr(r.error || "Couldn't save that movie.");
      this.closeEdit();
      this._fillCategories(); this._renderGrid();
      if (window.game) window.game.showMessage(this.editing ? `Saved "${title}"` : `Added "${title}" to the library`, 2200);
    }
  }

  function resizeImage(file, maxW, maxH, quality) {
    return new Promise((resolve, reject) => {
      const img = new Image(), url = URL.createObjectURL(file);
      img.onload = () => {
        URL.revokeObjectURL(url);
        let w = img.naturalWidth, h = img.naturalHeight;
        const scale = Math.min(1, maxW / w, maxH / h); w = Math.round(w * scale); h = Math.round(h * scale);
        const cv = document.createElement("canvas"); cv.width = w; cv.height = h;
        const ctx = cv.getContext("2d"); ctx.drawImage(img, 0, 0, w, h);
        try { resolve(cv.toDataURL("image/jpeg", quality)); } catch (e) { reject(e); }
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("bad image")); };
      img.src = url;
    });
  }

  return { LibraryUI, sourceUrl };
})();
