'use strict';
/*
  Suite A33 — subidas de datos locales (Etapa 5 del refactor SQLite).

  Un dispositivo sube su respaldo completo JSON (el mismo formato de Configuración > Respaldo)
  por partes. Al completar, el servidor une las partes, verifica bytes + SHA-256, valida la
  estructura y guarda un resumen. Los datos NO se aplican a la Suite (kv/records): quedan
  guardados para una importación posterior y explícita.
*/
const crypto = require('node:crypto');
const { HttpError } = require('./http');
const { auditStatement } = require('./audit');

const MAX_PARTS = 400;
const MAX_TOTAL_BYTES = 200 * 1024 * 1024; // 200 MB
const MAX_PART_BYTES = 3 * 1024 * 1024;    // por parte (UTF-8)
const SHA256_RX = /^[a-f0-9]{64}$/;

function nowIso(){ return new Date().toISOString(); }

function cleanLabel(value){
  const s = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  if (!s) throw new HttpError(400, 'DEVICE_LABEL_REQUIRED', 'Indica un nombre para este dispositivo.');
  if (s.length > 80) throw new HttpError(400, 'DEVICE_LABEL_TOO_LONG', 'El nombre del dispositivo admite hasta 80 caracteres.');
  return s;
}

function intIn(value, min, max, code, message){
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new HttpError(400, code, message);
  return n;
}

function publicUpload(row){
  if (!row) return null;
  let summary = null;
  try{ summary = row.summary ? JSON.parse(row.summary) : null; }catch(_){ summary = null; }
  return {
    id: Number(row.id),
    status: String(row.status),
    deviceLabel: String(row.device_label),
    totalParts: Number(row.total_parts),
    totalBytes: Number(row.total_bytes),
    receivedParts: row.received_parts == null ? undefined : Number(row.received_parts),
    summary,
    error: row.error == null ? null : String(row.error),
    createdAt: String(row.created_at),
    createdBy: row.created_by == null ? null : Number(row.created_by),
    createdByName: row.created_by_name == null ? null : String(row.created_by_name),
    completedAt: row.completed_at == null ? null : String(row.completed_at)
  };
}

const SELECT_UPLOAD = `SELECT u.*, us.name AS created_by_name,
  (SELECT COUNT(*) FROM upload_parts p WHERE p.upload_id = u.id) AS received_parts
  FROM uploads u LEFT JOIN users us ON us.id = u.created_by`;

async function getUpload(db, id){
  const rs = await db.execute({ sql: SELECT_UPLOAD + ' WHERE u.id = ?', args: [Number(id)] });
  return rs.rows[0] || null;
}

async function requireUpload(db, id){
  const n = Number(id);
  if (!Number.isInteger(n) || n < 1) throw new HttpError(404, 'UPLOAD_NOT_FOUND', 'La subida no existe.');
  const row = await getUpload(db, n);
  if (!row) throw new HttpError(404, 'UPLOAD_NOT_FOUND', 'La subida no existe.');
  return row;
}

async function listUploads(db, { limit = 50 } = {}){
  const rs = await db.execute({ sql: SELECT_UPLOAD + ' ORDER BY u.id DESC LIMIT ?', args: [limit] });
  return rs.rows;
}

async function createUpload(db, body, { actorId, req }){
  const deviceLabel = cleanLabel(body && body.deviceLabel);
  const totalParts = intIn(body && body.totalParts, 1, MAX_PARTS, 'INVALID_TOTAL_PARTS', 'Cantidad de partes inválida.');
  const totalBytes = intIn(body && body.totalBytes, 1, MAX_TOTAL_BYTES, 'INVALID_TOTAL_BYTES', 'El paquete está vacío o supera el máximo permitido (200 MB).');
  const sha256 = String((body && body.sha256) || '').toLowerCase();
  if (!SHA256_RX.test(sha256)) throw new HttpError(400, 'INVALID_SHA256', 'Huella SHA-256 inválida.');
  const ua = req && req.headers ? String(req.headers['user-agent'] || '').slice(0, 300) : null;
  const at = nowIso();

  const tx = await db.transaction('write');
  try{
    const ins = await tx.execute({
      sql: `INSERT INTO uploads (status, device_label, user_agent, total_parts, total_bytes, sha256, created_at, created_by)
            VALUES ('recibiendo', ?, ?, ?, ?, ?, ?, ?)`,
      args: [deviceLabel, ua, totalParts, totalBytes, sha256, at, actorId]
    });
    const id = Number(ins.lastInsertRowid);
    await tx.execute(auditStatement({ req, userId: actorId, action: 'upload.create', entity: 'upload', recordId: id,
      after: { deviceLabel, totalParts, totalBytes }, at }));
    await tx.commit();
    return getUpload(db, id);
  }catch(error){
    try{ await tx.rollback(); }catch(_){ }
    throw error;
  }finally{
    try{ tx.close(); }catch(_){ }
  }
}

async function savePart(db, id, body){
  const row = await requireUpload(db, id);
  if (row.status !== 'recibiendo') throw new HttpError(409, 'UPLOAD_CLOSED', 'Esta subida ya está cerrada.');
  const index = intIn(body && body.index, 0, Number(row.total_parts) - 1, 'INVALID_PART_INDEX', 'Número de parte inválido.');
  const data = body && body.data;
  if (typeof data !== 'string' || !data.length) throw new HttpError(400, 'INVALID_PART_DATA', 'La parte está vacía.');
  const bytes = Buffer.byteLength(data, 'utf8');
  if (bytes > MAX_PART_BYTES) throw new HttpError(413, 'PART_TOO_LARGE', 'La parte supera el tamaño máximo.');
  // Reintento idempotente: la misma parte puede reenviarse si se perdió la respuesta.
  await db.execute({
    sql: `INSERT INTO upload_parts (upload_id, idx, data, bytes) VALUES (?, ?, ?, ?)
          ON CONFLICT (upload_id, idx) DO UPDATE SET data = excluded.data, bytes = excluded.bytes`,
    args: [Number(row.id), index, data, bytes]
  });
  return { index, bytes };
}

async function readPayload(db, id){
  const rs = await db.execute({ sql: 'SELECT idx, data FROM upload_parts WHERE upload_id = ? ORDER BY idx', args: [Number(id)] });
  return rs.rows;
}

// Valida que sea un respaldo completo de la Suite y arma un resumen (sin datos).
function summarizeBackup(obj){
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('El paquete no es un objeto JSON.');
  const meta = obj.meta && typeof obj.meta === 'object' ? obj.meta : null;
  const data = obj.data && typeof obj.data === 'object' ? obj.data : null;
  if (!meta || !data) throw new Error('Falta meta o data: no es un respaldo de la Suite.');
  const backupType = String(meta.backupType || '').toLowerCase();
  if (backupType !== 'full') throw new Error('Solo se aceptan respaldos completos (backupType "full").');
  const idb = data.indexedDB && typeof data.indexedDB === 'object' ? data.indexedDB : null;
  const ls = data.localStorage && typeof data.localStorage === 'object' ? data.localStorage : null;
  if (!idb || !ls) throw new Error('Falta data.indexedDB o data.localStorage.');

  const databases = {};
  let records = 0;
  for (const [dbName, stores] of Object.entries(idb)){
    if (!stores || typeof stores !== 'object') throw new Error('Base local inválida: ' + dbName);
    databases[dbName] = {};
    for (const [store, rows] of Object.entries(stores)){
      if (!Array.isArray(rows)) throw new Error('Almacén inválido: ' + dbName + '/' + store);
      databases[dbName][store] = rows.length;
      records += rows.length;
    }
  }
  return {
    appName: meta.appName || null,
    exportedAt: meta.exportedAt || meta.fechaHoraExportacion || null,
    version: meta.version || null,
    schemaVersion: meta.schemaVersion == null ? null : meta.schemaVersion,
    dbVersions: meta.dbVersions && typeof meta.dbVersions === 'object' ? meta.dbVersions : {},
    databases,
    indexedDBRecords: records,
    localStorageKeys: Object.keys(ls).length
  };
}

async function completeUpload(db, id, { actorId, req }){
  const row = await requireUpload(db, id);
  if (row.status === 'completo') return row; // idempotente
  if (row.status !== 'recibiendo') throw new HttpError(409, 'UPLOAD_CLOSED', 'Esta subida ya está cerrada.');
  const parts = await readPayload(db, row.id);
  const total = Number(row.total_parts);
  if (parts.length !== total || parts.some((p, i) => Number(p.idx) !== i)){
    throw new HttpError(409, 'UPLOAD_INCOMPLETE', 'Faltan partes: recibidas ' + parts.length + ' de ' + total + '.');
  }
  const text = parts.map(p => String(p.data)).join('');
  const buffer = Buffer.from(text, 'utf8');
  const hash = crypto.createHash('sha256').update(buffer).digest('hex');

  let summary = null;
  let failure = null;
  if (buffer.length !== Number(row.total_bytes)) failure = 'El tamaño recibido (' + buffer.length + ' bytes) no coincide con el declarado (' + row.total_bytes + ').';
  else if (hash !== String(row.sha256)) failure = 'La huella SHA-256 no coincide: el paquete llegó alterado o incompleto.';
  else {
    try{ summary = summarizeBackup(JSON.parse(text)); }
    catch(error){ failure = 'Paquete inválido: ' + String(error && error.message || error); }
  }

  const at = nowIso();
  const status = failure ? 'rechazado' : 'completo';
  await db.batch([
    {
      sql: `UPDATE uploads SET status = ?, summary = ?, error = ?, completed_at = ? WHERE id = ? AND status = 'recibiendo'`,
      args: [status, summary ? JSON.stringify(summary) : null, failure, at, Number(row.id)]
    },
    auditStatement({ req, userId: actorId, action: failure ? 'upload.reject' : 'upload.complete', entity: 'upload', recordId: Number(row.id),
      after: failure ? { error: failure } : { bytes: buffer.length, indexedDBRecords: summary.indexedDBRecords, localStorageKeys: summary.localStorageKeys }, at })
  ], 'write');

  const updated = await getUpload(db, row.id);
  if (failure) throw new HttpError(422, 'UPLOAD_REJECTED', failure, { upload: publicUpload(updated) });
  return updated;
}

module.exports = {
  MAX_PARTS, MAX_TOTAL_BYTES, MAX_PART_BYTES,
  publicUpload, getUpload, requireUpload, listUploads, createUpload, savePart, readPayload, completeUpload, summarizeBackup
};
