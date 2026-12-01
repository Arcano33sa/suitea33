'use strict';
/*
  Refactor SQLite — Etapa 4: descarga de la base SQLite desde Configuración.
  Ejecutar: node --test tests/backend/etapa4-descarga.test.cjs
*/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

let playwright;
try{ playwright = require('playwright'); }
catch(_){ playwright = require(path.join(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')); }

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'a33-e4-'));
process.env.SUITE_DB_URL = 'file:' + path.join(TMP_DIR, 'e4.db');
process.env.SUITE_SESSION_SECRET = 'secreto-de-prueba-e4-'.padEnd(48, 'x');
delete process.env.VERCEL;

const { createClient } = require('@libsql/client');
const { getDb, closeDb } = require('../../api/_lib/db');
const { createUser } = require('../../api/_lib/users');
const { createDevServer } = require('../../scripts/dev-server');
const { snapshotFileName } = require('../../api/_lib/snapshot');

const ADMIN = { name: 'Admin E4', email: 'admin4@arcano33.app', password: 'clave-admin-e4' };

let server;
let origin;
let browser;
let cookie;

function request(pathname, headers = {}){
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: server.address().port, path: pathname, headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
}

function post(pathname, body){
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port: server.address().port, path: pathname, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, res => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers }));
    });
    req.on('error', reject);
    req.end(data);
  });
}

function leftovers(){
  return fs.readdirSync(os.tmpdir()).filter(n => n.startsWith('a33-copia-'));
}

test.before(async () => {
  server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = 'http://127.0.0.1:' + server.address().port;
  const db = await getDb();
  await createUser(db, ADMIN);
  await createUser(db, { name: 'Otra', email: 'otra4@arcano33.app', password: 'clave-otra-e4' });
  await db.execute({
    sql: "INSERT INTO kv (key, value, rev, created_at, updated_at) VALUES (?, ?, 1, ?, ?)",
    args: ['a33_prueba_e4', JSON.stringify({ texto: 'ñandú — 33' }), new Date().toISOString(), new Date().toISOString()]
  });
  for (let i = 1; i <= 1205; i++){
    await db.execute({
      sql: "INSERT INTO records (store, id, id_type, data, rev, deleted, created_at, updated_at) VALUES ('ventas', ?, 'number', ?, 1, 0, ?, ?)",
      args: [String(i), JSON.stringify({ id: i, total: i * 1.5 }), '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z']
    });
  }
  const login = await post('/api/auth/login', { email: ADMIN.email, password: ADMIN.password });
  assert.equal(login.status, 200);
  cookie = String(login.headers['set-cookie'][0]).split(';')[0];
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  browser = await playwright.chromium.launch({ headless: true, ...(fs.existsSync(chrome) ? { executablePath: chrome } : {}) });
});

test.after(async () => {
  if (browser) await browser.close();
  server.close();
  await closeDb();
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
});

test('sin sesión: 401 y no entrega la base', async () => {
  const r = await request('/api/db/download');
  assert.equal(r.status, 401);
  assert.match(r.headers['content-type'], /application\/json/);
  assert.ok(!r.body.slice(0, 16).toString('latin1').startsWith('SQLite format 3'));
  assert.equal((await request('/api/db/download', { Cookie: 'a33_sid=falso.token' })).status, 401);
});

test('nombre del archivo con fecha y hora', () => {
  assert.equal(snapshotFileName(new Date(2026, 11, 1, 9, 5)), 'suite-a33-20261201-0905.db');
});

test('con sesión: copia SQLite válida, completa y sin hashes de contraseña', async () => {
  const before = leftovers();
  const r = await request('/api/db/download', { Cookie: cookie });
  assert.equal(r.status, 200);
  assert.equal(r.headers['content-type'], 'application/vnd.sqlite3');
  assert.match(r.headers['content-disposition'], /^attachment; filename="suite-a33-\d{8}-\d{4}\.db"$/);
  assert.equal(r.headers['cache-control'], 'no-store');
  assert.equal(Number(r.headers['content-length']), r.body.length);
  assert.equal(r.body.slice(0, 16).toString('latin1'), 'SQLite format 3\0');

  const file = path.join(TMP_DIR, 'descargada.db');
  fs.writeFileSync(file, r.body);
  const copy = createClient({ url: 'file:' + file });
  try{
    assert.equal((await copy.execute('PRAGMA integrity_check')).rows[0][0], 'ok');
    const users = (await copy.execute('SELECT email, password_hash, session_version FROM users ORDER BY id')).rows;
    assert.deepEqual(users.map(u => u.email), [ADMIN.email, 'otra4@arcano33.app']);
    assert.ok(users.every(u => u.password_hash === ''), 'sin hashes de contraseña');
    const kv = (await copy.execute("SELECT value FROM kv WHERE key = 'a33_prueba_e4'")).rows[0];
    assert.deepEqual(JSON.parse(kv.value), { texto: 'ñandú — 33' });
    assert.equal((await copy.execute("SELECT COUNT(*) AS n FROM records WHERE store = 'ventas'")).rows[0].n, 1205);
    const last = JSON.parse((await copy.execute("SELECT data FROM records WHERE store='ventas' AND id='1205'")).rows[0].data);
    assert.deepEqual(last, { id: 1205, total: 1807.5 });
    assert.equal((await copy.execute('SELECT MAX(version) AS v FROM schema_migrations')).rows[0].v, require('../../api/_lib/migrations').latestVersion());
    const indexes = (await copy.execute("SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'idx_%'")).rows.map(x => x.name);
    assert.ok(indexes.includes('idx_audit_at'), 'conserva índices: ' + indexes);
  }finally{
    copy.close();
  }

  // La base original conserva los hashes (solo la copia los omite)
  const db = await getDb();
  const original = (await db.execute('SELECT password_hash FROM users ORDER BY id')).rows;
  assert.ok(original.every(u => String(u.password_hash).length > 20));

  // Quedó registrada quién descargó
  const audit = (await db.execute("SELECT user_id, action, after FROM audit_log WHERE action = 'db.download' ORDER BY id DESC LIMIT 1")).rows[0];
  assert.equal(Number(audit.user_id), 1);
  const after = JSON.parse(audit.after);
  assert.equal(after.tables.records, 1205);
  assert.match(after.file, /^suite-a33-/);

  // No deja archivos temporales
  assert.deepEqual(leftovers().filter(n => !before.includes(n)), []);
});

test('solo GET', async () => {
  const r = await post('/api/db/download', {});
  assert.equal(r.status, 405);
});

test('Configuración > Base de datos descarga el archivo y muestra errores', async () => {
  const context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: true });
  const ok = await context.request.post(origin + '/api/auth/login', { data: { email: ADMIN.email, password: ADMIN.password } });
  assert.equal(ok.status(), 200);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(origin + '/configuracion/');
  await page.waitForSelector('[data-a33-cuenta-slot] .a33-cuenta-chip');
  await page.click('#cfg-tab-database');
  await page.waitForSelector('#cfg-panel-database:not([hidden])');

  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#cfg-database-download')]);
  assert.match(download.suggestedFilename(), /^suite-a33-\d{8}-\d{4}\.db$/);
  const saved = path.join(TMP_DIR, 'navegador.db');
  await download.saveAs(saved);
  assert.equal(fs.readFileSync(saved).slice(0, 15).toString('latin1'), 'SQLite format 3');
  await page.waitForFunction(() => /Copia descargada: suite-a33-/.test(document.getElementById('cfg-database-status').textContent));
  assert.equal(await page.isEnabled('#cfg-database-download'), true);

  // Error del servidor: se muestra el mensaje, no se descarga nada
  await page.route('**/api/db/download', route => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'X', message: 'Falla simulada E4.' }) }));
  await page.click('#cfg-database-download');
  await page.waitForFunction(() => /Falla simulada E4\./.test(document.getElementById('cfg-database-status').textContent));
  await page.unroute('**/api/db/download');

  // Sesión vencida: vuelve a /entrar/
  await page.route('**/api/db/download', route => route.fulfill({ status: 401, contentType: 'application/json', body: '{}' }));
  await page.click('#cfg-database-download');
  await page.waitForURL(/\/entrar\/\?next=%2Fconfiguracion%2F/);

  assert.deepEqual(errors, []);
  await context.close();
});
