'use strict';
/*
  Suite A33 — claves compartidas (antes localStorage) en la tabla kv. Etapa 6 del refactor SQLite.

  - El valor de localStorage es siempre un texto; aquí se guarda como JSON string (kv.value
    exige JSON válido) y la API lo devuelve tal cual (texto).
  - rev: versión por clave para detectar escrituras simultáneas (409 si baseRev no coincide).
  - seq: número global creciente; /api/kv/sync devuelve "lo que cambió desde seq N".
  - deleted: borrado lógico para que los demás dispositivos también borren la clave.
  - Primera sincronización de un dispositivo: las claves que el servidor no tiene se siembran
    con el valor del dispositivo; si el servidor ya tenía otro valor, el local se guarda en
    kv_device_copies (no se pierde) y gana el servidor.
*/
const { HttpError } = require('./http');
const { auditStatement } = require('./audit');

const KEY_RX = /^(arcano33_|a33_|suite_a33_)[A-Za-z0-9_.:-]{1,190}$/;
const MAX_VALUE_BYTES = 2 * 1024 * 1024; // con escapes JSON, la petición cabe en el tope de Vercel (4,5 MB)
const MAX_SYNC_LOCAL_KEYS = 500;

function nowIso(){ return new Date().toISOString(); }

function checkKey(key){
  const k = String(key || '');
  if (!KEY_RX.test(k)) throw new HttpError(400, 'INVALID_KEY', 'Clave inválida: debe usar los prefijos de la Suite.');
  return k;
}

function checkValue(value){
  if (typeof value !== 'string') throw new HttpError(400, 'INVALID_VALUE', 'El valor debe ser texto.');
  if (Buffer.byteLength(value, 'utf8') > MAX_VALUE_BYTES) throw new HttpError(413, 'VALUE_TOO_LARGE', 'El valor supera el máximo (2 MB).');
  return value;
}

function decode(row){
  if (!row) return null;
  let value = null;
  if (!Number(row.deleted)){
    try{ value = JSON.parse(String(row.value)); }catch(_){ value = null; }
    if (typeof value !== 'string') value = null;
  }
  return { key: String(row.key), value, rev: Number(row.rev), deleted: Number(row.deleted) === 1, seq: Number(row.seq) };
}

async function nextSeq(tx){
  const rs = await tx.execute("UPDATE counters SET value = value + 1 WHERE name = 'kv' RETURNING value");
  return Number(rs.rows[0].value);
}

async function currentSeq(executor){
  const rs = await executor.execute("SELECT value FROM counters WHERE name = 'kv'");
  return rs.rows.length ? Number(rs.rows[0].value) : 0;
}

async function withTx(db, fn){
  const tx = await db.transaction('write');
  try{
    const out = await fn(tx);
    await tx.commit();
    return out;
  }catch(error){
    try{ await tx.rollback(); }catch(_){ }
    throw error;
  }finally{
    try{ tx.close(); }catch(_){ }
  }
}

function sizeOf(value){ return value == null ? 0 : Buffer.byteLength(value, 'utf8'); }

/*
  PUT de una clave. { value (texto) | deleted: true, baseRev }.
  baseRev = rev que el dispositivo conocía (0 si creía que no existía).
*/
async function putKey(db, key, body, { actorId, req }){
  const k = checkKey(key);
  const deleted = !!(body && body.deleted === true);
  const value = deleted ? null : checkValue(body && body.value);
  const baseRev = Number(body && body.baseRev);
  if (!Number.isInteger(baseRev) || baseRev < 0) throw new HttpError(400, 'INVALID_BASE_REV', 'baseRev inválido.');

  return withTx(db, async (tx) => {
    const rs = await tx.execute({ sql: 'SELECT * FROM kv WHERE key = ?', args: [k] });
    const row = rs.rows[0] || null;
    const currentRev = row ? Number(row.rev) : 0;
    if (baseRev !== currentRev){
      throw new HttpError(409, 'KV_CONFLICT', 'Otro dispositivo cambió este dato.', { current: decode(row) || { key: k, value: null, rev: 0, deleted: true } });
    }
    const at = nowIso();
    const seq = await nextSeq(tx);
    const stored = JSON.stringify(deleted ? '' : value);
    if (row){
      await tx.execute({
        sql: 'UPDATE kv SET value = ?, rev = rev + 1, deleted = ?, seq = ?, updated_at = ?, updated_by = ? WHERE key = ?',
        args: [stored, deleted ? 1 : 0, seq, at, actorId, k]
      });
    }else{
      if (deleted) return { key: k, rev: 0, seq: await currentSeq(tx), deleted: true, noop: true };
      await tx.execute({
        sql: 'INSERT INTO kv (key, value, rev, deleted, seq, created_at, created_by, updated_at, updated_by) VALUES (?, ?, 1, 0, ?, ?, ?, ?, ?)',
        args: [k, stored, seq, at, actorId, at, actorId]
      });
    }
    await tx.execute(auditStatement({
      req, userId: actorId, action: deleted ? 'kv.delete' : 'kv.set', entity: 'kv', recordId: k, at,
      before: row ? { rev: currentRev, bytes: Number(row.deleted) ? 0 : sizeOf(decode(row).value) } : null,
      after: { rev: currentRev + 1, bytes: sizeOf(value) }
    }));
    return { key: k, rev: currentRev + 1, seq, deleted };
  });
}

/*
  POST /api/kv/sync { since, deviceId, local? }
  - local (solo en la primera sincronización del dispositivo): { clave: valor } del dispositivo.
  - Devuelve { seq, changes: [{ key, value, rev, deleted }] } con lo cambiado desde since.
*/
async function syncKv(db, body, { actorId, req }){
  const since = Number(body && body.since);
  if (!Number.isInteger(since) || since < 0) throw new HttpError(400, 'INVALID_SINCE', 'since inválido.');
  const deviceId = String((body && body.deviceId) || '').slice(0, 80);
  const local = body && body.local;
  let seeded = [];
  let copied = [];

  if (local != null){
    if (typeof local !== 'object' || Array.isArray(local)) throw new HttpError(400, 'INVALID_LOCAL', 'local inválido.');
    if (!deviceId) throw new HttpError(400, 'DEVICE_REQUIRED', 'Falta el identificador del dispositivo.');
    const entries = Object.entries(local);
    if (entries.length > MAX_SYNC_LOCAL_KEYS) throw new HttpError(413, 'TOO_MANY_KEYS', 'Demasiadas claves en una sola sincronización.');
    for (const [k, v] of entries){ checkKey(k); checkValue(v); }

    await withTx(db, async (tx) => {
      const at = nowIso();
      for (const [k, v] of entries){
        const rs = await tx.execute({ sql: 'SELECT * FROM kv WHERE key = ?', args: [k] });
        const row = rs.rows[0] || null;
        if (!row){
          const seq = await nextSeq(tx);
          await tx.execute({
            sql: 'INSERT INTO kv (key, value, rev, deleted, seq, created_at, created_by, updated_at, updated_by) VALUES (?, ?, 1, 0, ?, ?, ?, ?, ?)',
            args: [k, JSON.stringify(v), seq, at, actorId, at, actorId]
          });
          seeded.push(k);
          continue;
        }
        const current = decode(row);
        if (current.deleted || current.value !== v){
          await tx.execute({
            sql: 'INSERT INTO kv_device_copies (at, user_id, device_id, key, value, server_rev) VALUES (?, ?, ?, ?, ?, ?)',
            args: [at, actorId, deviceId, k, v, current.rev]
          });
          copied.push(k);
        }
      }
      if (seeded.length || copied.length){
        await tx.execute(auditStatement({ req, userId: actorId, action: 'kv.first_sync', entity: 'kv', at,
          after: { deviceId, seeded, copiedBecauseServerHadOtherValue: copied } }));
      }
    });
  }

  const rs = await db.execute({ sql: 'SELECT * FROM kv WHERE seq > ? ORDER BY seq', args: [since] });
  const seq = await currentSeq(db);
  const changes = rs.rows.map(decode).map(({ key, value, rev, deleted }) => ({ key, value, rev, deleted }));
  return { seq, changes, seeded, copied };
}

module.exports = { KEY_RX, MAX_VALUE_BYTES, checkKey, putKey, syncKv, currentSeq };
