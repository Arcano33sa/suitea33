'use strict';
/*
  Suite A33 — seed inicial: con la base limpia (sin filas en kv ni en records), el servidor
  importa una sola vez el respaldo JSON de la versión anterior (api/_seed/).

  Conversión al esquema del servidor:
  - data.localStorage → tabla kv (una fila por clave compartida; valor = texto original).
    Se descartan las claves de cada dispositivo (apariencia, PWA, borradores, cachés, __meta…).
  - data.indexedDB → tabla records (store = "<pos|fin>.<almacén>", id = clave real del almacén).
    Solo almacenes compartidos; meta y posRemindersIndex son locales y se descartan.
  - La marca counters('seed') impide aplicarlo dos veces (peticiones simultáneas o una base
    vaciada después). El Historial registra la acción seed.apply.

  Archivo: SUITE_SEED_FILE si está definido ('' lo desactiva). Si no, el respaldo de api/_seed/,
  salvo con SUITE_DB_URL (bases explícitas de pruebas), donde no hay seed por defecto.

  Usuario inicial: el respaldo no trae usuarios. Si la base no tiene ninguno y está definido
  SUITE_ADMIN_PASSWORD, se crea el administrador (SUITE_ADMIN_EMAIL / SUITE_ADMIN_NAME, por
  defecto jcg@arcano33.app / JCG). La contraseña nunca se guarda en el repositorio y nunca se
  cambia la de un usuario que ya existe.
*/
const fs = require('node:fs');
const path = require('node:path');
const { auditStatement } = require('./audit');
const { KEY_RX, MAX_VALUE_BYTES } = require('./kv');
const { encodeId } = require('./records');
const { countUsers, createUser } = require('./users');

const DEFAULT_SEED_FILE = path.join(__dirname, '..', '_seed', 'suitea33-initial-seed.json');
const SEED_MARK = 'seed';
const DEFAULT_ADMIN = { email: 'jcg@arcano33.app', name: 'JCG' };

// Mismas bases y almacenes compartidos que assets/js/a33-sync-db.js, con su clave (keyPath).
const SHARED_DBS = {
  'a33-pos': { prefix: 'pos', keys: {
    products: 'id', extras: 'id', banks: 'id', rawMaterials: 'id', events: 'id', sales: 'id',
    inventory: 'id', reempaques: 'id', summaryArchives: 'id', cashV2: 'key', cashv2hist: 'key',
    cashv2snap: 'key', dayLocks: 'key', dailyClosures: 'key'
  } },
  finanzasDB: { prefix: 'fin', keys: {
    accounts: 'code', financialAccounts: 'id', internalTransfers: 'transferId', journalEntries: 'id',
    journalLines: 'id', payableItems: 'id', posDailyCloseImports: 'closureId', receipts: 'receiptId',
    receivableItems: 'id', settings: 'id', suppliers: 'id'
  } }
};

// Claves de cada dispositivo (como LOCAL_RX de assets/js/a33-sync.js) y las de la PWA retirada.
const DEVICE_KEY_RX = [
  /__meta$/, /draft/i, /_lock/i, /pending/i, /cache/i, /pulse/i, /queue/i,
  /^suite_a33_(pwa|backup_|appearance|last_url|exec_)/,
  /^a33_(version|build)$/,
  /^a33_pos_customer(ManageFilter|ManageCompact|ManageOpenGroups|Sticky|Last)$/,
  /^a33_catalogos_active_tab/, /^a33_cmd_focus/, /^a33_pos_lastGroupName$/,
  /^a33_pos_consol_/, /^a33_pos_summary_archives_index/, /^a33_pos_remindersIndex/,
  /^a33_production_transactions/, /^a33_product_integrity_log/, /^a33_pos_purchase_edit/,
  /^a33_(dispositivo_|kv_|db_|ids_)/
];

function seedFilePath(env){
  const e = env || process.env;
  if (Object.prototype.hasOwnProperty.call(e, 'SUITE_SEED_FILE')) return String(e.SUITE_SEED_FILE || '').trim() || null;
  if (String(e.SUITE_DB_URL || '').trim()) return null;
  return DEFAULT_SEED_FILE;
}

function readSeedFile(file){
  if (!file || !fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/*
  Convierte el respaldo al esquema del servidor. No toca la base.
  → { kv: [{ key, value }], records: [{ store, id, idType, text }], skipped, source }
*/
function buildSeedPlan(backup){
  if (!backup || typeof backup !== 'object' || !backup.data || typeof backup.data !== 'object'){
    throw new Error('El seed no tiene el formato de respaldo de la Suite (falta data).');
  }
  const meta = backup.meta || {};
  const skipped = { localStorage: [], stores: [], records: [] };
  const kv = [];
  const ls = backup.data.localStorage || {};
  for (const [key, value] of Object.entries(ls)){
    if (typeof value !== 'string' || !KEY_RX.test(key) || DEVICE_KEY_RX.some(rx => rx.test(key))){ skipped.localStorage.push(key); continue; }
    if (Buffer.byteLength(value, 'utf8') > MAX_VALUE_BYTES){ skipped.localStorage.push(key); continue; }
    kv.push({ key, value });
  }

  const records = [];
  const idb = backup.data.indexedDB || {};
  for (const [dbName, stores] of Object.entries(idb)){
    const cfg = SHARED_DBS[dbName];
    for (const [storeName, rows] of Object.entries(stores || {})){
      const keyPath = cfg && cfg.keys[storeName];
      if (!keyPath || !Array.isArray(rows)){ skipped.stores.push(dbName + '/' + storeName); continue; }
      const store = cfg.prefix + '.' + storeName;
      for (const row of rows){
        let enc = null;
        try{ enc = encodeId(row && row[keyPath]); }catch(_){ }
        if (!enc || !row || typeof row !== 'object' || Array.isArray(row)){ skipped.records.push(store); continue; }
        records.push({ store, id: enc.id, idType: enc.idType, text: JSON.stringify(row) });
      }
    }
  }

  return {
    kv, records, skipped,
    source: { exportedAt: meta.exportedAt || null, version: meta.version || null, backupType: meta.backupType || null, dbVersions: meta.dbVersions || null }
  };
}

async function countRows(executor, table){
  const rs = await executor.execute('SELECT COUNT(*) AS n FROM ' + table);
  return Number(rs.rows[0].n);
}

async function bump(tx, name){
  const rs = await tx.execute({ sql: 'UPDATE counters SET value = value + 1 WHERE name = ? RETURNING value', args: [name] });
  return Number(rs.rows[0].value);
}

/*
  Aplica el seed si corresponde. Devuelve { applied, reason, ... }.
  Todo en una transacción: o entra el seed completo y su marca, o nada.
*/
async function applySeedIfEmpty(db, { file = seedFilePath(), backup = null } = {}){
  // Comprobación rápida fuera de la transacción (el caso normal: ya aplicado o con datos).
  const mark = await db.execute({ sql: 'SELECT value FROM counters WHERE name = ?', args: [SEED_MARK] });
  if (mark.rows.length) return { applied: false, reason: 'already_applied' };
  if (await countRows(db, 'kv') || await countRows(db, 'records')) return { applied: false, reason: 'not_empty' };

  const source = backup || readSeedFile(file);
  if (!source) return { applied: false, reason: 'no_seed' };
  const plan = buildSeedPlan(source);

  const tx = await db.transaction('write');
  try{
    // Otra instancia pudo aplicarlo mientras tanto: se vuelve a comprobar dentro de la transacción.
    const again = await tx.execute({ sql: 'SELECT value FROM counters WHERE name = ?', args: [SEED_MARK] });
    if (again.rows.length || await countRows(tx, 'kv') || await countRows(tx, 'records')){
      await tx.rollback();
      return { applied: false, reason: again.rows.length ? 'already_applied' : 'not_empty' };
    }
    const at = new Date().toISOString();
    for (const { key, value } of plan.kv){
      const seq = await bump(tx, 'kv');
      await tx.execute({
        sql: 'INSERT INTO kv (key, value, rev, deleted, seq, created_at, created_by, updated_at, updated_by) VALUES (?, ?, 1, 0, ?, ?, NULL, ?, NULL)',
        args: [key, JSON.stringify(value), seq, at, at]
      });
    }
    const perStore = {};
    for (const r of plan.records){
      const seq = await bump(tx, 'records');
      await tx.execute({
        sql: 'INSERT INTO records (store, id, id_type, data, rev, deleted, seq, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, 1, 0, ?, ?, NULL, ?, NULL)',
        args: [r.store, r.id, r.idType, r.text, seq, at, at]
      });
      perStore[r.store] = (perStore[r.store] || 0) + 1;
    }
    await tx.execute({ sql: 'INSERT INTO counters (name, value) VALUES (?, 1)', args: [SEED_MARK] });
    const summary = {
      file: file ? path.basename(file) : null, ...plan.source,
      kv: plan.kv.map(k => k.key), records: perStore,
      discarded: { localStorage: plan.skipped.localStorage, stores: plan.skipped.stores, records: plan.skipped.records.length }
    };
    await tx.execute(auditStatement({ req: null, userId: null, action: 'seed.apply', entity: 'database', at, after: summary }));
    await tx.commit();
    return { applied: true, reason: 'applied', kv: plan.kv.length, records: plan.records.length, perStore };
  }catch(error){
    try{ await tx.rollback(); }catch(_){ }
    // Si otra instancia lo aplicó a la vez (base bloqueada), no es un error.
    try{
      const done = await db.execute({ sql: 'SELECT value FROM counters WHERE name = ?', args: [SEED_MARK] });
      if (done.rows.length) return { applied: false, reason: 'already_applied' };
    }catch(_){ }
    throw error;
  }finally{
    try{ tx.close(); }catch(_){ }
  }
}

/*
  Crea el administrador inicial si no hay ningún usuario. → { created, reason, email? }
*/
async function ensureInitialAdmin(db, env){
  const e = env || process.env;
  const password = String(e.SUITE_ADMIN_PASSWORD || '');
  if (!password) return { created: false, reason: 'no_password' };
  if (await countUsers(db)) return { created: false, reason: 'has_users' };
  const email = String(e.SUITE_ADMIN_EMAIL || '').trim() || DEFAULT_ADMIN.email;
  const name = String(e.SUITE_ADMIN_NAME || '').trim() || DEFAULT_ADMIN.name;
  try{
    const user = await createUser(db, { name, email, password }, { actorId: null, req: null });
    return { created: true, reason: 'created', email: user.email };
  }catch(error){
    // Otra instancia lo creó a la vez: no es un error.
    if (error && error.code === 'EMAIL_TAKEN') return { created: false, reason: 'has_users' };
    // Contraseña o correo inválidos: se avisa sin bloquear el servidor.
    if (error && error.status === 400){
      console.warn('[suite-a33] No se creó el usuario inicial: ' + error.message);
      return { created: false, reason: 'invalid' };
    }
    throw error;
  }
}

module.exports = { DEFAULT_ADMIN, ensureInitialAdmin, DEFAULT_SEED_FILE, SEED_MARK, SHARED_DBS, DEVICE_KEY_RX, seedFilePath, buildSeedPlan, applySeedIfEmpty };
