'use strict';
/*
  Suite A33 — consulta de la bitácora (audit_log) para Configuración > Historial. Etapa 11.
  Solo lectura. La lista devuelve un resumen; el detalle trae el antes/después completo.
*/
const { HttpError } = require('./http');

const ENTITIES = new Set(['auth', 'users', 'kv', 'record', 'upload', 'database']);
const INTERNAL_ACTIONS = ['record.ids']; // reservas de ids/consecutivos: ocultas salvo que se pidan
const MAX_LIMIT = 200;

function intOrNull(v){
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function parseJson(text){
  if (text == null) return null;
  try{ return JSON.parse(String(text)); }catch(_){ return null; }
}

function summaryRow(r){
  return {
    id: Number(r.id),
    at: String(r.at),
    userId: r.user_id == null ? null : Number(r.user_id),
    userName: r.user_name == null ? null : String(r.user_name),
    action: String(r.action),
    entity: String(r.entity),
    store: r.store == null ? null : String(r.store),
    recordId: r.record_id == null ? null : String(r.record_id),
    hasBefore: r.before_len != null && Number(r.before_len) > 0,
    hasAfter: r.after_len != null && Number(r.after_len) > 0
  };
}

/*
  Filtros: { limit, before (id), userId, entity, store, recordId, from, to (ISO), internos }
  Devuelve { entries, nextBefore } (nextBefore = null si no hay más).
*/
async function listAudit(db, q = {}){
  const limit = Math.min(intOrNull(q.limit) || 50, MAX_LIMIT);
  const where = [];
  const args = [];
  const before = intOrNull(q.before);
  if (before){ where.push('a.id < ?'); args.push(before); }
  const userId = intOrNull(q.userId);
  if (userId){ where.push('a.user_id = ?'); args.push(userId); }
  if (q.entity){
    if (!ENTITIES.has(String(q.entity))) throw new HttpError(400, 'INVALID_ENTITY', 'Tipo de registro inválido.');
    where.push('a.entity = ?'); args.push(String(q.entity));
  }
  if (q.store){ where.push('a.store = ?'); args.push(String(q.store).slice(0, 80)); }
  if (q.recordId){ where.push('a.record_id = ?'); args.push(String(q.recordId).slice(0, 200)); }
  if (q.from){ where.push('a.at >= ?'); args.push(String(q.from).slice(0, 40)); }
  if (q.to){ where.push('a.at <= ?'); args.push(String(q.to).slice(0, 40)); }
  if (String(q.internos || '') !== '1'){
    where.push('a.action NOT IN (' + INTERNAL_ACTIONS.map(() => '?').join(', ') + ')');
    args.push(...INTERNAL_ACTIONS);
  }
  const sql = 'SELECT a.id, a.at, a.user_id, u.name AS user_name, a.action, a.entity, a.store, a.record_id, ' +
    'length(a.before) AS before_len, length(a.after) AS after_len ' +
    'FROM audit_log a LEFT JOIN users u ON u.id = a.user_id ' +
    (where.length ? 'WHERE ' + where.join(' AND ') + ' ' : '') +
    'ORDER BY a.id DESC LIMIT ?';
  const rs = await db.execute({ sql, args: [...args, limit + 1] });
  const rows = rs.rows.slice(0, limit).map(summaryRow);
  return { entries: rows, nextBefore: rs.rows.length > limit ? rows[rows.length - 1].id : null };
}

async function getAuditEntry(db, id){
  const n = intOrNull(id);
  if (!n) throw new HttpError(404, 'AUDIT_NOT_FOUND', 'El registro de historial no existe.');
  const rs = await db.execute({
    sql: 'SELECT a.*, u.name AS user_name, length(a.before) AS before_len, length(a.after) AS after_len FROM audit_log a LEFT JOIN users u ON u.id = a.user_id WHERE a.id = ?',
    args: [n]
  });
  const r = rs.rows[0];
  if (!r) throw new HttpError(404, 'AUDIT_NOT_FOUND', 'El registro de historial no existe.');
  return { ...summaryRow(r), before: parseJson(r.before), after: parseJson(r.after), ip: r.ip == null ? null : String(r.ip), userAgent: r.user_agent == null ? null : String(r.user_agent) };
}

module.exports = { ENTITIES, INTERNAL_ACTIONS, listAudit, getAuditEntry };
