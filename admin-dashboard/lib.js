"use strict";
/* Shared helpers. Everything is built with DOM APIs (textContent), never innerHTML, so API data cannot inject markup. */
(function () {
  const MV = (window.MV = { csrf: null, admin: null });
  const API = "/api/v1";

  MV.h = function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === "class") el.className = v; else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else if (k === "value") el.value = v; else if (k === "checked") el.checked = !!v; else if (k === "disabled") el.disabled = !!v;
      else el.setAttribute(k, v === true ? "" : String(v));
    }
    const add = (c) => { if (c == null || c === false) return; if (Array.isArray(c)) return c.forEach(add); el.append(c instanceof Node ? c : document.createTextNode(String(c))); };
    kids.forEach(add); return el;
  };
  const h = MV.h;

  class ApiError extends Error { constructor(status, body) { super((body && body.message) || "Request failed (" + status + ")"); this.status = status; this.code = body && body.error; this.body = body; } }
  MV.ApiError = ApiError;
  MV.api = async function api(method, path, body) {
    const opt = { method, credentials: "same-origin", headers: { Accept: "application/json" } };
    if (MV.csrf) opt.headers["X-CSRF-Token"] = MV.csrf;
    if (body !== undefined) { opt.headers["Content-Type"] = "application/json"; opt.body = JSON.stringify(body); }
    let res; try { res = await fetch(API + path, opt); } catch (e) { throw new ApiError(0, { message: "Can't reach the server." }); }
    let data = null; try { data = await res.json(); } catch (e) { /* empty */ }
    if (res.status === 401 && path !== "/admin/auth/login") { MV.onSignedOut && MV.onSignedOut(); }
    if (!res.ok) throw new ApiError(res.status, data);
    return data;
  };
  MV.get = (p) => MV.api("GET", p); MV.post = (p, b) => MV.api("POST", p, b === undefined ? {} : b); MV.put = (p, b) => MV.api("PUT", p, b); MV.del = (p) => MV.api("DELETE", p);
  MV.qs = (o) => { const q = new URLSearchParams(); for (const [k, v] of Object.entries(o)) if (v !== "" && v != null) q.set(k, v); const s = q.toString(); return s ? "?" + s : ""; };

  MV.toast = function (msg, bad) {
    let box = document.getElementById("toasts"); if (!box) { box = h("div", { id: "toasts", role: "status", "aria-live": "polite" }); document.body.append(box); }
    const t = h("div", { class: "toast" + (bad ? " bad" : "") }, msg); box.append(t); setTimeout(() => t.remove(), bad ? 7000 : 3500);
  };
  MV.fail = (e) => MV.toast(e && e.message ? e.message : String(e), true);
  /** Run an async action, toast the result, and refresh. */
  MV.act = async function (fn, ok, after) { try { const r = await fn(); if (ok) MV.toast(ok); if (after) await after(r); return r; } catch (e) { MV.fail(e); } };

  MV.date = (v) => (v ? new Date(v).toLocaleString() : "—");
  MV.ago = (v) => { if (!v) return "—"; const s = Math.round((Date.now() - new Date(v)) / 1000); if (s < 60) return s + "s ago"; if (s < 3600) return Math.round(s / 60) + "m ago"; if (s < 86400) return Math.round(s / 3600) + "h ago"; return Math.round(s / 86400) + "d ago"; };
  MV.dur = (s) => (s == null ? "—" : s < 90 ? s + "s" : s < 5400 ? Math.round(s / 60) + "m" : (s / 3600).toFixed(1) + "h");
  MV.pill = (text, kind) => h("span", { class: "pill " + (kind || "") }, text);
  const GOOD = new Set(["active", "approved", "published", "success", "completed", "ok", "sent", "verified"]), BAD = new Set(["suspended", "revoked", "failed", "denied", "failure", "retired", "rejected", "deleted", "expired"]);
  MV.status = (s) => MV.pill(s == null ? "—" : s, GOOD.has(s) ? "ok" : BAD.has(s) ? "bad" : "warn");

  MV.table = function (cols, rows, empty) {
    if (!rows || !rows.length) return h("div", { class: "empty" }, empty || "Nothing here yet.");
    return h("div", { class: "tw" }, h("table", {}, h("thead", {}, h("tr", {}, cols.map((c) => h("th", {}, c.t)))),
      h("tbody", {}, rows.map((r) => h("tr", {}, cols.map((c) => h("td", {}, c.f(r))))))));
  };

  MV.confirm = (text) => window.confirm(text);

  /** Modal with a form. fields: [{name,label,type,value,options,hint,required,...}] ; onSubmit(values) -> promise (modal closes on success). */
  MV.modal = function (title, body, { wide, actions, onClose } = {}) {
    const bg = h("div", { class: "modal-bg", role: "dialog", "aria-modal": "true", "aria-label": title });
    const close = () => { if (!bg.isConnected) return; bg.remove(); document.removeEventListener("keydown", esc); if (onClose) onClose(); };
    const esc = (e) => { if (e.key === "Escape") close(); };
    document.addEventListener("keydown", esc);
    bg.addEventListener("mousedown", (e) => { if (e.target === bg) close(); });
    const box = h("div", { class: "modal" + (wide ? " wide" : "") }, h("h2", {}, title), body, actions ? h("div", { class: "acts" }, typeof actions === "function" ? actions(close) : actions) : null);
    bg.append(box); document.body.append(bg); const first = box.querySelector("input,select,textarea"); if (first) first.focus();
    return { close, box };
  };

  MV.field = function (f) {
    let input;
    const v = f.value;
    if (f.type === "select") input = h("select", { name: f.name }, f.options.map((o) => { const [val, lab] = Array.isArray(o) ? o : [o, o]; const op = h("option", { value: val }, lab); if (String(val) === String(v == null ? "" : v)) op.selected = true; return op; }));
    else if (f.type === "textarea") input = h("textarea", { name: f.name, maxlength: f.max }, v == null ? "" : v);
    else if (f.type === "checkbox") input = h("input", { type: "checkbox", name: f.name, checked: !!v });
    else input = h("input", { type: f.type || "text", name: f.name, value: v == null ? "" : v, required: f.required, min: f.min, max: f.max, maxlength: f.maxlength, placeholder: f.placeholder, autocomplete: f.type === "password" ? "new-password" : "off", step: f.step });
    return h("label", { class: "f" }, h("span", {}, f.label + (f.required ? " *" : "")), input, f.hint ? h("div", { class: "hint" }, f.hint) : null);
  };
  MV.readForm = function (form, fields) {
    const out = {};
    for (const f of fields) {
      const el = form.elements[f.name]; if (!el) continue;
      if (f.type === "checkbox") { out[f.name] = el.checked; continue; }
      let v = el.value; if (f.type === "number") { out[f.name] = v === "" ? (f.nullable ? null : undefined) : Number(v); continue; }
      if (v === "" && f.nullable) { out[f.name] = null; continue; }
      if (v === "" && f.skipEmpty) continue; out[f.name] = v;
    }
    return out;
  };
  MV.formModal = function (title, fields, onSubmit, { submit = "Save", wide } = {}) {
    const err = h("div", { class: "err", role: "alert" });
    const form = h("form", { onsubmit: async (e) => { e.preventDefault(); err.textContent = ""; btn.disabled = true; try { await onSubmit(MV.readForm(form, fields)); m.close(); } catch (x) { err.textContent = x.message || String(x); btn.disabled = false; } } },
      fields.map(MV.field), err);
    const btn = h("button", { type: "submit" }, submit);
    form.append(h("div", { class: "acts" }, h("button", { type: "button", class: "ghost", onclick: () => m.close() }, "Cancel"), btn));
    const m = MV.modal(title, form, { wide }); return m;
  };

  /** Settings editor for a list of groups (or all). Saves only changed keys. */
  MV.settingsCard = async function (groups, title, onSaved) {
    const data = await MV.get("/admin/settings");
    const list = data.settings.filter((s) => !groups || groups.includes(s.group));
    const inputs = {};
    const rows = list.map((s) => {
      let el;
      if (s.type === "bool") el = h("input", { type: "checkbox", checked: s.value });
      else if (s.type === "enum") el = h("select", {}, s.values.map((v) => { const o = h("option", { value: v }, v); if (v === s.value) o.selected = true; return o; }));
      else if (s.type === "int" || s.type === "number") el = h("input", { type: "number", value: s.value, min: s.min, max: s.max, style: "width:120px" });
      else el = h("input", { type: "text", value: s.value == null ? "" : s.value });
      inputs[s.key] = { el, s };
      return h("tr", {}, h("td", {}, h("b", {}, s.label), h("div", { class: "hint" }, s.description), h("div", { class: "hint" }, s.key + " · default " + JSON.stringify(s.default))),
        h("td", {}, el, s.unit ? " " + s.unit : "", s.min != null ? h("div", { class: "hint" }, s.min + "–" + s.max) : null), h("td", {}, s.overridden ? MV.pill("customised", "warn") : MV.pill("default")));
    });
    const val = (i) => { const { el, s } = i; if (s.type === "bool") return el.checked; if (s.type === "int" || s.type === "number") return el.value === "" ? null : Number(el.value); return el.value; };
    const save = h("button", {}, "Save settings");
    save.addEventListener("click", async () => {
      const changed = {}; for (const [k, i] of Object.entries(inputs)) { const v = val(i); if (v !== i.s.value) changed[k] = v; }
      if (!Object.keys(changed).length) return MV.toast("No changes.");
      await MV.act(() => MV.put("/admin/settings", { values: changed }), "Settings saved.", onSaved);
    });
    const reset = h("button", { class: "ghost" }, "Reset to defaults");
    reset.addEventListener("click", async () => { if (MV.confirm("Reset these settings to their defaults?")) await MV.act(() => MV.post("/admin/settings/reset", { keys: list.map((s) => s.key) }), "Reset.", onSaved); });
    return h("div", { class: "card" }, h("h3", {}, title || "Settings"), h("div", { class: "tw" }, h("table", {}, h("tbody", {}, rows))),
      h("div", { class: "bar", style: "margin:.8rem 0 0" }, save, reset));
  };
})();
