#!/usr/bin/env node
"use strict";
/* Generates the value for MV_ADMIN_PASSWORD_HASH. The plaintext password is never stored anywhere — only this
   salted scrypt hash goes into your environment variables.
   Usage:  node tools/hash_admin_password.js "your-chosen-password"          */
const crypto = require("crypto");
const password = process.argv[2];
if (!password) { console.error('Usage: node tools/hash_admin_password.js "your-chosen-password"'); process.exit(1); }
if (password.length < 8) { console.error("Choose a password of at least 8 characters."); process.exit(1); }
const salt = crypto.randomBytes(16);
const hash = crypto.scryptSync(password, salt, 64);
console.log("MV_ADMIN_PASSWORD_HASH=" + salt.toString("hex") + ":" + hash.toString("hex"));
console.log("\nSet this (the whole line above) as the MV_ADMIN_PASSWORD_HASH environment variable in Vercel.");
console.log("The password itself isn't stored anywhere — if you lose it, generate a new hash with a new password.");
