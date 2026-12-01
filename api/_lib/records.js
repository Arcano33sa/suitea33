'use strict';
/*
  Suite A33 — registros compartidos (antes IndexedDB) en la tabla records. Etapa 7 del refactor.

  - store = "<base>.<almacén>" (pos.products, pos.extras, ...). id se guarda como texto y
    id_type conserva si era numérico.
  - Escrituras por lotes (una transacción de IndexedDB = una transacción aquí). Si el dispositivo
    manda "base" (cómo estaba el registro antes de su cambio) y otro dispositivo lo cambió
    mientras tanto, se combinan los cambios (merge.js); sin base, gana el último en escribir.
    La bitácora guarda el antes y el después de cada registro.
  - seq global: /api/records/sync devuelve lo cambiado desde seq N para los almacenes pedidos.
  - Primera sincronización de un dispositivo: siembra los registros que el servidor no tiene;
    si ya tenía otra versión del mismo id, gana el servidor y la local se guarda en
    records_device_copies.
  - Bloques de ids: cada dispositivo pide al servidor un rango propio para los registros nuevos
    de almacenes autoincrementales, así dos dispositivos nunca usan el mismo id.
*/
const { HttpError } = require('./http');
const { auditStatement } = require('./audit');
const { mergeValues } = require('./merge');

const STORE_RX = /^(pos|fin)\.[A-Za-z][A-Za-z0-9_]{0,60}$/;
const MAX_RECORD_BYTES = 1024 * 1024;
const MAX_OPS = 2000;
const AUDIT_INLINE_BYTES = 64 * 1024;
const SYNC_PAGE = 1000; // cambios por respuesta de /sync (las respuestas de Vercel tienen tope)

function nowIso(){ return new Date().toISOString(); }

function checkStore(store){
  const s = String(store || '');
  if (!STORE_RX.test(s)) throw new HttpError(400, 'INVALID_STORE', 'Almacén inválido: ' + s.slice(0, 80));
  return s;
}

function encodeId(id){
  if (typeof id === 'number' && Number.isFinite(id)) return { id: String(id), idType: 'number' };
  if (typeof id === 'string' && id.length && id.length <= 200) return { id, idType: 'string' };
  throw new HttpError(400, 'INVALID_RECORD_ID', 'Id de registro inválido (solo números o textos).');
}

function decodeId(id, idType){ return idType === 'number' ? Number(id) : String(id); }

function encodeData(data){
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new HttpError(400, 'INVALID_RECORD_DATA', 'El registro debe ser un objeto.');
  const text = JSON.stringify(data);
  if (Buffer.byteLength(text, 'utf8') > MAX_RECORD_BYTES) throw new HttpError(413, 'RECORD_TOO_LARGE', 'Un registro supera el máximo (1 MB).');
  return text;
}

function forAudit(text){
  if (text == null) return null;
  if (Buffer.byteLength(text, 'utf8') > AUDIT_INLINE_BYTES) return { bytes: Buffer.byteLength(text, 'utf8') };
  try{ return JSON.parse(text); }catch(_){ return null; }
}

function decodeRow(row){
  return {
    store: String(row.store),
    id: decodeId(row.id, String(row.id_type)),
    rev: Number(row.rev),
    deleted: Number(row.deleted) === 1,
    data: Number(row.deleted) === 1 ? null : JSON.parse(String(row.data))
  };
}

async function nextSeq(tx){
  const rs = await tx.execute("UPDATE counters SET value = value + 1 WHERE name = 'records' RETURNING value");
  return Number(rs.rows[0].value);
}

async function currentSeq(executor){
  const rs = await executor.execute("SELECT value FROM counters WHERE name = 'records'");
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

async function upsert(tx, { store, id, idType, text, actorId, at }){
  const rs = await tx.execute({ sql: 'SELECT data, rev, deleted FROM records WHERE store = ? AND id = ?', args: [store, id] });
  const row = rs.rows[0] || null;
  const seq = await nextSeq(tx);
  if (row){
    await tx.execute({
      sql: 'UPDATE records SET data = ?, id_type = ?, rev = rev + 1, deleted = 0, seq = ?, updated_at = ?, updated_by = ? WHERE store = ? AND id = ?',
      args: [text, idType, seq, at, actorId, store, id]
    });
  }else{
    await tx.execute({
      sql: 'INSERT INTO records (store, id, id_type, data, rev, deleted, seq, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, 1, 0, ?, ?, ?, ?, ?)',
      args: [store, id, idType, text, seq, at, actorId, at, actorId]
    });
  }
  return { before: row && !Number(row.deleted) ? String(row.data) : null, rev: row ? Number(row.rev) + 1 : 1, seq };
}

async function markDeleted(tx, { store, id, actorId, at }){
  const rs = await tx.execute({ sql: 'SELECT data, rev, deleted FROM records WHERE store = ? AND id = ?', args: [store, id] });
  const row = rs.rows[0] || null;
  if (!row || Number(row.deleted)) return null;
  const seq = await nextSeq(tx);
  await tx.execute({
    sql: 'UPDATE records SET deleted = 1, rev = rev + 1, seq = ?, updated_at = ?, updated_by = ? WHERE store = ? AND id = ?',
    args: [seq, at, actorId, store, id]
  });
  return { before: String(row.data), rev: Number(row.rev) + 1, seq };
}

/*
  ops: [{ op: 'put', store, id, data } | { op: 'delete', store, id } | { op: 'clear', store }]
  Todo en una transacción (como la transacción de IndexedDB que las originó).
*/
async function writeOps(db, ops, { actorId, req }){
  if (!Array.isArray(ops) || !ops.length) throw new HttpError(400, 'INVALID_OPS', 'No hay operaciones.');
  if (ops.length > MAX_OPS) throw new HttpError(413, 'TOO_MANY_OPS', 'Demasiadas operaciones en una sola escritura.');
  const prepared = ops.map(o => {
    const op = o && o.op;
    const store = checkStore(o && o.store);
    if (op === 'clear') return { op, store };
    if (op !== 'put' && op !== 'delete') throw new HttpError(400, 'INVALID_OP', 'Operación inválida.');
    const enc = encodeId(o.id);
    const hasBase = op === 'put' && o.base != null;
    if (hasBase) encodeData(o.base);
    return { op, store, id: enc.id, idType: enc.idType, text: op === 'put' ? encodeData(o.data) : null,
      data: op === 'put' ? o.data : null, base: hasBase ? o.base : null };
  });

  return withTx(db, async (tx) => {
    const at = nowIso();
    const results = [];
    for (const p of prepared){
      if (p.op === 'clear'){
        const rs = await tx.execute({ sql: 'SELECT id FROM records WHERE store = ? AND deleted = 0', args: [p.store] });
        for (const r of rs.rows) await markDeleted(tx, { store: p.store, id: String(r.id), actorId, at });
        await tx.execute(auditStatement({ req, userId: actorId, action: 'record.clear', entity: 'record', store: p.store, at, after: { removed: rs.rows.length } }));
        results.push({ op: 'clear', store: p.store, removed: rs.rows.length });
        continue;
      }
      if (p.op === 'put'){
        let text = p.text;
        let merged = false;
        if (p.base){
          const cur = (await tx.execute({ sql: 'SELECT data, deleted FROM records WHERE store = ? AND id = ?', args: [p.store, p.id] })).rows[0];
          if (cur && !Number(cur.deleted) && String(cur.data) !== JSON.stringify(p.base)){
            const combined = mergeValues(p.base, p.data, JSON.parse(String(cur.data)));
            const combinedText = JSON.stringify(combined);
            if (combinedText !== p.text){ text = combinedText; merged = true; }
          }
        }
        const r = await upsert(tx, { store: p.store, id: p.id, idType: p.idType, text, actorId, at });
        await tx.execute(auditStatement({ req, userId: actorId, action: r.before == null ? 'record.create' : (merged ? 'record.merge' : 'record.update'), entity: 'record',
          store: p.store, recordId: p.id, at, before: forAudit(r.before), after: forAudit(text) }));
        results.push({ op: 'put', store: p.store, id: decodeId(p.id, p.idType), rev: r.rev, merged });
        continue;
      }
      const r = await markDeleted(tx, { store: p.store, id: p.id, actorId, at });
      if (r){
        await tx.execute(auditStatement({ req, userId: actorId, action: 'record.delete', entity: 'record', store: p.store, recordId: p.id, at, before: forAudit(r.before) }));
      }
      results.push({ op: 'delete', store: p.store, id: decodeId(p.id, p.idType), rev: r ? r.rev : null });
    }
    return { seq: await currentSeq(tx), results };
  });
}

/*
  { since, deviceId, stores: [...], local?: { store: [{ id, data }] } }
*/
async function syncRecords(db, body, { actorId, req }){
  const since = Number(body && body.since);
  if (!Number.isInteger(since) || since < 0) throw new HttpError(400, 'INVALID_SINCE', 'since inválido.');
  const stores = Array.isArray(body && body.stores) ? body.stores.map(checkStore) : [];
  if (!stores.length) throw new HttpError(400, 'INVALID_STORES', 'Indica los almacenes a sincronizar.');
  const deviceId = String((body && body.deviceId) || '').slice(0, 80);
  const local = body && body.local;
  const seeded = [];
  const copied = [];

  if (local != null){
    if (typeof local !== 'object' || Array.isArray(local)) throw new HttpError(400, 'INVALID_LOCAL', 'local inválido.');
    if (!deviceId) throw new HttpError(400, 'DEVICE_REQUIRED', 'Falta el identificador del dispositivo.');
    const items = [];
    for (const [store, rows] of Object.entries(local)){
      checkStore(store);
      if (!stores.includes(store)) throw new HttpError(400, 'INVALID_LOCAL', 'Almacén no solicitado: ' + store);
      if (!Array.isArray(rows)) throw new HttpError(400, 'INVALID_LOCAL', 'local inválido.');
      for (const r of rows){
        const enc = encodeId(r && r.id);
        items.push({ store, id: enc.id, idType: enc.idType, text: encodeData(r.data) });
      }
    }
    if (items.length > 20000) throw new HttpError(413, 'TOO_MANY_RECORDS', 'Demasiados registros en una sola sincronización.');

    await withTx(db, async (tx) => {
      const at = nowIso();
      for (const it of items){
        const rs = await tx.execute({ sql: 'SELECT data, rev, deleted FROM records WHERE store = ? AND id = ?', args: [it.store, it.id] });
        const row = rs.rows[0] || null;
        if (!row){
          const seq = await nextSeq(tx);
          await tx.execute({
            sql: 'INSERT INTO records (store, id, id_type, data, rev, deleted, seq, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, 1, 0, ?, ?, ?, ?, ?)',
            args: [it.store, it.id, it.idType, it.text, seq, at, actorId, at, actorId]
          });
          seeded.push(it.store + '/' + it.id);
          continue;
        }
        if (Number(row.deleted) || String(row.data) !== it.text){
          await tx.execute({
            sql: 'INSERT INTO records_device_copies (at, user_id, device_id, store, record_id, data, server_rev) VALUES (?, ?, ?, ?, ?, ?, ?)',
            args: [at, actorId, deviceId, it.store, it.id, it.text, Number(row.rev)]
          });
          copied.push(it.store + '/' + it.id);
        }
      }
      if (seeded.length || copied.length){
        await tx.execute(auditStatement({ req, userId: actorId, action: 'record.first_sync', entity: 'record', at,
          after: { deviceId, stores, seeded: seeded.length, copiedBecauseServerHadOtherValue: copied } }));
      }
    });
  }

  const placeholders = stores.map(() => '?').join(', ');
  const seqNow = await currentSeq(db);
  const rs = await db.execute({
    sql: 'SELECT store, id, id_type, data, rev, deleted, seq FROM records WHERE seq > ? AND seq <= ? AND store IN (' + placeholders + ') ORDER BY seq LIMIT ?',
    args: [since, seqNow, ...stores, SYNC_PAGE]
  });
  // Por tandas: si hay más, seq es el del último cambio entregado y more = true.
  const more = rs.rows.length === SYNC_PAGE;
  const seq = more ? Number(rs.rows[rs.rows.length - 1].seq) : seqNow;
  return { seq, more, changes: rs.rows.map(decodeRow), seeded: seeded.length, copied };
}

/*
  Reserva un bloque de ids numéricos para un almacén: siempre por encima de todo lo que el
  servidor conoce y de los bloques ya entregados a otros dispositivos.
*/
async function leaseIds(db, body, { actorId, req }){
  const store = checkStore(body && body.store);
  const count = Number(body && body.count);
  if (!Number.isInteger(count) || count < 1 || count > 1000) throw new HttpError(400, 'INVALID_COUNT', 'Cantidad de ids inválida (1–1000).');
  const minimum = Number(body && body.minimum) || 0; // id local más alto conocido por el dispositivo
  return withTx(db, async (tx) => {
    const name = 'ids:' + store;
    const maxRs = await tx.execute({ sql: "SELECT MAX(CAST(id AS INTEGER)) AS m FROM records WHERE store = ? AND id_type = 'number'", args: [store] });
    const maxId = Number(maxRs.rows[0] && maxRs.rows[0].m) || 0;
    const cRs = await tx.execute({ sql: 'SELECT value FROM counters WHERE name = ?', args: [name] });
    const counter = cRs.rows.length ? Number(cRs.rows[0].value) : 0;
    const start = Math.max(counter, maxId, Number.isFinite(minimum) ? Math.floor(minimum) : 0) + 1;
    const end = start + count - 1;
    if (cRs.rows.length) await tx.execute({ sql: 'UPDATE counters SET value = ? WHERE name = ?', args: [end, name] });
    else await tx.execute({ sql: 'INSERT INTO counters (name, value) VALUES (?, ?)', args: [name, end] });
    await tx.execute(auditStatement({ req, userId: actorId, action: 'record.ids', entity: 'record', store, after: { start, end } }));
    return { store, start, end };
  });
}

module.exports = { SYNC_PAGE, STORE_RX, checkStore, encodeId, writeOps, syncRecords, leaseIds, currentSeq };
