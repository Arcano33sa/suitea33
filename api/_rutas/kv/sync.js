'use strict';
/*
  POST /api/kv/sync { since, deviceId, local? } — cambios de claves compartidas desde "since".
  Ver api/_lib/kv.js. Requiere sesión.
*/
const { handler, sendJson, readJsonBody } = require('../../_lib/http');
const { getDb } = require('../../_lib/db');
const { requireUser } = require('../../_lib/auth');
const { syncKv } = require('../../_lib/kv');

module.exports = handler(['POST'], async (req, res) => {
  const db = await getDb();
  const actor = await requireUser(db, req);
  const body = await readJsonBody(req, { limit: 4 * 1024 * 1024 });
  const result = await syncKv(db, body, { actorId: actor.id, req });
  sendJson(res, 200, { ok: true, ...result });
});
