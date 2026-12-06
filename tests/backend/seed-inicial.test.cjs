'use strict';
/*
  Seed inicial: con la base limpia, el servidor importa una sola vez el respaldo de api/_seed/
  (versión anterior al refactor) convertido al esquema kv/records.
  Ejecutar: node --test tests/backend/seed-inicial.test.cjs
*/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createClient } = require('@libsql/client');

let playwright;
try{ playwright = require('playwright'); }
catch(_){ playwright = require(path.join(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')); }

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'a33-seed-'));
const SEED_FILE = path.join(__dirname, '..', '..', 'api', '_seed', 'suitea33-initial-seed.json');
process.env.SUITE_DB_URL = 'file:' + path.join(TMP_DIR, 'seed.db');
process.env.SUITE_SEED_FILE = SEED_FILE;
process.env.SUITE_SESSION_SECRET = 'secreto-de-prueba-seed-'.padEnd(48, 'x');
delete process.env.VERCEL;

const { getDb, closeDb } = require('../../api/_lib/db');
const { runMigrations } = require('../../api/_lib/migrations');
const { createUser } = require('../../api/_lib/users');
const { buildSeedPlan, applySeedIfEmpty, seedFilePath, DEFAULT_SEED_FILE, ensureInitialAdmin } = require('../../api/_lib/seed');
const { getUserWithHashByEmail } = require('../../api/_lib/users');
const { verifyPassword } = require('../../api/_lib/password');
const { createDevServer } = require('../../scripts/dev-server');

const BACKUP = JSON.parse(fs.readFileSync(SEED_FILE, 'utf8'));
const USER = { name: 'Ana Seed', email: 'ana.seed@arcano33.app', password: 'clave-ana-seed' };

async function freshDb(name){
  const client = createClient({ url: 'file:' + path.join(TMP_DIR, name) });
  await runMigrations(client);
  return client;
}

function request(server, method, pathname, { body, cookie } = {}){
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const headers = {};
    if (cookie) headers.Cookie = cookie;
    if (data != null){ headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(data); }
    const req = http.request({ host: '127.0.0.1', port: server.address().port, path: pathname, method, headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let json = null; try{ json = JSON.parse(raw); }catch(_){ }
        resolve({ status: res.statusCode, headers: res.headers, json, raw });
      });
    });
    req.on('error', reject);
    req.end(data);
  });
}

test.after(async () => {
  await closeDb();
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
});

test('conversión del respaldo al esquema kv/records', () => {
  const plan = buildSeedPlan(BACKUP);
  assert.deepEqual(plan.kv.map(k => k.key).sort(), [
    'a33_agenda_records_v1', 'a33_catalog_deleted_banks_v1', 'a33_catalog_deleted_envases_v1',
    'a33_catalog_deleted_extras_v1', 'a33_catalog_envases_v1', 'a33_catalog_tapas_v1',
    'arcano33_inventario', 'arcano33_pedidos_rapidos_v1', 'suite_a33_currency_settings_v1', 'suite_a33_identity_v1'
  ]);
  for (const { key, value } of plan.kv) assert.equal(value, BACKUP.data.localStorage[key], 'valor literal: ' + key);
  // Descartadas: apariencia, PWA, borradores, cachés y marcas __meta.
  for (const key of ['suite_a33_appearance_preference', 'suite_a33_pwa_report_v1', 'a33_pedidos_draft_v1',
    'a33_fin_accounts_usage_cache_v1', 'arcano33_inventario__meta', 'a33_pos_summary_archives_index_v1']){
    assert.ok(plan.skipped.localStorage.includes(key), key);
  }
  assert.ok(plan.skipped.localStorage.some(k => k.startsWith('a33_agenda_purchase_draft_v1_')));

  const count = {};
  for (const r of plan.records) count[r.store] = (count[r.store] || 0) + 1;
  assert.deepEqual(count, { 'pos.banks': 5, 'pos.sales': 165, 'pos.inventory': 98, 'pos.reempaques': 7,
    'fin.accounts': 198, 'fin.financialAccounts': 14, 'fin.settings': 1 });
  assert.ok(plan.skipped.stores.includes('a33-pos/meta') && plan.skipped.stores.includes('a33-pos/posRemindersIndex'));
  assert.equal(plan.skipped.records.length, 0);
  // Clave real de cada almacén: accounts usa "code"; ventas conservan id numérico.
  const account = plan.records.find(r => r.store === 'fin.accounts');
  assert.equal(account.id, JSON.parse(account.text).code);
  assert.equal(account.idType, 'string');
  const sale = plan.records.find(r => r.store === 'pos.sales');
  assert.equal(sale.idType, 'number');
  assert.equal(plan.source.version, '4.20.98 r5');
  assert.throws(() => buildSeedPlan({ meta: {} }), /formato/);
});

test('archivo del seed: por defecto el de api/_seed, salvo bases explícitas de prueba', () => {
  assert.equal(seedFilePath({}), DEFAULT_SEED_FILE);
  assert.equal(seedFilePath({ TURSO_DATABASE_URL: 'libsql://x' }), DEFAULT_SEED_FILE);
  assert.equal(seedFilePath({ SUITE_DB_URL: 'file:x.db' }), null);
  assert.equal(seedFilePath({ SUITE_DB_URL: 'file:x.db', SUITE_SEED_FILE: '/a/b.json' }), '/a/b.json');
  assert.equal(seedFilePath({ SUITE_SEED_FILE: '' }), null);
  assert.ok(fs.existsSync(DEFAULT_SEED_FILE));
});

test('base limpia: se aplica una vez, con marca, bitácora y numeración por encima de lo importado', async () => {
  const db = await freshDb('una-vez.db');
  const first = await applySeedIfEmpty(db, { file: SEED_FILE });
  assert.equal(first.applied, true);
  assert.equal(first.kv, 10);
  assert.equal(first.records, 488);

  const kvRow = (await db.execute("SELECT value, rev, deleted, seq FROM kv WHERE key = 'arcano33_inventario'")).rows[0];
  assert.equal(JSON.parse(kvRow.value), BACKUP.data.localStorage.arcano33_inventario);
  assert.equal(Number(kvRow.rev), 1);
  const kvSeq = Number((await db.execute("SELECT value FROM counters WHERE name = 'kv'")).rows[0].value);
  assert.equal(kvSeq, 10);
  const recSeq = Number((await db.execute("SELECT value FROM counters WHERE name = 'records'")).rows[0].value);
  assert.equal(recSeq, 488);

  const saleRow = (await db.execute("SELECT data, id_type FROM records WHERE store = 'pos.sales' AND id = '1'")).rows[0];
  assert.deepEqual(JSON.parse(saleRow.data), BACKUP.data.indexedDB['a33-pos'].sales.find(s => s.id === 1));
  assert.equal(saleRow.id_type, 'number');

  const audit = (await db.execute("SELECT user_id, entity, after FROM audit_log WHERE action = 'seed.apply'")).rows;
  assert.equal(audit.length, 1);
  assert.equal(audit[0].user_id, null);
  assert.equal(audit[0].entity, 'database');
  const after = JSON.parse(audit[0].after);
  assert.equal(after.records['pos.sales'], 165);
  assert.ok(after.discarded.localStorage.includes('suite_a33_appearance_preference'));

  // Nunca dos veces, aunque la base se vacíe después.
  assert.equal((await applySeedIfEmpty(db, { file: SEED_FILE })).reason, 'already_applied');
  await db.execute('DELETE FROM kv'); await db.execute('DELETE FROM records');
  assert.equal((await applySeedIfEmpty(db, { file: SEED_FILE })).reason, 'already_applied');
  db.close();
});

test('base con datos o sin archivo: no se aplica', async () => {
  const withKv = await freshDb('con-datos.db');
  await withKv.execute("INSERT INTO kv (key, value, rev, deleted, seq, created_at, updated_at) VALUES ('arcano33_lote_actual', '\"x\"', 1, 0, 1, 'a', 'a')");
  assert.equal((await applySeedIfEmpty(withKv, { file: SEED_FILE })).reason, 'not_empty');
  assert.equal(Number((await withKv.execute('SELECT COUNT(*) n FROM records')).rows[0].n), 0);
  withKv.close();

  const noFile = await freshDb('sin-archivo.db');
  assert.equal((await applySeedIfEmpty(noFile, { file: null })).reason, 'no_seed');
  assert.equal((await applySeedIfEmpty(noFile, { file: path.join(TMP_DIR, 'no-existe.json') })).reason, 'no_seed');
  noFile.close();
});

test('dos instancias a la vez sobre la misma base: se aplica exactamente una vez', async () => {
  const file = path.join(TMP_DIR, 'carrera.db');
  const a = await freshDb('carrera.db');
  const b = createClient({ url: 'file:' + file });
  const results = await Promise.allSettled([applySeedIfEmpty(a, { file: SEED_FILE }), applySeedIfEmpty(b, { file: SEED_FILE })]);
  const applied = results.filter(r => r.status === 'fulfilled' && r.value.applied).length;
  assert.equal(applied, 1, JSON.stringify(results.map(r => r.status === 'fulfilled' ? r.value.reason : String(r.reason))));
  assert.equal(Number((await a.execute('SELECT COUNT(*) n FROM records')).rows[0].n), 488);
  assert.equal(Number((await a.execute("SELECT COUNT(*) n FROM audit_log WHERE action = 'seed.apply'")).rows[0].n), 1);
  a.close(); b.close();
});

test('servidor: la primera apertura siembra la base; los datos llegan por la API; el archivo no se publica', async () => {
  const db = await getDb();
  await createUser(db, USER);
  const server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try{
    const health = (await request(server, 'GET', '/api/health')).json;
    assert.equal(health.db.ok, true);
    const login = await request(server, 'POST', '/api/auth/login', { body: { email: USER.email, password: USER.password } });
    const cookie = String(login.headers['set-cookie'][0]).split(';')[0];

    const kv = (await request(server, 'POST', '/api/kv/sync', { cookie, body: { since: 0, deviceId: 'dev-seed' } })).json;
    assert.equal(kv.changes.length, 10);
    assert.equal(kv.changes.find(c => c.key === 'suite_a33_identity_v1').value, BACKUP.data.localStorage.suite_a33_identity_v1);

    const sales = (await request(server, 'POST', '/api/records/sync', { cookie, body: { since: 0, deviceId: 'dev-seed', stores: ['pos.sales'] } })).json;
    assert.equal(sales.changes.length, 165);
    const accounts = (await request(server, 'POST', '/api/records/sync', { cookie, body: { since: 0, deviceId: 'dev-seed', stores: ['fin.accounts'] } })).json;
    assert.equal(accounts.changes.length, 198);

    // Los ids nuevos continúan después de los importados (venta más alta: 182).
    const ids = (await request(server, 'POST', '/api/records/ids', { cookie, body: { store: 'pos.sales', count: 5 } })).json;
    assert.equal(ids.start, 183);

    for (const p of ['/api/_seed/suitea33-initial-seed.json', '/api/_seed/', '/api/_lib/seed.js']){
      const r = await request(server, 'GET', p, { cookie });
      assert.equal(r.status, 404, p);
      assert.ok(!r.raw.includes('Suite A33'), p);
    }
  }finally{
    await new Promise(resolve => server.close(resolve));
  }
});

test('navegador con datos de la versión anterior: se limpia una vez y queda solo con el seed', async () => {
  const server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const browser = await playwright.chromium.launch({ headless: true, ...(fs.existsSync(chrome) ? { executablePath: chrome } : {}) });
  try{
    const context = await browser.newContext({ serviceWorkers: 'block' });
    assert.equal((await context.request.post(origin + '/api/auth/login', { data: { email: USER.email, password: USER.password } })).status(), 200);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));

    // Datos de la versión anterior, guardados sin a33-sync (archivo público del mismo origen).
    await page.goto(origin + '/assets/css/a33-theme.css');
    await page.evaluate(() => new Promise((resolve, reject) => {
      localStorage.setItem('suite_a33_appearance_preference', 'light');
      localStorage.setItem('arcano33_lotes', '[{"id":"viejo"}]');
      localStorage.setItem('a33_pedidos_draft_v1', '{"id":"borrador-viejo"}');
      localStorage.setItem('otra_app_clave', 'ajena');
      const steps = [
        ['a33-pos', db => { db.createObjectStore('sales', { keyPath: 'id' }); db.createObjectStore('meta', { keyPath: 'id' }); }, { sales: [{ id: 9999, total: 1 }], meta: [{ id: 'currentEventId', value: 4 }] }],
        ['finanzasDB', db => { db.createObjectStore('accounts', { keyPath: 'code' }); }, { accounts: [{ code: '9999', name: 'Cuenta vieja' }] }],
        ['a33_venta_temporal', db => { db.createObjectStore('ventas', { keyPath: 'id' }); }, { ventas: [{ id: 1 }] }]
      ];
      let i = 0;
      const next = () => {
        if (i >= steps.length){ resolve(); return; }
        const [name, upgrade, rows] = steps[i++];
        const req = indexedDB.open(name, 1);
        req.onupgradeneeded = () => upgrade(req.result);
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(Object.keys(rows), 'readwrite');
          for (const [store, list] of Object.entries(rows)) list.forEach(r => tx.objectStore(store).put(r));
          tx.oncomplete = () => { db.close(); next(); };
        };
      };
      next();
    }));

    await page.goto(origin + '/pos/');
    await page.waitForFunction(() => window.A33SyncDb && A33SyncDb.status().active.includes('a33-pos'));
    const read = (name, store) => page.evaluate(({ name, store }) => new Promise(resolve => {
      const req = indexedDB.open(name);
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(store)){ db.close(); resolve(null); return; }
        const q = db.transaction(store).objectStore(store).getAll();
        q.onsuccess = () => { db.close(); resolve(q.result); };
      };
    }), { name, store });
    const sales = await read('a33-pos', 'sales');
    assert.equal(sales.length, 165, 'solo las ventas del seed');
    assert.ok(!sales.some(s => s.id === 9999), 'venta vieja borrada');
    assert.ok(!(await read('a33-pos', 'meta')).some(m => m.value === 4), 'almacén local vaciado');
    const ls = await page.evaluate(() => ({
      appearance: localStorage.getItem('suite_a33_appearance_preference'),
      lotes: localStorage.getItem('arcano33_lotes'),
      draft: localStorage.getItem('a33_pedidos_draft_v1'),
      ajena: localStorage.getItem('otra_app_clave'),
      inventario: localStorage.getItem('arcano33_inventario'),
      clean: JSON.parse(localStorage.getItem('a33_dispositivo_limpieza_v1'))
    }));
    assert.equal(ls.appearance, 'light', 'la apariencia se conserva');
    assert.equal(ls.lotes, null);
    assert.equal(ls.draft, null);
    assert.equal(ls.ajena, 'ajena', 'claves ajenas a la Suite no se tocan');
    assert.equal(ls.inventario, BACKUP.data.localStorage.arcano33_inventario, 'datos del seed');
    assert.ok(Array.isArray(ls.clean.idb) && !ls.clean.idb.includes('a33-pos'), 'a33-pos ya limpia (POS también abre finanzasDB)');
    const dbs = await page.evaluate(async () => (await indexedDB.databases()).map(d => d.name).sort());
    assert.ok(!dbs.includes('a33_venta_temporal'), 'base local de venta temporal eliminada');

    await page.goto(origin + '/finanzas/');
    await page.waitForFunction(() => window.A33SyncDb && A33SyncDb.status().active.includes('finanzasDB'));
    const accounts = await read('finanzasDB', 'accounts');
    assert.equal(accounts.length, 198);
    assert.ok(!accounts.some(a => a.code === '9999'), 'cuenta vieja borrada');
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('a33_dispositivo_limpieza_v1')).idb), []);

    // Nada viejo llegó al servidor; lo nuevo después de la limpieza sí se guarda y se conserva.
    const db = await getDb();
    assert.equal(Number((await db.execute("SELECT COUNT(*) n FROM records WHERE (store = 'pos.sales' AND id = '9999') OR (store = 'fin.accounts' AND id = '9999')")).rows[0].n), 0);
    assert.equal(Number((await db.execute("SELECT COUNT(*) n FROM kv WHERE key IN ('arcano33_lotes', 'a33_pedidos_draft_v1')")).rows[0].n), 0);
    await page.evaluate(() => localStorage.setItem('arcano33_lotes', '[{"id":"nuevo"}]'));
    await page.waitForFunction(() => A33Sync.status().pending.length === 0);
    await page.goto(origin + '/pos/');
    await page.waitForFunction(() => window.A33SyncDb && A33SyncDb.status().active.includes('a33-pos'));
    assert.equal(await page.evaluate(() => localStorage.getItem('arcano33_lotes')), '[{"id":"nuevo"}]', 'la limpieza ocurre una sola vez');
    assert.equal((await read('a33-pos', 'sales')).length, 165);
    assert.deepEqual(errors, []);
    await context.close();
  }finally{
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});

test('usuario inicial: solo con SUITE_ADMIN_PASSWORD y sin usuarios; nunca cambia uno existente', async () => {
  const db = await freshDb('admin.db');
  assert.equal((await ensureInitialAdmin(db, {})).reason, 'no_password');
  assert.equal(Number((await db.execute('SELECT COUNT(*) n FROM users')).rows[0].n), 0);
  assert.equal((await ensureInitialAdmin(db, { SUITE_ADMIN_PASSWORD: 'corta' })).reason, 'invalid');

  const r = await ensureInitialAdmin(db, { SUITE_ADMIN_PASSWORD: 'clave-inicial-1' });
  assert.deepEqual(r, { created: true, reason: 'created', email: 'jcg@arcano33.app' });
  const user = await getUserWithHashByEmail(db, 'jcg@arcano33.app');
  assert.equal(user.name, 'JCG');
  assert.ok(await verifyPassword('clave-inicial-1', user.password_hash));
  assert.ok(!user.password_hash.includes('clave-inicial-1'));
  const audit = (await db.execute("SELECT user_id, after FROM audit_log WHERE action = 'user.create'")).rows;
  assert.equal(audit.length, 1);
  assert.ok(!/clave-inicial-1|password/i.test(String(audit[0].after)));

  // Con usuarios ya no hace nada, aunque cambie la variable.
  assert.equal((await ensureInitialAdmin(db, { SUITE_ADMIN_PASSWORD: 'otra-clave-2' })).reason, 'has_users');
  assert.ok(await verifyPassword('clave-inicial-1', (await getUserWithHashByEmail(db, 'jcg@arcano33.app')).password_hash));

  // Correo y nombre configurables.
  const other = await freshDb('admin2.db');
  const r2 = await ensureInitialAdmin(other, { SUITE_ADMIN_PASSWORD: 'clave-inicial-3', SUITE_ADMIN_EMAIL: 'Otra@Arcano33.app', SUITE_ADMIN_NAME: 'Otra' });
  assert.equal(r2.email, 'otra@arcano33.app');
  db.close(); other.close();
});

test('servidor con base limpia y SUITE_ADMIN_PASSWORD: seed + usuario inicial, y se puede iniciar sesión', async () => {
  const file = path.join(TMP_DIR, 'arranque.db');
  const prev = { url: process.env.SUITE_DB_URL, pw: process.env.SUITE_ADMIN_PASSWORD };
  await closeDb();
  process.env.SUITE_DB_URL = 'file:' + file;
  process.env.SUITE_ADMIN_PASSWORD = 'clave-arranque-4';
  const server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try{
    const login = await request(server, 'POST', '/api/auth/login', { body: { email: 'jcg@arcano33.app', password: 'clave-arranque-4' } });
    assert.equal(login.status, 200);
    const cookie = String(login.headers['set-cookie'][0]).split(';')[0];
    const sales = (await request(server, 'POST', '/api/records/sync', { cookie, body: { since: 0, stores: ['pos.sales'] } })).json;
    assert.equal(sales.changes.length, 165);
  }finally{
    await new Promise(resolve => server.close(resolve));
    await closeDb();
    process.env.SUITE_DB_URL = prev.url;
    if (prev.pw === undefined) delete process.env.SUITE_ADMIN_PASSWORD; else process.env.SUITE_ADMIN_PASSWORD = prev.pw;
  }
});
