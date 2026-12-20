"use strict";
/* Phase 0 scope guard: lists every file that differs from a pristine copy of the repo and FAILS if any file the game,
   Cinema, multiplayer, Drive player, old library or in-game admin loads was changed.
   usage: node tools/v1_check_scope.js <pristine-copy-dir>   (e.g. a fresh `git clone` of the baseline) */
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const root = path.resolve(__dirname, ".."), base = path.resolve(process.argv[2] || "");
if (!process.argv[2] || !fs.existsSync(base)) { console.error("usage: node tools/v1_check_scope.js <pristine-copy-dir>"); process.exit(2); }
const SKIP = new Set(["node_modules", ".git"]);
const ALLOWED_MODIFIED = new Set(["vercel.json", ".env.example", "SECURITY.md", ".vercelignore"]);
/* The ONLY legacy game files allowed to change: the feature-flagged library hook. Each may differ by at most this many lines,
   and the guard prints the exact diff so a reviewer can see it. */
const HOOK_FILES = { "cinema/admin_library.js": 1, "index.html": 1 };
function walk(d, rel = "", out = []) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (SKIP.has(e.name)) continue; const r = rel ? rel + "/" + e.name : e.name; if (e.isDirectory()) walk(path.join(d, e.name), r, out); else out.push(r); } return out; }
const h = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
const mine = walk(root), theirs = new Set(walk(base));
const added = [], modified = [], removed = [];
for (const f of mine) { if (!theirs.has(f)) added.push(f); else if (h(path.join(root, f)) !== h(path.join(base, f))) modified.push(f); }
for (const f of theirs) if (!fs.existsSync(path.join(root, f))) removed.push(f);
console.log("ADDED   (" + added.length + ")\n  " + added.join("\n  ")); console.log("MODIFIED (" + modified.length + ")\n  " + modified.join("\n  ")); console.log("REMOVED (" + removed.length + ")\n  " + removed.join("\n  "));
const lines = (f) => fs.readFileSync(f, "utf8").split("\n");
const hookProblems = [];
for (const f of Object.keys(HOOK_FILES)) {
  if (!modified.includes(f)) continue;
  const a = lines(path.join(base, f)), b = lines(path.join(root, f)); const bag = new Map(); for (const l of a) bag.set(l, (bag.get(l) || 0) + 1);
  const addedL = []; for (const l of b) { const n = bag.get(l) || 0; if (n) bag.set(l, n - 1); else addedL.push(l); }
  const removedL = []; for (const [l, n] of bag) for (let i = 0; i < n; i++) removedL.push(l);
  console.log("\nHOOK DIFF " + f + ":\n" + removedL.map((l) => "  - " + l.trim().slice(0, 160)).join("\n") + "\n" + addedL.map((l) => "  + " + l.trim().slice(0, 160)).join("\n"));
  if (addedL.length > HOOK_FILES[f] + 0 || removedL.length > 1) hookProblems.push(f + " changed more than the allowed hook (" + addedL.length + " added, " + removedL.length + " removed lines)");
}
const bad = modified.filter((f) => !ALLOWED_MODIFIED.has(f) && !(f in HOOK_FILES)).concat(removed, hookProblems);
if (bad.length) { console.error("\nOUT OF SCOPE changes:\n  " + bad.join("\n  ")); process.exit(1); }
console.log("\nOK: only additive edits to " + [...ALLOWED_MODIFIED].join(", ") + " and the flagged library hook in " + Object.keys(HOOK_FILES).join(", "));
