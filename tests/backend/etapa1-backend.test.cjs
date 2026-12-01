'use strict';
/*
  Refactor SQLite — Etapa 1: esqueleto del backend.
  Ejecutar: npm run test:backend
  Usa una base SQLite temporal (nunca data/suite-a33.db).
*/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createClient } = require('@libsql/client');

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'a33-backend-e1-'));
process.env.SUITE_DB_URL = 'file:' + path.join(TMP_DIR, 'health.db');
delete process.env.VERCEL;
delete process.env.TURSO_DATABASE_URL;
delete process.env.TURSO_AUTH_TOKEN;
process.env.SUITE_SESSION_SECRET = 'secreto-de-prueba-e1-'.padEnd(48, 'x');

const { resolveDbConfig, DEFAULT_LOCAL_DB_PATH } = require('../../api/_lib/config');
const { runMigrations, latestVersion, MIGRATIONS } = require('../../api/_lib/migrations');
const { closeDb } = require('../../api/_lib/db');
const { createDevServer, resolveApiHandlerFile, isBlockedStaticPath } = require('../../scripts/dev-server');
const { createToken, COOKIE_NAME } = require('../../api/_lib/session');

// Sesión firmada válida: el bloqueo global (Etapa 3B) exige cookie para servir el frontend.
const SESSION_COOKIE = COOKIE_NAME + '=' + createToken({ userId: 1, sessionVersion: 0 });

test.after(async () => {
  await closeDb();
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
});

function tmpClient(name){
  return createClient({ url: 'file:' + path.join(TMP_DIR, name) });
}

// ---------- Configuración ----------

test('config: sin variables usa archivo local en data/', () => {
  const cfg = resolveDbConfig({});
  assert.equal(cfg.mode, 'local');
  assert.equal(cfg.url, 'file:' + DEFAULT_LOCAL_DB_PATH);
  assert.ok(DEFAULT_LOCAL_DB_PATH.endsWith(path.join('data', 'suite-a33.db')));
});

test('config: Turso requiere token', () => {
  assert.throws(() => resolveDbConfig({ TURSO_DATABASE_URL: 'libsql://x.turso.io' }), /TURSO_AUTH_TOKEN/);
  const cfg = resolveDbConfig({ TURSO_DATABASE_URL: 'libsql://x.turso.io', TURSO_AUTH_TOKEN: 't' });
  assert.equal(cfg.mode, 'turso');
  assert.equal(cfg.authToken, 't');
});

test('config: en Vercel sin Turso falla explícitamente (no usa disco efímero)', () => {
  assert.throws(() => resolveDbConfig({ VERCEL: '1' }), err => err.code === 'CONFIG_ERROR');
});

test('config: SUITE_DB_URL tiene prioridad', () => {
  const cfg = resolveDbConfig({ SUITE_DB_URL: 'file:/tmp/x.db', TURSO_DATABASE_URL: 'libsql://x', TURSO_AUTH_TOKEN: 't' });
  assert.equal(cfg.url, 'file:/tmp/x.db');
  assert.equal(cfg.mode, 'local');
});

// ---------- Migraciones ----------

test('migraciones: crean el esquema genérico completo', async () => {
  const client = tmpClient('schema.db');
  const result = await runMigrations(client);
  assert.deepEqual(result.appliedNow, MIGRATIONS.map(m => m.version));
  assert.equal(result.version, latestVersion());

  const rs = await client.execute("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name");
  const tables = rs.rows.map(r => r.name);
  for (const t of ['users', 'kv', 'records', 'audit_log', 'schema_migrations']) assert.ok(tables.includes(t), 'falta tabla ' + t);
  client.close();
});

test('migraciones: son idempotentes', async () => {
  const client = tmpClient('idem.db');
  await runMigrations(client);
  const again = await runMigrations(client);
  assert.deepEqual(again.appliedNow, []);
  assert.equal(again.version, latestVersion());
  const rs = await client.execute('SELECT COUNT(*) AS n FROM schema_migrations');
  assert.equal(Number(rs.rows[0].n), MIGRATIONS.length);
  client.close();
});

test('migraciones: una migración fallida no deja cambios a medias', async () => {
  const client = tmpClient('atomic.db');
  const broken = [{ version: 1, name: 'rota', statements: ['CREATE TABLE ok_table (id INTEGER)', 'ESTO NO ES SQL'] }];
  await assert.rejects(() => runMigrations(client, { migrations: broken }), /Migración 1/);
  const rs = await client.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'ok_table'");
  assert.equal(rs.rows.length, 0);
  const mig = await client.execute('SELECT COUNT(*) AS n FROM schema_migrations');
  assert.equal(Number(mig.rows[0].n), 0);
  client.close();
});

test('esquema: kv y records solo aceptan JSON válido; email único sin distinguir mayúsculas', async () => {
  const client = tmpClient('constraints.db');
  await runMigrations(client);
  const now = new Date().toISOString();

  await client.execute({ sql: 'INSERT INTO kv (key, value, created_at, updated_at) VALUES (?, ?, ?, ?)', args: ['a33_x', '{"a":1}', now, now] });
  await assert.rejects(() => client.execute({ sql: 'INSERT INTO kv (key, value, created_at, updated_at) VALUES (?, ?, ?, ?)', args: ['a33_y', '{malo', now, now] }));

  await client.execute({ sql: "INSERT INTO records (store, id, id_type, data, created_at, updated_at) VALUES ('pos.sales', '1', 'number', '{}', ?, ?)", args: [now, now] });
  await assert.rejects(() => client.execute({ sql: "INSERT INTO records (store, id, data, created_at, updated_at) VALUES ('pos.sales', '1', '{}', ?, ?)", args: [now, now] }), 'PK (store,id) duplicada');
  await assert.rejects(() => client.execute({ sql: "INSERT INTO records (store, id, id_type, data, created_at, updated_at) VALUES ('pos.sales', '2', 'otro', '{}', ?, ?)", args: [now, now] }));

  await client.execute({ sql: "INSERT INTO users (email, name, password_hash, created_at, updated_at) VALUES ('A@x.app', 'A', 'h', ?, ?)", args: [now, now] });
  await assert.rejects(() => client.execute({ sql: "INSERT INTO users (email, name, password_hash, created_at, updated_at) VALUES ('a@X.APP', 'B', 'h', ?, ?)", args: [now, now] }));
  client.close();
});

// ---------- Servidor local + /api/health ----------

function listen(server){
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

function get(port, pathname, cookie){
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: pathname, headers: cookie ? { Cookie: cookie } : {} }, res => {
      let body = '';
      res.on('data', c => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }).on('error', reject);
  });
}

test('dev-server: /api/health responde 200 con la base temporal migrada', async () => {
  const server = createDevServer();
  const port = await listen(server);
  try{
    const res = await get(port, '/api/health');
    assert.equal(res.status, 200);
    assert.match(res.headers['content-type'], /application\/json/);
    assert.equal(res.headers['cache-control'], 'no-store');
    const json = JSON.parse(res.body);
    assert.equal(json.ok, true);
    assert.equal(json.db.ok, true);
    assert.equal(json.db.mode, 'local');
    assert.equal(json.db.schemaVersion, latestVersion());
    assert.ok(!res.body.includes(TMP_DIR), 'no debe exponer rutas internas');
    assert.ok(fs.existsSync(path.join(TMP_DIR, 'health.db')));
  }finally{
    server.close();
  }
});

test('dev-server: método no permitido y endpoints inexistentes o privados', async () => {
  const server = createDevServer();
  const port = await listen(server);
  try{
    const post = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path: '/api/health', method: 'POST' }, res => {
        res.resume(); res.on('end', () => resolve(res.statusCode));
      });
      req.on('error', reject); req.end();
    });
    assert.equal(post, 405);
    assert.equal((await get(port, '/api/no-existe')).status, 404);
    assert.equal((await get(port, '/api/_lib/db')).status, 404);
  }finally{
    server.close();
  }
});

test('dev-server: sirve el frontend y bloquea backend, datos y ocultos', async () => {
  const server = createDevServer();
  const port = await listen(server);
  try{
    const home = await get(port, '/', SESSION_COOKIE);
    assert.equal(home.status, 200);
    assert.match(home.headers['content-type'], /text\/html/);

    const pos = await get(port, '/pos/', SESSION_COOKIE);
    assert.equal(pos.status, 200);

    // Aun con sesión, el código del backend, datos, dependencias y ocultos nunca se sirven.
    for (const p of ['/api/_lib/db.js', '/data/suite-a33.db', '/node_modules/@libsql/client/package.json',
      '/package.json', '/scripts/dev-server.js', '/middleware.js', '/.git/config', '/.env', '/%2e%2e/etc/passwd', '/pos/../.git/HEAD']){
      const r = await get(port, p, SESSION_COOKIE);
      assert.notEqual(r.status, 200, p + ' no debe servirse');
    }
  }finally{
    server.close();
  }
});

test('dev-server: helpers de rutas', () => {
  assert.ok(resolveApiHandlerFile('/api/health'));
  assert.deepEqual(resolveApiHandlerFile('/api/users/7').params, { id: '7' });
  assert.equal(resolveApiHandlerFile('/api/users/7/extra'), null);
  assert.equal(resolveApiHandlerFile('/api/_lib/http'), null);
  assert.equal(resolveApiHandlerFile('/api/../scripts/dev-server'), null);
  assert.equal(isBlockedStaticPath('assets/js/a33-storage.js'), false);
  assert.equal(isBlockedStaticPath('pos/.DS_Store'), true);
});
