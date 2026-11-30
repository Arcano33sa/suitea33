'use strict';
/*
  Suite A33 — migraciones versionadas del esquema SQLite.

  Reglas:
  - Solo se agregan migraciones nuevas al final; nunca se edita una ya publicada.
  - Cada migración se aplica en una transacción junto con su registro en schema_migrations.
  - Esquema genérico acordado: users, kv (ex-localStorage), records (ex-IndexedDB), audit_log.
*/

const MIGRATIONS = [
  {
    version: 1,
    name: 'esquema_generico_inicial',
    statements: [
      `CREATE TABLE users (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        email         TEXT    NOT NULL UNIQUE COLLATE NOCASE,
        name          TEXT    NOT NULL,
        password_hash TEXT    NOT NULL,
        active        INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
        created_at    TEXT    NOT NULL,
        created_by    INTEGER REFERENCES users(id),
        updated_at    TEXT    NOT NULL,
        updated_by    INTEGER REFERENCES users(id)
      )`,

      // Reemplazo de localStorage: una fila por clave, valor JSON.
      `CREATE TABLE kv (
        key        TEXT    PRIMARY KEY,
        value      TEXT    NOT NULL CHECK (json_valid(value)),
        rev        INTEGER NOT NULL DEFAULT 1,
        created_at TEXT    NOT NULL,
        created_by INTEGER REFERENCES users(id),
        updated_at TEXT    NOT NULL,
        updated_by INTEGER REFERENCES users(id)
      )`,

      // Reemplazo de IndexedDB: store = "<base>.<almacén>" (p. ej. pos.sales, fin.journalEntries).
      // id_type conserva si la clave original era numérica (autoIncrement) o texto.
      `CREATE TABLE records (
        store      TEXT    NOT NULL,
        id         TEXT    NOT NULL,
        id_type    TEXT    NOT NULL DEFAULT 'string' CHECK (id_type IN ('number', 'string')),
        data       TEXT    NOT NULL CHECK (json_valid(data)),
        rev        INTEGER NOT NULL DEFAULT 1,
        deleted    INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1)),
        created_at TEXT    NOT NULL,
        created_by INTEGER REFERENCES users(id),
        updated_at TEXT    NOT NULL,
        updated_by INTEGER REFERENCES users(id),
        PRIMARY KEY (store, id)
      )`,
      `CREATE INDEX idx_records_store_deleted ON records (store, deleted)`,
      `CREATE INDEX idx_records_store_updated ON records (store, updated_at)`,

      // Bitácora: quién hizo qué.
      `CREATE TABLE audit_log (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        at         TEXT    NOT NULL,
        user_id    INTEGER REFERENCES users(id),
        action     TEXT    NOT NULL,
        entity     TEXT    NOT NULL,
        store      TEXT,
        record_id  TEXT,
        before     TEXT,
        after      TEXT,
        ip         TEXT,
        user_agent TEXT
      )`,
      `CREATE INDEX idx_audit_at ON audit_log (at)`,
      `CREATE INDEX idx_audit_user ON audit_log (user_id, at)`,
      `CREATE INDEX idx_audit_target ON audit_log (entity, store, record_id)`
    ]
  },
  {
    version: 2,
    name: 'usuarios_session_version',
    statements: [
      // Se incrementa al cambiar la contraseña o desactivar: invalida las sesiones emitidas antes.
      `ALTER TABLE users ADD COLUMN session_version INTEGER NOT NULL DEFAULT 0`
    ]
  }
];

const MIGRATIONS_TABLE_SQL = `CREATE TABLE IF NOT EXISTS schema_migrations (
  version    INTEGER PRIMARY KEY,
  name       TEXT    NOT NULL,
  applied_at TEXT    NOT NULL
)`;

function latestVersion(){
  return MIGRATIONS.reduce((max, m) => Math.max(max, m.version), 0);
}

async function readAppliedVersions(client){
  await client.execute(MIGRATIONS_TABLE_SQL);
  const rs = await client.execute('SELECT version FROM schema_migrations ORDER BY version');
  return new Set(rs.rows.map(row => Number(row.version)));
}

async function currentVersion(client){
  const applied = await readAppliedVersions(client);
  return applied.size ? Math.max(...applied) : 0;
}

async function runMigrations(client, { migrations = MIGRATIONS, now = () => new Date().toISOString() } = {}){
  const ordered = migrations.slice().sort((a, b) => a.version - b.version);
  let applied = await readAppliedVersions(client);
  const appliedNow = [];

  for (const migration of ordered){
    if (applied.has(migration.version)) continue;
    const batch = migration.statements.map(sql => ({ sql, args: [] }));
    batch.push({
      sql: 'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)',
      args: [migration.version, migration.name, now()]
    });
    try{
      await client.batch(batch, 'write');
      appliedNow.push(migration.version);
    }catch(error){
      // Otra instancia pudo aplicarla en paralelo: si ya consta, se continúa; si no, se propaga.
      applied = await readAppliedVersions(client);
      if (!applied.has(migration.version)){
        error.message = 'Migración ' + migration.version + ' (' + migration.name + ') falló: ' + error.message;
        throw error;
      }
    }
  }

  return { appliedNow, version: await currentVersion(client) };
}

module.exports = {
  MIGRATIONS,
  latestVersion,
  currentVersion,
  runMigrations
};
