'use strict';
/*
  Suite A33 — bitácora (audit_log): quién hizo qué, cuándo y desde dónde.
  Nunca guarda contraseñas ni hashes.
*/
const { clientIp } = require('./http');

const SENSITIVE_FIELDS = new Set(['password', 'password_hash', 'passwordHash', 'currentPassword', 'newPassword']);

function sanitize(value){
  if (value == null) return null;
  if (Array.isArray(value)) return value.map(sanitize);
  if (typeof value !== 'object') return value;
  const out = {};
  for (const [k, v] of Object.entries(value)){
    if (SENSITIVE_FIELDS.has(k)) continue;
    out[k] = (v && typeof v === 'object') ? sanitize(v) : v;
  }
  return out;
}

function toJsonOrNull(value){
  return value == null ? null : JSON.stringify(sanitize(value));
}

/*
  Construye la sentencia de auditoría para ejecutarla dentro de la misma transacción
  que el cambio (executor = db o tx).
*/
function auditStatement({ req, userId = null, action, entity, store = null, recordId = null, before = null, after = null, at, origin = null }){
  const ua = req && req.headers ? String(req.headers['user-agent'] || '').slice(0, 300) : '';
  return {
    sql: `INSERT INTO audit_log (at, user_id, action, entity, store, record_id, before, after, ip, user_agent, origin)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      at || new Date().toISOString(),
      userId == null ? null : Number(userId),
      String(action),
      String(entity),
      store == null ? null : String(store),
      recordId == null ? null : String(recordId),
      toJsonOrNull(before),
      toJsonOrNull(after),
      req ? String(clientIp(req)).slice(0, 100) : null,
      ua || null,
      toJsonOrNull(origin)
    ]
  };
}

async function writeAudit(executor, entry){
  await executor.execute(auditStatement(entry));
}

module.exports = { sanitize, auditStatement, writeAudit };
