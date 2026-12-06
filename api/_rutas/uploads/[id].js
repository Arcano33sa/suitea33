'use strict';
/*
  GET  /api/uploads/:id               — estado y resumen de una subida.
  GET  /api/uploads/:id?contenido=1   — descarga el paquete JSON recibido (solo si está completo).
  POST /api/uploads/:id { type: 'part', index, data } — guarda una parte (reintento idempotente).
  POST /api/uploads/:id { type: 'complete' }          — une, verifica (bytes + SHA-256) y valida.
  Requiere sesión. Los datos no se aplican a la Suite en esta etapa.
*/
const { handler, sendJson, readJsonBody, HttpError, sendDownload } = require('../../_lib/http');
const { getDb } = require('../../_lib/db');
const { requireUser } = require('../../_lib/auth');
const { requireUpload, savePart, completeUpload, readPayload, publicUpload } = require('../../_lib/uploads');
const { writeAudit } = require('../../_lib/audit');

function routeId(req){
  if (req.query && req.query.id != null) return req.query.id;
  const m = /\/api\/uploads\/([^/?#]+)/.exec(String(req.url || ''));
  return m ? decodeURIComponent(m[1]) : '';
}

function wantsContent(req){
  if (req.query && req.query.contenido != null) return String(req.query.contenido) === '1';
  try{ return new URL(String(req.url || ''), 'http://x').searchParams.get('contenido') === '1'; }catch(_){ return false; }
}

module.exports = handler(['GET', 'POST'], async (req, res) => {
  const db = await getDb();
  const actor = await requireUser(db, req);
  const id = routeId(req);

  if (req.method === 'GET'){
    const row = await requireUpload(db, id);
    if (!wantsContent(req)) return sendJson(res, 200, { ok: true, upload: publicUpload(row) });
    if (row.status !== 'completo') throw new HttpError(409, 'UPLOAD_NOT_COMPLETE', 'La subida no está completa.');
    const text = (await readPayload(db, row.id)).map(p => String(p.data)).join('');
    await writeAudit(db, { req, userId: actor.id, action: 'upload.download', entity: 'upload', recordId: Number(row.id) });
    return sendDownload(req, res, Buffer.from(text, 'utf8'), { contentType: 'application/json; charset=utf-8', fileName: 'subida-' + Number(row.id) + '.json' });
  }

  const body = await readJsonBody(req, { limit: 4 * 1024 * 1024 });
  const type = body && body.type;
  if (type === 'part'){
    const saved = await savePart(db, id, body);
    return sendJson(res, 200, { ok: true, part: saved });
  }
  if (type === 'complete'){
    const row = await completeUpload(db, id, { actorId: actor.id, req });
    return sendJson(res, 200, { ok: true, upload: publicUpload(row) });
  }
  throw new HttpError(400, 'INVALID_TYPE', 'Tipo de operación inválido (part o complete).');
});
