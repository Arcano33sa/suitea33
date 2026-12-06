'use strict';
/*
  GET /api/audit?limit&before&userId&entity&store&recordId&from&to&internos=1
  Historial (bitácora) de quién hizo qué. Requiere sesión. Solo lectura.
*/
const { handler, sendJson } = require('../../_lib/http');
const { getDb } = require('../../_lib/db');
const { requireUser } = require('../../_lib/auth');
const { listAudit } = require('../../_lib/auditlog');

module.exports = handler(['GET'], async (req, res) => {
  const db = await getDb();
  await requireUser(db, req);
  const result = await listAudit(db, req.query || {});
  sendJson(res, 200, { ok: true, ...result });
});
