'use strict';
/*
  GET  /api/uploads — subidas de datos locales recibidas (sin el contenido).
  POST /api/uploads { deviceLabel, totalParts, totalBytes, sha256 } — abre una subida.
  Requiere sesión. Ver api/_lib/uploads.js.
*/
const { handler, sendJson, readJsonBody } = require('../../_lib/http');
const { getDb } = require('../../_lib/db');
const { requireUser } = require('../../_lib/auth');
const { listUploads, createUpload, publicUpload } = require('../../_lib/uploads');

module.exports = handler(['GET', 'POST'], async (req, res) => {
  const db = await getDb();
  const actor = await requireUser(db, req);

  if (req.method === 'GET'){
    const rows = await listUploads(db);
    return sendJson(res, 200, { ok: true, uploads: rows.map(publicUpload) });
  }

  const body = await readJsonBody(req, { limit: 8 * 1024 });
  const row = await createUpload(db, body, { actorId: actor.id, req });
  sendJson(res, 201, { ok: true, upload: publicUpload(row) });
});
