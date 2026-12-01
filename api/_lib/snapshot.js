'use strict';
/*
  Suite A33 — copia descargable de la base (Etapa 4 del refactor SQLite).

  Crea un archivo SQLite nuevo en un directorio temporal y copia ahí el esquema y las filas
  de la base activa. Funciona igual con el archivo local que con Turso (remoto), porque solo
  usa consultas normales; en Vercel el directorio temporal es /tmp.

  Seguridad: la copia NO incluye los hashes de contraseña (users.password_hash queda vacío).
  El archivo sirve como respaldo/consulta de datos, no para restaurar cuentas de acceso.
*/
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createClient } = require('@libsql/client');

const PAGE_SIZE = 500;
const REDACTED_COLUMNS = { users: { password_hash: '' } };

function quoteIdent(name){
  return '"' + String(name).replace(/"/g, '""') + '"';
}

async function readSchema(db){
  const rs = await db.execute(
    "SELECT type, name, tbl_name, sql FROM sqlite_master " +
    "WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_litestream%' AND name NOT LIKE 'libsql_%' " +
    "ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 WHEN 'view' THEN 2 ELSE 3 END, name"
  );
  return rs.rows.map(r => ({ type: String(r.type), name: String(r.name), table: String(r.tbl_name), sql: String(r.sql) }));
}

function normalizeValue(value){
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  return value;
}

async function copyTable(source, target, table){
  const redact = REDACTED_COLUMNS[table] || {};
  let copied = 0;
  let offset = 0;
  for (;;){
    const rs = await source.execute({
      sql: 'SELECT * FROM ' + quoteIdent(table) + ' ORDER BY rowid LIMIT ? OFFSET ?',
      args: [PAGE_SIZE, offset]
    });
    if (!rs.rows.length) break;
    const columns = rs.columns;
    const insertSql = 'INSERT INTO ' + quoteIdent(table) + ' (' + columns.map(quoteIdent).join(', ') + ') VALUES (' +
      columns.map(() => '?').join(', ') + ')';
    const statements = rs.rows.map(row => ({
      sql: insertSql,
      args: columns.map((col, i) => Object.prototype.hasOwnProperty.call(redact, col) ? redact[col] : normalizeValue(row[i]))
    }));
    await target.batch(statements, 'write');
    copied += rs.rows.length;
    offset += rs.rows.length;
    if (rs.rows.length < PAGE_SIZE) break;
  }
  return copied;
}

/*
  Devuelve { buffer, tables: { nombre: filas }, schemaVersion }.
  El archivo temporal se borra siempre al terminar.
*/
async function buildSnapshot(db, { tmpDir = os.tmpdir() } = {}){
  const file = path.join(tmpDir, 'a33-copia-' + Date.now() + '-' + crypto.randomBytes(6).toString('hex') + '.db');
  const target = createClient({ url: 'file:' + file });
  try{
    // Las llaves foráneas se desactivan solo en la copia mientras se llena (el orden de las
    // tablas no respeta dependencias) y se verifican al terminar.
    await target.execute('PRAGMA foreign_keys = OFF');
    const schema = await readSchema(db);
    const tables = schema.filter(s => s.type === 'table');
    for (const t of tables) await target.execute(t.sql);
    const counts = {};
    for (const t of tables) counts[t.name] = await copyTable(db, target, t.name);
    for (const s of schema.filter(x => x.type !== 'table')) await target.execute(s.sql);
    const fk = await target.execute('PRAGMA foreign_key_check');
    if (fk.rows.length) throw new Error('La copia tiene referencias inconsistentes (' + fk.rows.length + ').');
    let schemaVersion = null;
    if (counts.schema_migrations !== undefined){
      const rs = await target.execute('SELECT MAX(version) AS v FROM schema_migrations');
      schemaVersion = rs.rows[0] && rs.rows[0].v != null ? Number(rs.rows[0].v) : null;
    }
    target.close();
    const buffer = fs.readFileSync(file);
    return { buffer, tables: counts, schemaVersion };
  }finally{
    try{ target.close(); }catch(_){ }
    for (const suffix of ['', '-journal', '-wal', '-shm']){
      try{ fs.rmSync(file + suffix, { force: true }); }catch(_){ }
    }
  }
}

function snapshotFileName(date = new Date()){
  const p = n => String(n).padStart(2, '0');
  return 'suite-a33-' + date.getFullYear() + p(date.getMonth() + 1) + p(date.getDate()) + '-' + p(date.getHours()) + p(date.getMinutes()) + '.db';
}

module.exports = { buildSnapshot, snapshotFileName, REDACTED_COLUMNS };
