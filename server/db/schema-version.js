"use strict";
/* The newest migration this version of the code needs. The API refuses to serve protected routes against an older
   schema (see server/install-state.js), so new code can never run half-migrated. Bump this with every migration. */
module.exports = { REQUIRED_MIGRATION: "0006" };
