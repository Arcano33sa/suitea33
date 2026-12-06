'use strict';
/*
  PUT /api/kv/:key { value, baseRev } | { deleted: true, baseRev } — guarda o borra una clave
  compartida. 409 KV_CONFLICT con { current } si otro dispositivo la cambió antes.
  Requiere sesión. Ver api/_lib/kv.js.
*/
const { handler, sendJson, readJsonBody } = require('../../_lib/http');
const { getDb } = require('../../_lib/db');
const { requireUser } = require('../../_lib/auth');
const { putKey } = require('../../_lib/kv');

function routeKey(req){
  if (req.query && req.query.key != null) return String(req.query.key);
  const m = /\/api\/kv\/([^/?#]+)/.exec(String(req.url || ''));
  return m ? decodeURIComponent(m[1]) : '';
}

module.exports = handler(['PUT'], async (req, res) => {
  const db = await getDb();
  const actor = await requireUser(db, req);
  const body = await readJsonBody(req, { limit: 4 * 1024 * 1024 });
  const result = await putKey(db, routeKey(req), body, { actorId: actor.id, req });
  sendJson(res, 200, { ok: true, ...result });
});
