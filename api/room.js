"use strict";
/* POST /api/room  ->  { code: "MV2.<roomId>.<key>", roomId, expiresAt }
   Called by the host. The code is the invite: whoever holds it can join that one room.
   Method, origin, rate limit and error handling are in mv.endpoint (api/_mv.js). */
const mv = require("./_mv");

module.exports = mv.endpoint("room", async (req, res) => {
  const cfg = mv.config(); if (!cfg) return mv.notConfigured(res);
  const roomId = mv.newRoomId(), key = mv.roomKey(cfg.roomSecret, roomId);
  return mv.send(res, 200, { code: `MV2.${roomId}.${key}`, roomId, expiresAt: Date.now() + mv.ROOM_TTL_MS });
});
