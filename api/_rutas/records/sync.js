'use strict';
/*
  POST /api/records/sync { since, deviceId, stores, local? } — cambios de registros desde "since".
  Requiere sesión. Ver api/_lib/records.js.
*/
const { handler, sendJson, readJsonBody } = require('../../_lib/http');
const { getDb } = require('../../_lib/db');
const { requireUser } = require('../../_lib/auth');
const { syncRecords } = require('../../_lib/records');

module.exports = handler(['POST'], async (req, res) => {
  const db = await getDb();
  const actor = await requireUser(db, req);
  const body = await readJsonBody(req, { limit: 4 * 1024 * 1024 });
  const result = await syncRecords(db, body, { actorId: actor.id, req });
  sendJson(res, 200, { ok: true, ...result });
});
