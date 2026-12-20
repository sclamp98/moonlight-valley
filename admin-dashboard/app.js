"use strict";
/* Moonlight Arena administration dashboard: ten sections, all backed by /api/v1. */
(function () {
  const { h, get, post, put, del, act } = window.MV, MV = window.MV;
  const root = document.getElementById("app");
  const SECTIONS = [
    ["overview", "Overview"], ["library", "Movie Library"], ["premium", "Premium Access"], ["providers", "Provider Management"], ["pool", "Session Pool"],
    ["queue", "Waiting Queue"], ["analytics", "Analytics"], ["ads", "Advertising Settings"], ["users", "Users and Activity"], ["system", "Security and System Settings"],
  ];
  let timer = null, current = null;

  /* ------------------------------------------------------------ shell */
  function renderLogin(msg) {
    clearInterval(timer); MV.csrf = null;
    const err = h("div", { class: "err", role: "alert", id: "login-error" }, msg || "");
    const email = h("input", { type: "email", name: "email", required: true, autocomplete: "username", id: "login-email" });
    const pass = h("input", { type: "password", name: "password", required: true, autocomplete: "current-password", id: "login-password" });
    const btn = h("button", { type: "submit", id: "login-submit" }, "Sign in");
    const form = h("form", { onsubmit: async (e) => {
      e.preventDefault(); err.textContent = ""; btn.disabled = true;
      try { const r = await MV.api("POST", "/admin/auth/login", { email: email.value, password: pass.value }); MV.csrf = r.csrfToken; MV.admin = r.admin; boot(); }
      catch (x) { err.textContent = x.status === 503 ? "The server isn't installed yet. See docs/INSTALL.md." : x.message; btn.disabled = false; pass.value = ""; }
    } }, h("h1", {}, "Moonlight Arena"), h("p", { class: "hint" }, "Administrator sign-in"),
      h("label", { class: "f" }, h("span", {}, "Email"), email), h("label", { class: "f" }, h("span", {}, "Password"), pass), err, btn);
    root.replaceChildren(h("div", { class: "login" }, form));
  }
  MV.onSignedOut = () => { if (document.getElementById("login-email")) return; renderLogin("Your session ended. Sign in again."); };

  function shell() {
    const nav = h("nav", { class: "side", "aria-label": "Sections" }, h("div", { class: "brand" }, "🌙 Moonlight Arena"),
      SECTIONS.map(([id, label]) => h("a", { href: "#/" + id, "data-s": id }, label)),
      h("div", { class: "foot" }, h("div", {}, MV.admin ? MV.admin.email : ""), h("button", { class: "ghost sm", id: "logout", onclick: async () => { try { await post("/admin/auth/logout"); } catch (e) { /* already out */ } renderLogin("Signed out."); } }, "Sign out")));
    const main = h("main", { id: "main", tabindex: "-1" });
    root.replaceChildren(h("div", { class: "layout" }, nav, main)); return main;
  }

  async function route() {
    const id = (location.hash.replace(/^#\//, "") || "overview").split("?")[0]; const sec = SECTIONS.find((s) => s[0] === id) || SECTIONS[0];
    clearInterval(timer); current = sec[0];
    document.querySelectorAll("nav.side a").forEach((a) => a.classList.toggle("on", a.dataset.s === sec[0]));
    const main = document.getElementById("main"); document.title = sec[1] + " · Moonlight Arena Admin";
    const render = async () => {
      const my = sec[0];
      try { const node = await VIEWS[my](); if (current === my) main.replaceChildren(h("h1", {}, sec[1]), node); }
      catch (e) { if (current === my) main.replaceChildren(h("h1", {}, sec[1]), h("div", { class: "card err", role: "alert" }, e.message)); }
    };
    MV.refresh = render; await render();
    if (["overview", "queue", "pool"].includes(sec[0])) timer = setInterval(() => { if (!document.querySelector(".modal-bg")) render(); }, 10000);
  }

  async function boot() {
    try { const me = await get("/admin/auth/me"); MV.csrf = me.csrfToken; MV.admin = me.admin; } catch (e) { return renderLogin(); }
    shell(); window.addEventListener("hashchange", route); route();
  }

  const stat = (n, label) => h("div", { class: "stat" }, h("b", {}, n == null ? "—" : n), h("span", {}, label));
  const refresh = () => MV.refresh();

  /* ------------------------------------------------------------ 1 overview */
  async function overview() {
    const [o, st] = await Promise.all([get("/admin/overview"), get("/admin/system/status")]);
    const c = o.counts, p = o.premium;
    return h("div", {},
      st.warnings.length ? h("div", { class: "card" }, h("h3", {}, "Attention"), st.warnings.map((w) => h("div", { class: "err" }, "⚠ " + w))) : null,
      h("div", { class: "grid" }, stat(c.users, "Active users"), stat(c.new_users_7d, "New users (7 days)"), stat(c.movies_published, "Published movies"), stat(c.movies_draft, "Draft movies"),
        stat(p.active + " / " + p.capacity.total, "Premium sessions in use"), stat(p.queueLength, "Waiting in queue"), stat(c.ads_verified_24h, "Ads verified (24h)"), stat(c.ads_failed_24h, "Ads failed (24h)"), stat(c.plays_24h, "Library plays (24h)")),
      h("div", { class: "row2", style: "margin-top:1rem" },
        h("div", { class: "card" }, h("h3", {}, "System"), h("dl", { class: "kv" },
          h("dt", {}, "Database"), h("dd", {}, MV.pill(st.database.ok ? "ok" : "down", st.database.ok ? "ok" : "bad"), " " + st.database.latencyMs + " ms, schema " + st.database.migration),
          h("dt", {}, "Maintenance"), h("dd", {}, st.maintenanceStale ? MV.pill("stale", "warn") : MV.pill("running", "ok")),
          h("dt", {}, "Backups"), h("dd", {}, st.backupStale ? MV.pill("none in 8 days", "warn") : MV.pill("recent", "ok")),
          h("dt", {}, "Storage (R2)"), h("dd", {}, st.integrations.r2 ? MV.pill("configured", "ok") : MV.pill("not configured", "warn")),
          h("dt", {}, "Realtime (Ably)"), h("dd", {}, st.integrations.ably ? MV.pill("configured", "ok") : MV.pill("polling only", "warn")),
          h("dt", {}, "Google sign-in"), h("dd", {}, st.integrations.google ? MV.pill("configured", "ok") : MV.pill("off", "warn")))),
        h("div", { class: "card" }, h("h3", {}, "Recent admin activity"), MV.table([{ t: "When", f: (r) => MV.ago(r.at) }, { t: "Action", f: (r) => r.action }, { t: "Result", f: (r) => MV.status(r.outcome) }], o.activity))));
  }

  /* ------------------------------------------------------------ 2 library */
  const MOVIE_FIELDS = (m, genres) => [
    { name: "title", label: "Title", required: true, value: m && m.title, maxlength: 200 },
    { name: "slug", label: "Slug (URL name)", value: m && m.slug, hint: "Lowercase letters, numbers, dashes. Leave empty to generate.", skipEmpty: true },
    { name: "description", label: "Description", type: "textarea", value: m && m.description, max: 4000 },
    { name: "year", label: "Year", type: "number", nullable: true, value: m && m.year, min: 1888, max: 2100 },
    { name: "runtimeMin", label: "Runtime (minutes)", type: "number", nullable: true, value: m && m.runtimeMin, min: 1, max: 1000 },
    { name: "ageRating", label: "Age rating", nullable: true, value: m && m.ageRating, maxlength: 12 },
    { name: "sourceType", label: "Source type", type: "select", options: [["gdrive", "Google Drive file"], ["youtube", "YouTube video"], ["direct", "Direct https video URL"]], value: m ? m.source.type : "gdrive" },
    { name: "sourceRef", label: "Source ID or URL", required: true, value: m && m.source.ref, hint: "Drive file ID, YouTube video ID, or an https URL. Movie files stay where they are; nothing is uploaded here." },
    { name: "sortOrder", label: "Sort order", type: "number", value: m ? m.sortOrder : 0 },
    { name: "featured", label: "Featured", type: "checkbox", value: m && m.featured },
  ];

  async function uploadAsset(kind, file) {
    const u = await post("/admin/assets/upload-url", { kind, contentType: file.type || "application/octet-stream", size: file.size, filename: file.name });
    const r = await fetch(u.url, { method: u.method || "PUT", headers: u.headers, body: file });
    if (!r.ok) throw new Error("Upload to storage failed (" + r.status + "). Check the R2 bucket CORS settings.");
    await post("/admin/assets/" + u.assetId + "/confirm"); return u.assetId;
  }

  async function movieEditor(id) {
    const [{ genres }, mv] = await Promise.all([get("/admin/genres"), id ? get("/admin/movies/" + id) : Promise.resolve({ movie: null })]);
    let m = mv.movie; const fields = MOVIE_FIELDS(m, genres);
    const picked = new Set(m ? m.genres.map((g) => g.id) : []);
    const gbox = h("div", { class: "f" }, h("span", { class: "hint" }, "Genres"), h("div", {}, genres.length ? genres.map((g) => h("label", { style: "margin-right:.8rem;display:inline-block" }, h("input", { type: "checkbox", checked: picked.has(g.id), onchange: (e) => (e.target.checked ? picked.add(g.id) : picked.delete(g.id)) }), " " + g.name)) : h("span", { class: "hint" }, "No genres yet. Add some under Manage genres.")));
    const err = h("div", { class: "err", role: "alert" });
    const form = h("form", { onsubmit: async (e) => {
      e.preventDefault(); err.textContent = "";
      const v = MV.readForm(form, fields); v.genreIds = [...picked]; if (v.slug === undefined) delete v.slug;
      try {
        if (m) { v.version = m.version; await put("/admin/movies/" + m.id, v); MV.toast("Movie saved."); } else { const r = await post("/admin/movies", v); MV.toast("Movie created as a draft."); m = null; }
        modal.close(); refresh();
      } catch (x) { err.textContent = x.status === 409 ? "Someone else changed this movie. Close and reopen it." : x.message; }
    } }, h("div", { class: "row2" }, h("div", {}, fields.slice(0, 5).map(MV.field)), h("div", {}, fields.slice(5).map(MV.field), gbox)), err,
      h("div", { class: "acts" }, h("button", { type: "button", class: "ghost", onclick: () => modal.close() }, "Close"), h("button", { type: "submit", id: "movie-save" }, m ? "Save changes" : "Create draft")));
    const parts = [form];
    if (m) {
      const media = h("div", { class: "card", style: "margin-top:1rem" }, h("h3", {}, "Artwork and subtitles"));
      const pick = (label, kind, accept, after) => { const inp = h("input", { type: "file", accept, onchange: async () => { const f = inp.files[0]; if (!f) return; await act(async () => { const aid = await uploadAsset(kind, f); await after(aid); }, label + " uploaded.", async () => { modal.close(); movieEditor(m.id); refresh(); }); } }); return inp; };
      const imgRow = (field, label) => h("div", { class: "bar" }, m[field + "Url"] ? h("img", { class: "thumb", alt: label, src: m[field + "Url"] }) : h("div", { class: "thumb" }), h("div", {}, h("b", {}, label), h("div", { class: "hint" }, "JPEG, PNG or WebP"), pick(label, field, "image/jpeg,image/png,image/webp", (aid) => put("/admin/movies/" + m.id + "/" + field, { assetId: aid }))),
        m[field + "AssetId"] ? h("button", { class: "ghost sm", onclick: () => act(() => put("/admin/movies/" + m.id + "/" + field, { assetId: null }), "Removed.", () => { modal.close(); movieEditor(m.id); refresh(); }) }, "Remove") : null);
      const langIn = h("input", { placeholder: "en", size: 6, "aria-label": "Subtitle language code" }), labIn = h("input", { placeholder: "English", size: 12, "aria-label": "Subtitle label" });
      const subFile = h("input", { type: "file", accept: ".vtt,.srt,text/vtt,application/x-subrip" });
      media.append(imgRow("poster", "Poster"), imgRow("banner", "Banner"),
        h("h3", { style: "margin-top:1rem" }, "Subtitles"), MV.table([{ t: "Language", f: (s) => s.lang }, { t: "Label", f: (s) => s.label + (s.isDefault ? " (default)" : "") }, { t: "", f: (s) => h("button", { class: "danger sm", onclick: () => act(() => del("/admin/movies/" + m.id + "/subtitles/" + s.id), "Subtitle removed.", () => { modal.close(); movieEditor(m.id); }) }, "Remove") }], m.subtitles, "No subtitles."),
        h("div", { class: "bar" }, langIn, labIn, subFile, h("button", { class: "sm", id: "sub-add", onclick: async () => {
          const f = subFile.files[0]; if (!f || !langIn.value || !labIn.value) return MV.toast("Choose a file and enter a language code and label.", true);
          const ct = /\.srt$/i.test(f.name) ? "application/x-subrip" : "text/vtt"; const file = new File([f], f.name, { type: ct });
          await act(async () => { const aid = await uploadAsset("subtitle", file); await post("/admin/movies/" + m.id + "/subtitles", { assetId: aid, lang: langIn.value.trim(), label: labIn.value.trim(), isDefault: !m.subtitles.length }); }, "Subtitle added.", () => { modal.close(); movieEditor(m.id); });
        } }, "Add subtitle")));
      parts.push(media);
    }
    const modal = MV.modal(m ? "Edit movie" : "New movie", h("div", {}, parts), { wide: true, onClose: refresh });
  }

  async function genresModal() {
    const draw = async () => {
      const { genres } = await get("/admin/genres"); body.replaceChildren(
        MV.table([{ t: "Name", f: (g) => g.name }, { t: "Order", f: (g) => g.sortOrder }, { t: "", f: (g) => [
          h("button", { class: "ghost sm", onclick: () => MV.formModal("Rename genre", [{ name: "name", label: "Name", required: true, value: g.name }, { name: "sortOrder", label: "Order", type: "number", value: g.sortOrder }], async (v) => { await put("/admin/genres/" + g.id, v); await draw(); refresh(); }) }, "Edit"), " ",
          h("button", { class: "danger sm", onclick: () => MV.confirm("Delete genre " + g.name + "?") && act(() => del("/admin/genres/" + g.id), "Deleted.", () => { draw(); refresh(); }) }, "Delete")] }], genres, "No genres."),
        h("div", { class: "bar", style: "margin-top:1rem" }, newName, h("button", { onclick: () => newName.value && act(() => post("/admin/genres", { name: newName.value }), "Genre added.", () => { newName.value = ""; draw(); refresh(); }) }, "Add genre")));
    };
    const newName = h("input", { placeholder: "New genre name", maxlength: 40, "aria-label": "New genre name" }); const body = h("div"); MV.modal("Manage genres", body, { actions: (close) => h("button", { class: "ghost", onclick: close }, "Close") }); await draw();
  }

  async function library() {
    const q = h("input", { placeholder: "Search title", "aria-label": "Search title", id: "movie-q", value: sessionStorageGet("mq") }), st = h("select", { "aria-label": "Status filter", id: "movie-status" }, [["", "All statuses"], ["draft", "Draft"], ["published", "Published"], ["archived", "Archived"]].map(([v, l]) => { const o = h("option", { value: v }, l); if (v === sessionStorageGet("ms")) o.selected = true; return o; }));
    const out = h("div"); const load = async () => {
      sessionStorageSet("mq", q.value); sessionStorageSet("ms", st.value);
      const r = await get("/admin/movies" + MV.qs({ q: q.value, status: st.value, limit: 100 }));
      out.replaceChildren(h("div", { class: "hint" }, r.total + " movie" + (r.total === 1 ? "" : "s")), MV.table([
        { t: "", f: (m) => (m.posterUrl ? h("img", { class: "thumb", alt: "", src: m.posterUrl }) : h("div", { class: "thumb" })) },
        { t: "Title", f: (m) => [h("b", {}, m.title), h("div", { class: "hint" }, [m.year, m.runtimeMin ? m.runtimeMin + " min" : null, m.genres.map((g) => g.name).join(", ")].filter(Boolean).join(" · "))] },
        { t: "Source", f: (m) => m.source.type }, { t: "Status", f: (m) => MV.status(m.status) }, { t: "Updated", f: (m) => MV.ago(m.updatedAt) },
        { t: "", f: (m) => [h("button", { class: "ghost sm", onclick: () => movieEditor(m.id) }, "Edit"), " ",
          m.status !== "published" ? h("button", { class: "ok sm", onclick: () => act(() => post("/admin/movies/" + m.id + "/status", { status: "published", version: m.version }), "Published.", load) }, "Publish") : h("button", { class: "ghost sm", onclick: () => act(() => post("/admin/movies/" + m.id + "/status", { status: "draft", version: m.version }), "Unpublished.", load) }, "Unpublish"), " ",
          m.status !== "archived" ? h("button", { class: "ghost sm", onclick: () => act(() => post("/admin/movies/" + m.id + "/status", { status: "archived", version: m.version }), "Archived.", load) }, "Archive") : null, " ",
          h("button", { class: "danger sm", onclick: () => MV.confirm("Delete “" + m.title + "”? This cannot be undone.") && act(() => del("/admin/movies/" + m.id), "Deleted.", load) }, "Delete")] }], r.movies, "No movies match."));
    };
    q.addEventListener("input", debounce(load, 250)); st.addEventListener("change", load); await load();
    return h("div", {}, h("div", { class: "bar" }, q, st, h("span", { class: "sp" }), h("button", { class: "ghost", id: "genres-btn", onclick: genresModal }, "Manage genres"), h("button", { id: "movie-new", onclick: () => movieEditor(null) }, "New movie")), out,
      h("div", { class: "hint" }, "The game keeps using its existing library until “flags.library_backend” is switched to v1 under Security and System Settings."),
      await MV.settingsCard(["library"], "Upload limits"));
  }

  /* ------------------------------------------------------------ 3 premium */
  async function premium() {
    const s = await get("/admin/premium");
    const live = s.slots.filter((x) => x.reservation_id);
    return h("div", {},
      h("div", { class: "grid" }, stat(s.capacity.used + " / " + s.capacity.total, "Slots in use"), stat(s.settings.capacity, "Capacity setting"), stat(s.queue.length, "Waiting"), stat(s.settings.adsRequired + " ads / " + s.settings.accessMinutes + " min", "Unlock rule")),
      h("div", { class: "card", style: "margin-top:1rem" }, h("h3", {}, "Live sessions"), MV.table([
        { t: "Slot", f: (x) => x.label }, { t: "User", f: (x) => x.user_email }, { t: "State", f: (x) => MV.status(x.reservation_state) },
        { t: "Ends / expires", f: (x) => MV.date(x.ends_at || x.offer_expires_at || x.reserve_expires_at) },
        { t: "", f: (x) => h("button", { class: "danger sm", onclick: () => MV.confirm("End this session for " + x.user_email + "?") && act(() => post("/admin/reservations/" + x.reservation_id + "/end"), "Session ended.", refresh) }, "End now") }], live, "No live sessions.")),
      h("div", { class: "card" }, h("h3", {}, "Recent reservations"), MV.table([{ t: "User", f: (r) => r.email }, { t: "State", f: (r) => MV.status(r.state) }, { t: "Reason", f: (r) => r.end_reason || "" }, { t: "Ads", f: (r) => r.ads_verified }, { t: "Queued", f: (r) => MV.ago(r.enqueued_at) }, { t: "Ended", f: (r) => MV.date(r.ended_at) }], s.recent)),
      await MV.settingsCard(["premium"], "Premium rules", refresh),
      await MV.settingsCard(["flags"], "Feature flags (leave off until you approve the migration)", refresh));
  }

  /* ------------------------------------------------------------ 4 providers */
  async function providers() {
    const [{ providers: ps }, { authorizations: as }, { offerings: os }] = await Promise.all([get("/admin/providers"), get("/admin/authorizations"), get("/admin/offerings")]);
    const pOpts = ps.map((p) => [p.id, p.name]); const pname = Object.fromEntries(ps.map((p) => [p.id, p.name]));
    const PF = (p) => [{ name: "name", label: "Name", required: true, value: p && p.name }, { name: "slug", label: "Slug", required: true, value: p && p.slug, hint: "lowercase-with-dashes" },
      { name: "kind", label: "Kind", type: "select", options: [["landing", "Landing page (opens the provider's own site)"], ["test", "Test provider (QA only)"]], value: p ? p.kind : "landing" },
      { name: "landingUrl", label: "Landing URL (https)", nullable: true, value: p && p.landingUrl }, { name: "description", label: "Description", type: "textarea", value: p && p.description },
      { name: "status", label: "Status", type: "select", options: ["draft", "active", "suspended", "retired"], value: p ? p.status : "draft" }];
    const AF = [{ name: "providerId", label: "Provider", type: "select", options: pOpts, required: true }, { name: "basis", label: "Legal basis", type: "select", options: [["license_agreement", "License agreement"], ["partner_api", "Partner API"], ["owned_content", "Owned content"], ["written_permission", "Written permission"]] },
      { name: "reference", label: "Reference (contract / permission id)", required: true }, { name: "maxConcurrent", label: "Max concurrent sessions", type: "number", value: 5, min: 1, max: 1000, required: true }, { name: "validUntil", label: "Valid until (YYYY-MM-DD)", nullable: true, placeholder: "optional" }];
    const OF = (o) => [{ name: "providerId", label: "Provider", type: "select", options: pOpts, value: o && o.providerId }, { name: "title", label: "Title", required: true, value: o && o.title }, { name: "description", label: "Description", type: "textarea", value: o && o.description },
      { name: "landingUrl", label: "Landing URL override (https)", nullable: true, value: o && o.landingUrl }, { name: "sortOrder", label: "Sort order", type: "number", value: o ? o.sortOrder : 0 }, { name: "active", label: "Shown to players", type: "checkbox", value: o ? o.active : true }];
    const strip = (v, keys) => { const o = { ...v }; keys.forEach((k) => delete o[k]); return o; };
    return h("div", {},
      h("div", { class: "card" }, h("div", { class: "bar" }, h("h2", {}, "Providers"), h("span", { class: "sp" }), h("button", { id: "provider-new", onclick: () => MV.formModal("New provider", PF(null).filter((f) => f.name !== "status"), async (v) => { await post("/admin/providers", v); MV.toast("Provider created."); refresh(); }) }, "New provider")),
        h("p", { class: "hint" }, "A provider is a service you are authorised to offer. Premium sessions can only run against an approved authorization. Never register accounts you do not have the right to share."),
        MV.table([{ t: "Name", f: (p) => [h("b", {}, p.name), h("div", { class: "hint" }, p.slug)] }, { t: "Kind", f: (p) => p.kind }, { t: "Status", f: (p) => MV.status(p.status) }, { t: "Approved auth.", f: (p) => p.approvedAuthorizations }, { t: "Enabled slots", f: (p) => p.enabledSlots },
          { t: "", f: (p) => [h("button", { class: "ghost sm", onclick: () => MV.formModal("Edit provider", PF(p), async (v) => { await put("/admin/providers/" + p.id, v); MV.toast("Saved."); refresh(); }) }, "Edit"), " ",
            h("button", { class: "danger sm", onclick: () => MV.confirm("Delete provider " + p.name + "?") && act(() => del("/admin/providers/" + p.id), "Deleted.", refresh) }, "Delete")] }], ps, "No providers yet.")),
      h("div", { class: "card" }, h("div", { class: "bar" }, h("h2", {}, "Authorizations"), h("span", { class: "sp" }), h("button", { id: "auth-new", disabled: !ps.length, onclick: () => MV.formModal("New authorization", AF, async (v) => { await post("/admin/authorizations", v); MV.toast("Authorization recorded (pending approval)."); refresh(); }) }, "Record authorization")),
        MV.table([{ t: "Provider", f: (a) => pname[a.providerId] || a.providerId }, { t: "Basis", f: (a) => a.basis }, { t: "Reference", f: (a) => a.reference }, { t: "Max", f: (a) => a.maxConcurrent }, { t: "Status", f: (a) => MV.status(a.status) }, { t: "Valid until", f: (a) => MV.date(a.validUntil) },
          { t: "", f: (a) => [a.status !== "approved" ? h("button", { class: "ok sm", onclick: () => act(() => post("/admin/authorizations/" + a.id + "/status", { status: "approved" }), "Approved.", refresh) }, "Approve") : null, " ",
            a.status !== "revoked" ? h("button", { class: "danger sm", onclick: () => MV.confirm("Revoke? Live sessions on its slots will end.") && act(() => post("/admin/authorizations/" + a.id + "/status", { status: "revoked" }), "Revoked.", refresh) }, "Revoke") : null] }], as, "No authorizations.")),
      h("div", { class: "card" }, h("div", { class: "bar" }, h("h2", {}, "Offerings shown on the premium page"), h("span", { class: "sp" }), h("button", { id: "offer-new", disabled: !ps.length, onclick: () => MV.formModal("New offering", OF(null), async (v) => { await post("/admin/offerings", v); MV.toast("Created."); refresh(); }) }, "New offering")),
        MV.table([{ t: "Title", f: (o) => o.title }, { t: "Provider", f: (o) => o.provider }, { t: "Active", f: (o) => MV.pill(o.active ? "yes" : "no", o.active ? "ok" : "") }, { t: "Order", f: (o) => o.sortOrder },
          { t: "", f: (o) => [h("button", { class: "ghost sm", onclick: () => MV.formModal("Edit offering", OF(o).filter((f) => f.name !== "providerId"), async (v) => { await put("/admin/offerings/" + o.id, v); refresh(); }) }, "Edit"), " ", h("button", { class: "danger sm", onclick: () => MV.confirm("Delete this offering?") && act(() => del("/admin/offerings/" + o.id), "Deleted.", refresh) }, "Delete")] }], os, "No offerings.")));
  }

  /* ------------------------------------------------------------ 5 pool */
  async function pool() {
    const [s, { providers: ps }, { authorizations: as }] = await Promise.all([get("/admin/premium"), get("/admin/providers"), get("/admin/authorizations")]);
    const approved = as.filter((a) => a.status === "approved"); const pn = Object.fromEntries(ps.map((p) => [p.id, p.name]));
    const SF = [{ name: "label", label: "Label", required: true, maxlength: 60 }, { name: "providerId", label: "Provider", type: "select", options: ps.map((p) => [p.id, p.name + " (" + p.status + ")"]), required: true },
      { name: "authorizationId", label: "Authorization", type: "select", options: [["", "(none, keep disabled)"]].concat(approved.map((a) => [a.id, (pn[a.providerId] || "") + " · " + a.reference])) }, { name: "enabled", label: "Enabled", type: "checkbox" }];
    return h("div", {},
      h("div", { class: "grid" }, stat(s.capacity.total, "Usable capacity"), stat(s.capacity.used, "In use"), stat(s.slots.filter((x) => x.state === "disabled").length, "Disabled slots")),
      h("div", { class: "card", style: "margin-top:1rem" }, h("div", { class: "bar" }, h("h2", {}, "Session slots"), h("span", { class: "sp" }), h("button", { id: "slot-new", disabled: !ps.length, onclick: () => MV.formModal("New slot", SF, async (v) => { if (!v.authorizationId) v.authorizationId = null; await post("/admin/slots", v); MV.toast("Slot created."); refresh(); }) }, "New slot")),
        h("p", { class: "hint" }, "A slot is one concurrent session you may legitimately grant. A slot can only be enabled under an approved, unexpired authorization of an active provider. Total capacity is the lower of this pool and the capacity setting."),
        MV.table([{ t: "Label", f: (x) => x.label }, { t: "Provider", f: (x) => x.provider + " (" + x.provider_status + ")" }, { t: "Authorization", f: (x) => x.auth_status ? MV.status(x.auth_status) : "—" }, { t: "State", f: (x) => MV.status(x.state) }, { t: "Occupied by", f: (x) => x.user_email || "—" },
          { t: "", f: (x) => [x.state === "disabled" ? h("button", { class: "ok sm", onclick: () => act(() => put("/admin/slots/" + x.id, { enabled: true }), "Enabled.", refresh) }, "Enable") : h("button", { class: "ghost sm", onclick: () => act(() => put("/admin/slots/" + x.id, { enabled: false }), "Disabled.", refresh) }, "Disable"), " ",
            h("button", { class: "danger sm", onclick: () => MV.confirm("Delete slot " + x.label + "?") && act(() => del("/admin/slots/" + x.id), "Deleted.", refresh) }, "Delete")] }], s.slots, "No slots yet. Create a provider, record an authorization, approve it, then add slots.")));
  }

  /* ------------------------------------------------------------ 6 queue */
  async function queue() {
    const s = await get("/admin/premium");
    return h("div", {},
      h("div", { class: "grid" }, stat(s.queue.length, "People waiting"), stat(s.queue.length ? MV.dur(Math.max(...s.queue.map((q) => q.waited_s))) : "—", "Longest wait"), stat(s.settings.queueEnabled ? "on" : "off", "Queue")),
      h("div", { class: "card", style: "margin-top:1rem" }, h("div", { class: "bar" }, h("h2", {}, "Waiting queue (first come, first served)"), h("span", { class: "sp" }),
        h("button", { class: "danger", id: "queue-clear", disabled: !s.queue.length, onclick: () => MV.confirm("Remove all " + s.queue.length + " people from the queue?") && act(() => post("/admin/queue/clear"), "Queue cleared.", refresh) }, "Clear queue")),
        MV.table([{ t: "#", f: (q) => q.position }, { t: "User", f: (q) => q.email }, { t: "Waiting", f: (q) => MV.dur(q.waited_s) }, { t: "Last seen", f: (q) => MV.ago(q.last_heartbeat_at) },
          { t: "", f: (q) => h("button", { class: "ghost sm", onclick: () => MV.confirm("Remove " + q.email + " from the queue?") && act(() => post("/admin/reservations/" + q.id + "/end"), "Removed.", refresh) }, "Remove") }], s.queue, "The queue is empty.")),
      await MV.settingsCard(["premium"], "Queue rules", refresh));
  }

  /* ------------------------------------------------------------ 7 analytics */
  async function analytics() {
    const days = Number(sessionStorageGet("ad") || 30); const r = await get("/admin/analytics?days=" + days);
    const sel = h("select", { id: "an-days", "aria-label": "Period", onchange: () => { sessionStorageSet("ad", sel.value); refresh(); } }, [7, 14, 30, 90, 365].map((d) => { const o = h("option", { value: d }, "Last " + d + " days"); if (d === days) o.selected = true; return o; }));
    const chart = (title, key, cls) => { const max = Math.max(1, ...r.series.map((d) => d[key] || 0)), sum = r.series.reduce((a, d) => a + (d[key] || 0), 0);
      return h("div", { class: "card" }, h("h3", {}, title + " · " + sum), h("div", { class: "bars", role: "img", "aria-label": title + " per day" }, r.series.map((d) => h("i", { class: cls || "", title: d.day + ": " + (d[key] || 0), style: "height:" + Math.round(((d[key] || 0) / max) * 100) + "%" }))), h("div", { class: "hint" }, r.series[0].day + " → " + r.series[r.series.length - 1].day)); };
    return h("div", {}, h("div", { class: "bar" }, sel, h("span", { class: "hint" }, "Counts are server-side events. Client events are limited to an allow-list.")),
      h("div", { class: "row2" }, chart("Library plays", "library.play"), chart("New accounts", "user.registered", "b2"), chart("Premium joins", "premium.joined"), chart("Sessions activated", "premium.activated", "b2"), chart("Ads verified", "ads.verified"), chart("Ads failed", "ads.failed", "b2")),
      h("div", { class: "row2" },
        h("div", { class: "card" }, h("h3", {}, "Top movies"), MV.table([{ t: "Movie", f: (m) => m.title || "(deleted)" }, { t: "Plays", f: (m) => m.plays }], r.topMovies, "No plays recorded.")),
        h("div", { class: "card" }, h("h3", {}, "Queue and sessions"), h("dl", { class: "kv" }, h("dt", {}, "Average queue wait"), h("dd", {}, MV.dur(r.queueWait.avg_s)), h("dt", {}, "Longest queue wait"), h("dd", {}, MV.dur(r.queueWait.max_s))),
          MV.table([{ t: "How sessions ended", f: (e) => e.end_reason || "—" }, { t: "Count", f: (e) => e.n }], r.reservationEnds, "No sessions have ended in this period."))),
      h("div", { class: "card" }, h("h3", {}, "All event totals"), MV.table([{ t: "Event", f: (t) => t.type }, { t: "Count", f: (t) => t.n }], r.totals, "No events yet.")),
      await MV.settingsCard(["analytics"], "Analytics settings", refresh));
  }

  /* ------------------------------------------------------------ 8 ads */
  async function ads() {
    const [{ providers: ps }, st] = await Promise.all([get("/admin/ads/providers"), get("/admin/ads/stats")]);
    const AF = (p) => [{ name: "name", label: "Name", required: true, value: p && p.name }, ...(p ? [] : [{ name: "slug", label: "Slug", required: true, hint: "Used in the callback URL" }, { name: "kind", label: "Kind", type: "select", options: [["ssv_hmac", "Server-side verified (HMAC callback)"], ["test", "Test provider (QA only)"]] }]),
      { name: "minWatchS", label: "Minimum watch seconds", type: "number", min: 0, max: 300, value: p && p.config.minWatchS != null ? p.config.minWatchS : 15 }, { name: "enabled", label: "Enabled", type: "checkbox", value: p ? p.enabled : false }];
    const toBody = (v) => ({ name: v.name, slug: v.slug, kind: v.kind, enabled: v.enabled, config: { minWatchS: v.minWatchS } });
    const showSecret = (secret, slug) => MV.modal("Signing secret", h("div", {}, h("p", {}, "Copy this secret into your ad network's server-side callback signing settings now. It is shown once and stored encrypted; it cannot be displayed again."),
      h("input", { readonly: true, value: secret, style: "width:100%", id: "ad-secret", onfocus: (e) => e.target.select() }), h("p", { class: "hint" }, "Callback URL: POST " + location.origin + "/api/v1/ads/callback/" + slug + " with header x-mv-signature = HMAC-SHA256(secret, \"nonce.txn.ts\")")), { actions: (close) => h("button", { onclick: close }, "I have saved it") });
    return h("div", {},
      h("div", { class: "grid" }, ["completed", "started", "issued", "failed", "expired", "rejected"].map((k) => stat(st.last7Days[k] || 0, "Ads " + k + " (7 days)"))),
      h("div", { class: "card", style: "margin-top:1rem" }, h("div", { class: "bar" }, h("h2", {}, "Ad providers"), h("span", { class: "sp" }), h("button", { id: "adp-new", onclick: () => MV.formModal("New ad provider", AF(null), async (v) => { const r = await post("/admin/ads/providers", toBody(v)); refresh(); if (r.secret) showSecret(r.secret, r.provider.slug); }) }, "New ad provider")),
        h("p", { class: "hint" }, "Rewards are only granted from a signed server-to-server callback, never from the browser. Real ad networks need their own contract and callback format; this system verifies a generic HMAC signature."),
        MV.table([{ t: "Name", f: (p) => [h("b", {}, p.name), h("div", { class: "hint" }, p.slug)] }, { t: "Kind", f: (p) => p.kind }, { t: "Enabled", f: (p) => MV.pill(p.enabled ? "yes" : "no", p.enabled ? "ok" : "warn") }, { t: "Min watch", f: (p) => (p.config.minWatchS != null ? p.config.minWatchS + "s" : "default") }, { t: "Secret", f: (p) => (p.hasSecret ? "stored" : "—") },
          { t: "", f: (p) => [h("button", { class: "ghost sm", onclick: () => MV.formModal("Edit ad provider", AF(p), async (v) => { await put("/admin/ads/providers/" + p.id, toBody(v)); refresh(); }) }, "Edit"), " ",
            p.kind === "ssv_hmac" ? h("button", { class: "ghost sm", onclick: () => MV.confirm("Rotate the secret? The old one stops working immediately.") && act(() => post("/admin/ads/providers/" + p.id + "/rotate-secret"), null, (r) => { refresh(); showSecret(r.secret, p.slug); }) }, "Rotate secret") : null, " ",
            h("button", { class: "danger sm", onclick: () => MV.confirm("Delete this ad provider?") && act(() => del("/admin/ads/providers/" + p.id), "Deleted.", refresh) }, "Delete")] }], ps, "No ad providers. The built-in test provider is controlled by the setting below.")),
      h("div", { class: "card" }, h("h3", {}, "Recent ad sessions"), MV.table([{ t: "Issued", f: (a) => MV.ago(a.issued_at) }, { t: "User", f: (a) => a.email }, { t: "Provider", f: (a) => a.provider }, { t: "State", f: (a) => MV.status(a.state) }, { t: "Failure", f: (a) => a.failure_reason || "" }], st.recent, "No ad activity yet.")),
      await MV.settingsCard(["ads"], "Advertising settings", refresh));
  }

  /* ------------------------------------------------------------ 9 users */
  async function users() {
    const q = h("input", { placeholder: "Search email or name", id: "user-q", "aria-label": "Search users", value: sessionStorageGet("uq") }), st = h("select", { id: "user-status", "aria-label": "Status" }, [["", "All"], ["active", "Active"], ["suspended", "Suspended"], ["deleted", "Deleted"]].map(([v, l]) => h("option", { value: v }, l)));
    const out = h("div"); const load = async () => {
      sessionStorageSet("uq", q.value); const r = await get("/admin/users" + MV.qs({ q: q.value, status: st.value, limit: 100 }));
      out.replaceChildren(h("div", { class: "hint" }, r.total + " user" + (r.total === 1 ? "" : "s")), MV.table([{ t: "Email", f: (u) => [h("b", {}, u.email), h("div", { class: "hint" }, u.displayName)] }, { t: "Sign-in", f: (u) => [u.hasPassword ? "password " : "", u.hasGoogle ? "google" : ""] }, { t: "Verified", f: (u) => MV.pill(u.verified ? "yes" : "no", u.verified ? "ok" : "warn") }, { t: "Status", f: (u) => MV.status(u.status) },
        { t: "Premium", f: (u) => u.openState || (u.reservations ? u.reservations + " past" : "—") }, { t: "Last login", f: (u) => MV.ago(u.lastLoginAt) }, { t: "", f: (u) => h("button", { class: "ghost sm", onclick: () => userDetail(u.id, load) }, "Open") }], r.users, "No users match."));
    };
    q.addEventListener("input", debounce(load, 250)); st.addEventListener("change", load); await load();
    return h("div", {}, h("div", { class: "bar" }, q, st), out, await MV.settingsCard(["users"], "Account settings", refresh));
  }
  async function userDetail(id, after) {
    const d = await get("/admin/users/" + id), u = d.user; const body = h("div", {});
    const reload = async () => { m.close(); await userDetail(id, after); after && after(); };
    body.append(h("dl", { class: "kv" }, h("dt", {}, "Email"), h("dd", {}, u.email, " ", MV.pill(u.verified ? "verified" : "unverified", u.verified ? "ok" : "warn")), h("dt", {}, "Name"), h("dd", {}, u.displayName), h("dt", {}, "Status"), h("dd", {}, MV.status(u.status), u.suspendedReason ? " — " + u.suspendedReason : ""), h("dt", {}, "Joined"), h("dd", {}, MV.date(u.createdAt)), h("dt", {}, "Last login"), h("dd", {}, MV.date(u.lastLoginAt))),
      h("div", { class: "bar", style: "margin:1rem 0" },
        u.status === "active" ? h("button", { class: "danger", id: "user-suspend", onclick: () => MV.formModal("Suspend user", [{ name: "reason", label: "Reason (kept in the audit log)", max: 200 }], async (v) => { await post("/admin/users/" + id + "/status", { status: "suspended", reason: v.reason }); MV.toast("Suspended."); reload(); }) }, "Suspend") : u.status === "suspended" ? h("button", { class: "ok", onclick: () => act(() => post("/admin/users/" + id + "/status", { status: "active" }), "Reactivated.", reload) }, "Reactivate") : null,
        !u.verified ? h("button", { class: "ghost", onclick: () => act(() => post("/admin/users/" + id + "/verify-email"), "Marked verified.", reload) }, "Mark email verified") : null,
        h("button", { class: "ghost", onclick: () => act(() => post("/admin/users/" + id + "/revoke-sessions"), "Sessions revoked.", reload) }, "Sign out everywhere")),
      h("h3", {}, "Sessions"), MV.table([{ t: "Started", f: (s) => MV.date(s.created_at) }, { t: "Last seen", f: (s) => MV.ago(s.last_seen_at) }, { t: "Expires", f: (s) => MV.date(s.expires_at) }], d.sessions, "No active sessions."),
      h("h3", { style: "margin-top:1rem" }, "Premium history"), MV.table([{ t: "State", f: (r) => MV.status(r.state) }, { t: "Reason", f: (r) => r.end_reason || "" }, { t: "Ads", f: (r) => r.ads_verified }, { t: "Started", f: (r) => MV.date(r.enqueued_at || r.created_at) }], d.reservations, "None."),
      h("h3", { style: "margin-top:1rem" }, "Activity"), MV.table([{ t: "When", f: (a) => MV.ago(a.at || a.ts) }, { t: "What", f: (a) => a.action || a.type }, { t: "Result", f: (a) => a.outcome || "" }], d.activity, "No recorded activity."));
    const m = MV.modal("User", body, { wide: true, actions: (close) => h("button", { class: "ghost", onclick: close }, "Close") });
  }

  /* ------------------------------------------------------------ 10 security + system */
  async function system() {
    const tab = sessionStorageGet("st") || "security";
    const tabs = h("div", { class: "tabs", role: "tablist" }, [["security", "Security"], ["system", "System"], ["settings", "All settings"]].map(([id, l]) => h("button", { role: "tab", class: tab === id ? "on" : "", "data-tab": id, onclick: () => { sessionStorageSet("st", id); refresh(); } }, l)));
    return h("div", {}, tabs, await ({ security: securityTab, system: systemTab, settings: allSettingsTab }[tab] || securityTab)());
  }
  async function securityTab() {
    const [ss, integ] = await Promise.all([get("/admin/security/sessions"), get("/admin/security/integrity")]);
    const actionIn = h("input", { placeholder: "action prefix, e.g. admin.login", id: "audit-action", "aria-label": "Action prefix" }), outIn = h("select", { id: "audit-outcome", "aria-label": "Outcome" }, ["", "success", "failure", "denied"].map((v) => h("option", { value: v }, v || "any outcome")));
    const auditBox = h("div"); let cursor = null, rows = [];
    const loadAudit = async (more) => {
      if (!more) { rows = []; cursor = null; }
      const r = await get("/admin/security/audit" + MV.qs({ limit: 50, before: more ? cursor : "", action: actionIn.value, outcome: outIn.value })); rows = rows.concat(r.entries); cursor = r.next;
      auditBox.replaceChildren(MV.table([{ t: "When", f: (e) => MV.date(e.at) }, { t: "Actor", f: (e) => e.actorType }, { t: "Action", f: (e) => e.action }, { t: "Result", f: (e) => MV.status(e.outcome) }, { t: "Target", f: (e) => (e.targetType ? e.targetType + " " + String(e.targetId || "").slice(0, 8) : "") }, { t: "IP", f: (e) => e.ipHash || "" }, { t: "Detail", f: (e) => h("span", { class: "hint" }, e.meta ? JSON.stringify(e.meta).slice(0, 120) : "") }], rows, "No audit entries."),
        cursor ? h("div", { class: "bar", style: "margin-top:.6rem" }, h("button", { class: "ghost", id: "audit-more", onclick: () => loadAudit(true) }, "Load more")) : null);
    };
    actionIn.addEventListener("input", debounce(() => loadAudit(false), 300)); outIn.addEventListener("change", () => loadAudit(false)); await loadAudit(false);
    return h("div", {},
      h("div", { class: "card" }, h("h3", {}, "Installation integrity " ), h("div", {}, MV.pill(integ.ok ? "all checks pass" : "problems found", integ.ok ? "ok" : "bad")),
        MV.table([{ t: "Check", f: (c) => c.name }, { t: "Result", f: (c) => MV.pill(c.ok ? "ok" : c.level, c.ok ? "ok" : "bad") }, { t: "Detail", f: (c) => c.detail }], integ.checks)),
      h("div", { class: "card" }, h("h3", {}, "Your administrator sessions"), MV.table([{ t: "Started", f: (s) => MV.date(s.createdAt) }, { t: "Last seen", f: (s) => MV.ago(s.lastSeenAt) }, { t: "Idle expiry", f: (s) => MV.date(s.idleExpiresAt) }, { t: "Browser", f: (s) => (s.userAgent || "").slice(0, 50) }, { t: "", f: (s) => (s.current ? MV.pill("this session", "ok") : h("button", { class: "danger sm", onclick: () => act(() => del("/admin/security/sessions/" + s.id), "Session revoked.", refresh) }, "Revoke")) }], ss.sessions)),
      await MV.settingsCard(["security"], "Security settings", refresh),
      h("div", { class: "card" }, h("h3", {}, "Audit log"), h("div", { class: "bar" }, actionIn, outIn), auditBox));
  }
  async function systemTab() {
    const [s, ob] = await Promise.all([get("/admin/system/status"), get("/admin/system/outbox")]);
    return h("div", {},
      s.warnings.length ? h("div", { class: "card" }, s.warnings.map((w) => h("div", { class: "err" }, "⚠ " + w))) : null,
      h("div", { class: "row2" },
        h("div", { class: "card" }, h("h3", {}, "Runtime"), h("dl", { class: "kv" }, h("dt", {}, "Node"), h("dd", {}, s.runtime.node), h("dt", {}, "Uptime"), h("dd", {}, MV.dur(s.runtime.uptimeS)), h("dt", {}, "Memory"), h("dd", {}, s.runtime.memoryMb + " MB"), h("dt", {}, "Database"), h("dd", {}, s.database.latencyMs + " ms · schema " + s.database.migration + " (" + s.database.migrations + " migrations) · " + s.database.installState),
          h("dt", {}, "Mail"), h("dd", {}, s.integrations.mail), h("dt", {}, "Pending uploads"), h("dd", {}, s.pendingUploads))),
        h("div", { class: "card" }, h("h3", {}, "Background jobs"), MV.table([{ t: "Job", f: (j) => j.job }, { t: "Last run", f: (j) => MV.ago(j.started_at) }, { t: "Result", f: (j) => MV.pill(j.ok ? "ok" : "failed", j.ok ? "ok" : "bad") }, { t: "Error", f: (j) => j.error || "" }], s.jobs, "No job has run yet. Schedule /api/v1/jobs/maintenance or run the Node host."))),
      h("div", { class: "card" }, h("h3", {}, "Backups"), MV.table([{ t: "When", f: (b) => MV.date(b.started_at) }, { t: "Kind", f: (b) => b.kind }, { t: "Result", f: (b) => MV.pill(b.ok ? "ok" : "failed", b.ok ? "ok" : "bad") }, { t: "File", f: (b) => b.file_name || "" }, { t: "Size", f: (b) => (b.size_bytes ? Math.round(b.size_bytes / 1024) + " KB" : "") }, { t: "Note", f: (b) => b.note || "" }], s.backups, "No backups recorded. Run npm run v1:backup (see docs/BACKUP-RESTORE.md)."),
        h("p", { class: "hint" }, "Backups and restores run from the command line on the server, never from the web, so a compromised admin session cannot read or overwrite the database.")),
      h("div", { class: "card" }, h("h3", {}, "Email outbox (" + ob.mode + " mode)"), MV.table([{ t: "When", f: (m) => MV.ago(m.created_at) }, { t: "To", f: (m) => m.to_email }, { t: "Subject", f: (m) => m.subject }, { t: "Status", f: (m) => MV.status(m.status) }, { t: "Tries", f: (m) => m.attempts }], ob.mail, "No email queued.")));
  }
  async function allSettingsTab() { return await MV.settingsCard(null, "Every setting", refresh); }

  /* ------------------------------------------------------------ misc */
  function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
  function sessionStorageGet(k) { try { return sessionStorage.getItem("mv." + k) || ""; } catch (e) { return ""; } }
  function sessionStorageSet(k, v) { try { sessionStorage.setItem("mv." + k, v); } catch (e) { /* ignore */ } }

  const VIEWS = { overview, library, premium, providers, pool, queue, analytics, ads, users, system };
  boot();
})();
