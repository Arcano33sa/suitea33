'use strict';
/*
  GET /api/audit/:id — un registro del historial con el antes y el después completos.
  Requiere sesión. Solo lectura.
*/
const { handler, sendJson } = require('../../_lib/http');
const { getDb } = require('../../_lib/db');
const { requireUser } = require('../../_lib/auth');
const { getAuditEntry } = require('../../_lib/auditlog');

function routeId(req){
  if (req.query && req.query.id != null) return req.query.id;
  const m = /\/api\/audit\/([^/?#]+)/.exec(String(req.url || ''));
  return m ? decodeURIComponent(m[1]) : '';
}

module.exports = handler(['GET'], async (req, res) => {
  const db = await getDb();
  await requireUser(db, req);
  sendJson(res, 200, { ok: true, entry: await getAuditEntry(db, routeId(req)) });
});
