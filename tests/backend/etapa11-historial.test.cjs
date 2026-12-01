'use strict';
/*
  Refactor SQLite — Etapa 11: Historial (bitácora) en Configuración, descargas comprimidas
  para el tope de Vercel y módulos de solo lectura con datos del servidor.
  Ejecutar: node --test tests/backend/etapa11-historial.test.cjs
*/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const zlib = require('node:zlib');

let playwright;
try{ playwright = require('playwright'); }
catch(_){ playwright = require(path.join(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')); }

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'a33-e11-'));
process.env.SUITE_DB_URL = 'file:' + path.join(TMP_DIR, 'e11.db');
process.env.SUITE_SESSION_SECRET = 'secreto-de-prueba-e11-'.padEnd(48, 'x');
delete process.env.VERCEL;

const { getDb, closeDb } = require('../../api/_lib/db');
const { createUser } = require('../../api/_lib/users');
const { createDevServer } = require('../../scripts/dev-server');

const ANA = { name: 'Ana E11', email: 'ana11@arcano33.app', password: 'clave-ana-e11' };
const LUIS = { name: 'Luis E11', email: 'luis11@arcano33.app', password: 'clave-luis-e11' };

let server;
let origin;
let browser;
const cookies = {};

function request(method, pathname, { body, cookie, headers = {} } = {}){
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const h = { ...headers };
    if (cookie) h.Cookie = cookie;
    if (data != null){ h['Content-Type'] = 'application/json'; h['Content-Length'] = Buffer.byteLength(data); }
    const req = http.request({ host: '127.0.0.1', port: server.address().port, path: pathname, method, headers: h }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks);
        let json = null;
        try{ json = JSON.parse(raw.toString('utf8')); }catch(_){ }
        resolve({ status: res.statusCode, headers: res.headers, raw, json });
      });
    });
    req.on('error', reject);
    req.end(data);
  });
}
async function login(user){
  const r = await request('POST', '/api/auth/login', { body: { email: user.email, password: user.password } });
  return String(r.headers['set-cookie'][0]).split(';')[0];
}

test.before(async () => {
  server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = 'http://127.0.0.1:' + server.address().port;
  const db = await getDb();
  await createUser(db, ANA);
  await createUser(db, LUIS);
  cookies.ana = await login(ANA);
  cookies.luis = await login(LUIS);
  // Actividad: Ana crea y edita un producto; Luis registra una venta; hay reservas internas
  const w = (cookie, ops) => request('POST', '/api/records/write', { cookie, body: { ops } });
  await w(cookies.ana, [{ op: 'put', store: 'pos.products', id: 1, data: { id: 1, name: 'Vino', price: 100 } }]);
  await w(cookies.ana, [{ op: 'put', store: 'pos.products', id: 1, base: { id: 1, name: 'Vino', price: 100 }, data: { id: 1, name: 'Vino', price: 120 } }]);
  await w(cookies.luis, [{ op: 'put', store: 'pos.sales', id: 1, data: { id: 1, eventId: 1, eventName: 'Feria', productName: 'Vino', qty: 2, unitPrice: 120, total: 240, date: '2026-12-01', payment: 'efectivo' } },
    { op: 'put', store: 'pos.events', id: 1, data: { id: 1, name: 'Feria', groupName: 'G' } }]);
  await request('POST', '/api/records/ids', { cookie: cookies.luis, body: { store: 'pos.saleSeq_1', count: 1 } });
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  browser = await playwright.chromium.launch({ headless: true, ...(fs.existsSync(chrome) ? { executablePath: chrome } : {}) });
});

test.after(async () => {
  if (browser) await browser.close();
  server.close();
  await closeDb();
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
});

test('API historial: sesión, orden, filtros, internos ocultos, páginas y detalle', async () => {
  assert.equal((await request('GET', '/api/audit')).status, 401);
  assert.equal((await request('GET', '/api/audit/1')).status, 401);

  const all = (await request('GET', '/api/audit?limit=200', { cookie: cookies.ana })).json;
  const ids = all.entries.map(e => e.id);
  assert.deepEqual(ids, ids.slice().sort((a, b) => b - a), 'lo más reciente primero');
  assert.ok(!all.entries.some(e => e.action === 'record.ids'), 'reservas internas ocultas');
  const withInternal = (await request('GET', '/api/audit?limit=200&internos=1', { cookie: cookies.ana })).json;
  assert.ok(withInternal.entries.some(e => e.action === 'record.ids'));

  const luisOnly = (await request('GET', '/api/audit?userId=2', { cookie: cookies.ana })).json.entries;
  assert.ok(luisOnly.length && luisOnly.every(e => e.userName === 'Luis E11'));
  const records = (await request('GET', '/api/audit?entity=record', { cookie: cookies.ana })).json.entries;
  assert.deepEqual(records.map(e => e.action).sort(), ['record.create', 'record.create', 'record.create', 'record.update']);
  assert.equal((await request('GET', '/api/audit?entity=otra', { cookie: cookies.ana })).json.error, 'INVALID_ENTITY');

  // Páginas
  const p1 = (await request('GET', '/api/audit?limit=2', { cookie: cookies.ana })).json;
  assert.equal(p1.entries.length, 2);
  const p2 = (await request('GET', '/api/audit?limit=2&before=' + p1.nextBefore, { cookie: cookies.ana })).json;
  assert.ok(p2.entries.every(e => e.id < p1.nextBefore));

  // Detalle con antes/después
  const upd = records.find(e => e.action === 'record.update');
  const detail = (await request('GET', '/api/audit/' + upd.id, { cookie: cookies.ana })).json.entry;
  assert.equal(detail.before.price, 100);
  assert.equal(detail.after.price, 120);
  assert.equal(detail.userName, 'Ana E11');
  assert.equal((await request('GET', '/api/audit/999999', { cookie: cookies.ana })).status, 404);

  // Las contraseñas nunca aparecen
  const usersAudit = (await request('GET', '/api/audit?entity=users&limit=200', { cookie: cookies.ana })).json.entries;
  for (const e of usersAudit){
    const d = (await request('GET', '/api/audit/' + e.id, { cookie: cookies.ana })).json.entry;
    assert.ok(!/password/i.test(JSON.stringify(d.before || {}) + JSON.stringify(d.after || {})));
  }
});

test('descargas: gzip si el cliente lo acepta (tope de Vercel), sin gzip si no', async () => {
  const plain = await request('GET', '/api/db/download', { cookie: cookies.ana });
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.equal(plain.raw.slice(0, 15).toString('latin1'), 'SQLite format 3');
  const gz = await request('GET', '/api/db/download', { cookie: cookies.ana, headers: { 'Accept-Encoding': 'gzip, deflate, br' } });
  assert.equal(gz.headers['content-encoding'], 'gzip');
  assert.equal(gz.headers.vary, 'Accept-Encoding');
  assert.ok(gz.raw.length < plain.raw.length, 'más chico comprimido');
  const unzipped = zlib.gunzipSync(gz.raw);
  assert.equal(unzipped.slice(0, 15).toString('latin1'), 'SQLite format 3');
  assert.equal(Number(gz.headers['content-length']), gz.raw.length);
});

async function page(user){
  const context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: true });
  const ok = await context.request.post(origin + '/api/auth/login', { data: { email: user.email, password: user.password } });
  assert.equal(ok.status(), 200);
  const p = await context.newPage();
  const errors = [];
  p.on('pageerror', e => errors.push(String(e)));
  return { context, page: p, errors };
}

test('Configuración > Historial: lista, filtro por usuario, detalle con cambios y descarga comprimida', async () => {
  const { context, page: p, errors } = await page(ANA);
  await p.goto(origin + '/configuracion/');
  await p.waitForSelector('[data-a33-cuenta-slot] .a33-cuenta-chip');
  await p.click('#cfg-tab-audit');
  await p.waitForSelector('#cfg-panel-audit:not([hidden])');
  await p.waitForFunction(() => document.querySelectorAll('#cfg-audit-list .cfg-audit-item').length > 0);
  const text = await p.textContent('#cfg-audit-list');
  assert.match(text, /Modificó Productos #1/);
  assert.match(text, /Creó Ventas #1/);
  assert.match(text, /Inició sesión/);
  assert.doesNotMatch(text, /Reservó números/);

  // Filtro por usuario
  await p.waitForFunction(() => document.querySelectorAll('#cfg-audit-user option').length >= 3);
  await p.selectOption('#cfg-audit-user', { label: 'Luis E11' });
  await p.waitForFunction(() => { const t = document.getElementById('cfg-audit-list').textContent; return /Creó Ventas #1/.test(t) && !/Productos/.test(t); });
  // Reservas internas a pedido
  await p.check('#cfg-audit-internos');
  await p.waitForFunction(() => /Reservó números/.test(document.getElementById('cfg-audit-list').textContent));

  // Detalle de la edición del producto
  await p.uncheck('#cfg-audit-internos');
  await p.selectOption('#cfg-audit-user', { label: 'Ana E11' });
  await p.selectOption('#cfg-audit-entity', 'record');
  const item = p.locator('#cfg-audit-list .cfg-audit-item', { hasText: 'Modificó Productos #1' });
  await item.waitFor();
  await item.getByRole('button', { name: 'Ver detalle' }).click();
  await item.locator('table').waitFor();
  const rows = await item.locator('table tr').allTextContents();
  assert.deepEqual(rows, ['CampoAntesDespués', 'price100120']);

  // La descarga SQLite del navegador sigue funcionando (ahora comprimida en tránsito)
  await p.click('#cfg-tab-database').catch(() => {});
  await p.click('.a33-context-back');
  await p.click('#cfg-tab-database');
  const [download] = await Promise.all([p.waitForEvent('download'), p.click('#cfg-database-download')]);
  const saved = path.join(TMP_DIR, 'nav.db');
  await download.saveAs(saved);
  assert.equal(fs.readFileSync(saved).slice(0, 15).toString('latin1'), 'SQLite format 3');

  assert.deepEqual(errors, []);
  await context.close();
});

test('módulos de solo lectura y espejo de pruebas abren con los datos del servidor', async () => {
  const { context, page: p, errors } = await page(LUIS);
  for (const url of ['/analitica/', '/centro-mando/', '/exportaciones/', '/pruebas/inventario/']){
    await p.goto(origin + url);
    await p.waitForSelector('[data-a33-cuenta-slot] .a33-cuenta-chip');
    assert.equal(await p.isVisible('#a33-cuenta-aviso'), false, url);
  }
  // Analítica lee la venta registrada desde otro "dispositivo" (la API). Como antes, el esquema
  // de a33-pos lo crea POS: en un dispositivo nuevo se abre POS una vez.
  await p.goto(origin + '/pos/');
  await p.waitForFunction(() => window.A33SyncDb && A33SyncDb.status().active.includes('a33-pos'));
  await p.goto(origin + '/analitica/');
  await p.waitForFunction(() => window.A33SyncDb && A33SyncDb.status().active.includes('a33-pos'));
  const sales = await p.evaluate(() => new Promise(resolve => {
    const r = indexedDB.open('a33-pos');
    r.onsuccess = () => { const q = r.result.transaction('sales').objectStore('sales').getAll(); q.onsuccess = () => { r.result.close(); resolve(q.result); }; };
  }));
  assert.deepEqual(sales.map(s => s.total), [240]);
  assert.deepEqual(errors, []);
  await context.close();
});
