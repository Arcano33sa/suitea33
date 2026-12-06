'use strict';
/*
  Refactor SQLite — Etapa 7: catálogos de a33-pos (products, extras, banks, rawMaterials) en el
  servidor (records + A33SyncDb).
  Ejecutar: node --test tests/backend/etapa7-records.test.cjs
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

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'a33-e7-'));
process.env.SUITE_DB_URL = 'file:' + path.join(TMP_DIR, 'e7.db');
process.env.SUITE_SESSION_SECRET = 'secreto-de-prueba-e7-'.padEnd(48, 'x');
delete process.env.VERCEL;

const { getDb, closeDb } = require('../../api/_lib/db');
const { createUser } = require('../../api/_lib/users');
const { createDevServer } = require('../../scripts/dev-server');

const ANA = { name: 'Ana E7', email: 'ana7@arcano33.app', password: 'clave-ana-e7' };
const LUIS = { name: 'Luis E7', email: 'luis7@arcano33.app', password: 'clave-luis-e7' };

let server;
let origin;
let browser;
let cookie;

function request(method, pathname, body){
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const headers = { Cookie: cookie };
    if (data != null){ headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(data); }
    const req = http.request({ host: '127.0.0.1', port: server.address().port, path: pathname, method, headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        let json = null;
        try{ json = JSON.parse(Buffer.concat(chunks).toString('utf8')); }catch(_){ }
        resolve({ status: res.statusCode, headers: res.headers, json });
      });
    });
    req.on('error', reject);
    req.end(data);
  });
}

async function serverRecord(store, id){
  const db = await getDb();
  const row = (await db.execute({ sql: 'SELECT data, deleted, id_type FROM records WHERE store = ? AND id = ?', args: [store, String(id)] })).rows[0];
  if (!row) return undefined;
  return Number(row.deleted) ? null : JSON.parse(row.data);
}
async function serverIds(store){
  const db = await getDb();
  return (await db.execute({ sql: 'SELECT id FROM records WHERE store = ? AND deleted = 0 ORDER BY CAST(id AS INTEGER)', args: [store] })).rows.map(r => Number(r.id));
}

test.before(async () => {
  server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = 'http://127.0.0.1:' + server.address().port;
  const db = await getDb();
  await createUser(db, ANA);
  await createUser(db, LUIS);
  cookie = '';
  const login = await request('POST', '/api/auth/login', { email: ANA.email, password: ANA.password });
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

// ---------- API ----------

test('API records: sesión y validaciones', async () => {
  const saved = cookie;
  cookie = '';
  for (const p of ['/api/records/sync', '/api/records/write', '/api/records/ids']) assert.equal((await request('POST', p, {})).status, 401, p);
  cookie = saved;
  assert.equal((await request('POST', '/api/records/write', { ops: [{ op: 'put', store: 'otra.cosa', id: 1, data: {} }] })).json.error, 'INVALID_STORE');
  assert.equal((await request('POST', '/api/records/write', { ops: [{ op: 'put', store: 'pos.products', id: { x: 1 }, data: {} }] })).json.error, 'INVALID_RECORD_ID');
  assert.equal((await request('POST', '/api/records/write', { ops: [{ op: 'put', store: 'pos.products', id: 1, data: [1] }] })).json.error, 'INVALID_RECORD_DATA');
  assert.equal((await request('POST', '/api/records/write', { ops: [{ op: 'nada', store: 'pos.products', id: 1 }] })).json.error, 'INVALID_OP');
  assert.equal((await request('POST', '/api/records/write', { ops: [] })).json.error, 'INVALID_OPS');
  assert.equal((await request('POST', '/api/records/sync', { since: 0, stores: [] })).json.error, 'INVALID_STORES');
  assert.equal((await request('POST', '/api/records/ids', { store: 'pos.products', count: 0 })).json.error, 'INVALID_COUNT');
});

test('API records: escritura por lotes atómica, bitácora, borrado, clear y cambios desde seq', async () => {
  // Un lote con una operación inválida no escribe nada
  const bad = await request('POST', '/api/records/write', { ops: [{ op: 'put', store: 'pos.extras', id: 70, data: { id: 70, n: 'x' } }, { op: 'put', store: 'pos.extras', id: 71, data: 'mal' }] });
  assert.equal(bad.status, 400);
  assert.equal(await serverRecord('pos.extras', 70), undefined);

  const w = await request('POST', '/api/records/write', { ops: [
    { op: 'put', store: 'pos.extras', id: 70, data: { id: 70, n: 'Hielo' } },
    { op: 'put', store: 'pos.extras', id: 'ext-txt', data: { id: 'ext-txt', n: 'Texto' } },
    { op: 'put', store: 'pos.extras', id: 70, data: { id: 70, n: 'Hielo grande' } }
  ] });
  assert.equal(w.status, 200);
  assert.deepEqual(w.json.results.map(r => [r.id, r.rev]), [[70, 1], ['ext-txt', 1], [70, 2]]);
  assert.deepEqual(await serverRecord('pos.extras', 70), { id: 70, n: 'Hielo grande' });
  const db = await getDb();
  const idType = (await db.execute("SELECT id_type FROM records WHERE store='pos.extras' AND id='70'")).rows[0].id_type;
  assert.equal(idType, 'number');
  const audit = (await db.execute("SELECT action, before, after FROM audit_log WHERE entity='record' AND record_id='70' ORDER BY id")).rows;
  assert.deepEqual(audit.map(a => a.action), ['record.create', 'record.update']);
  assert.deepEqual(JSON.parse(audit[1].before), { id: 70, n: 'Hielo' });
  assert.deepEqual(JSON.parse(audit[1].after), { id: 70, n: 'Hielo grande' });

  const s1 = await request('POST', '/api/records/sync', { since: 0, stores: ['pos.extras'] });
  const seq = s1.json.seq;
  assert.deepEqual(s1.json.changes.map(c => c.id).sort(), [70, 'ext-txt'].sort());
  assert.deepEqual((await request('POST', '/api/records/sync', { since: seq, stores: ['pos.extras'] })).json.changes, []);
  // Otros almacenes no se mezclan
  assert.deepEqual((await request('POST', '/api/records/sync', { since: 0, stores: ['pos.banks'] })).json.changes, []);

  await request('POST', '/api/records/write', { ops: [{ op: 'delete', store: 'pos.extras', id: 'ext-txt' }] });
  const s2 = await request('POST', '/api/records/sync', { since: seq, stores: ['pos.extras'] });
  assert.deepEqual(s2.json.changes, [{ store: 'pos.extras', id: 'ext-txt', rev: 2, deleted: true, data: null }]);

  await request('POST', '/api/records/write', { ops: [{ op: 'clear', store: 'pos.extras' }] });
  assert.deepEqual(await serverIds('pos.extras'), []);
});

test('API records: bloques de ids disjuntos y por encima de lo existente', async () => {
  // (pos.extras: sus registros previos ya están borrados; los borrados también cuentan para el máximo)
  await request('POST', '/api/records/write', { ops: [{ op: 'put', store: 'pos.extras', id: 400, data: { id: 400 } }] });
  const a = (await request('POST', '/api/records/ids', { store: 'pos.extras', count: 10 })).json;
  const b = (await request('POST', '/api/records/ids', { store: 'pos.extras', count: 10 })).json;
  assert.deepEqual([a.start, a.end, b.start, b.end], [401, 410, 411, 420]);
  const c = (await request('POST', '/api/records/ids', { store: 'pos.extras', count: 5, minimum: 500 })).json;
  assert.deepEqual([c.start, c.end], [501, 505]);
  await request('POST', '/api/records/write', { ops: [{ op: 'delete', store: 'pos.extras', id: 400 }] });
});

test('API records: los dispositivos ya no siembran el servidor (seed inicial)', async () => {
  await request('POST', '/api/records/write', { ops: [{ op: 'put', store: 'pos.rawMaterials', id: 1, data: { id: 1, n: 'Uva servidor' } }] });
  const r = await request('POST', '/api/records/sync', { since: 0, deviceId: 'disp-api', stores: ['pos.rawMaterials'],
    local: { 'pos.rawMaterials': [{ id: 1, data: { id: 1, n: 'Uva local' } }, { id: 2, data: { id: 2, n: 'Azúcar' } }] } });
  assert.equal(r.status, 400);
  assert.equal(r.json.error, 'DEVICE_SEED_DISABLED');
  assert.deepEqual(await serverRecord('pos.rawMaterials', 1), { id: 1, n: 'Uva servidor' });
  assert.equal(await serverRecord('pos.rawMaterials', 2), undefined);
  const db = await getDb();
  assert.equal(Number((await db.execute('SELECT COUNT(*) AS n FROM records_device_copies')).rows[0].n), 0);
  // Sin "local", la primera sincronización solo descarga.
  const ok = await request('POST', '/api/records/sync', { since: 0, deviceId: 'disp-api', stores: ['pos.rawMaterials'] });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json.changes.map(c => c.data.n), ['Uva servidor']);
});

// ---------- navegador ----------

async function device(user, seed){
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const ok = await context.request.post(origin + '/api/auth/login', { data: { email: user.email, password: user.password } });
  assert.equal(ok.status(), 200);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  if (seed){
    // Datos "viejos" del dispositivo, creados sin A33SyncDb (página pública del mismo origen)
    await page.goto(origin + '/assets/css/a33-theme.css');
    await page.evaluate(seedData => new Promise((resolve, reject) => {
      const req = indexedDB.open('a33-pos', 1);
      req.onupgradeneeded = () => {
        for (const name of ['products', 'extras', 'banks', 'rawMaterials']) req.result.createObjectStore(name, { keyPath: 'id', autoIncrement: true });
        req.result.createObjectStore('meta', { keyPath: 'id' });
      };
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(Object.keys(seedData), 'readwrite'); // datos de la versión anterior
        for (const [store, rows] of Object.entries(seedData)) rows.forEach(r => tx.objectStore(store).put(r));
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
    }), seed);
  }
  return { context, page, errors };
}

async function open(page, url){
  await page.goto(origin + url);
  await page.waitForSelector('[data-a33-cuenta-slot] .a33-cuenta-chip');
  await page.waitForFunction(() => window.A33SyncDb && A33SyncDb.status().active.includes('a33-pos'));
}

// Ejecuta en la página una transacción como lo haría un módulo.
function idb(page, fn, arg){
  return page.evaluate(({ src, arg }) => new Promise((resolve, reject) => {
    const req = indexedDB.open('a33-pos');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      // eslint-disable-next-line no-new-func
      const run = new Function('db', 'arg', 'resolve', 'reject', src);
      run(db, arg, v => { db.close(); resolve(v); }, e => { db.close(); reject(e); });
    };
  }), { src: fn, arg });
}
const settled = page => page.waitForFunction(() => A33SyncDb.status().pending === 0);
const localAll = (page, store) => idb(page, `const r = db.transaction(arg).objectStore(arg).getAll(); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error);`, store);

test('dos dispositivos: limpieza de la versión anterior, ids sin choques, cambios, borrados y transacciones abortadas', async () => {
  // Datos del servidor (en producción: el seed inicial).
  await request('POST', '/api/records/write', { ops: [
    { op: 'put', store: 'pos.products', id: 1, data: { id: 1, name: 'Vino A', productId: 'p-a' } },
    { op: 'put', store: 'pos.banks', id: 1, data: { id: 1, name: 'Banco A' } }
  ] });
  // A tenía datos de la versión anterior: se vacía todo (también meta) y no se sube nada.
  const A = await device(ANA, { products: [{ id: 1, name: 'Vino viejo', productId: 'p-v' }, { id: 5, name: 'Solo local', productId: 'p-l' }],
    meta: [{ id: 'currentEventId', value: 99 }] });
  await open(A.page, '/catalogos/');
  // (Catálogos puede migrar el producto al cargar y agregarle campos: se comparan los de origen)
  assert.deepEqual((await localAll(A.page, 'products')).map(p => p.name), ['Vino A'], 'datos viejos borrados; gana el servidor');
  assert.deepEqual((await localAll(A.page, 'meta')).filter(m => m.id === 'currentEventId'), [], 'almacenes locales también vaciados');
  assert.equal(await serverRecord('pos.products', 5), undefined, 'nada local se sube');
  assert.equal((await serverRecord('pos.products', 1)).name, 'Vino A');
  assert.equal((await serverRecord('pos.banks', 1)).name, 'Banco A');
  assert.deepEqual(JSON.parse(await A.page.evaluate(() => localStorage.getItem('a33_dispositivo_limpieza_v1'))).idb, ['finanzasDB'], 'a33-pos ya limpia');

  const B = await device(LUIS, { products: [{ id: 1, name: 'Vino B', productId: 'p-b' }] });
  await open(B.page, '/catalogos/');
  assert.deepEqual((await localAll(B.page, 'products')).map(p => p.name), ['Vino A'], 'gana el servidor');
  const db = await getDb();
  assert.equal(Number((await db.execute('SELECT COUNT(*) AS n FROM records_device_copies')).rows[0].n), 0, 'ya no se guardan copias de dispositivos');
  assert.deepEqual((await localAll(B.page, 'banks')).map(b => b.name), ['Banco A']);

  // Ambos crean productos sin id (autoincremento): ids distintos asignados por el servidor
  const create = `const tx = db.transaction('products', 'readwrite'); const r = tx.objectStore('products').put({ name: arg, productId: 'p-' + arg });
    tx.oncomplete = () => resolve(r.result); tx.onerror = () => reject(tx.error);`;
  const idB = await idb(B.page, create, 'NuevoB');
  const idA = await idb(A.page, create, 'NuevoA');
  assert.notEqual(idA, idB);
  assert.ok(idA > 1 && idB > 1);
  await settled(A.page); await settled(B.page);
  assert.equal((await serverRecord('pos.products', idA)).name, 'NuevoA');
  assert.equal((await serverRecord('pos.products', idB)).name, 'NuevoB');
  const creators = (await db.execute({ sql: "SELECT r.id, u.name FROM records r JOIN users u ON u.id = r.created_by WHERE r.store='pos.products' AND r.id IN (?, ?)", args: [String(idA), String(idB)] })).rows;
  assert.deepEqual(Object.fromEntries(creators.map(r => [Number(r.id), r.name])), { [idA]: 'Ana E7', [idB]: 'Luis E7' });

  // A recibe lo de B sin recargar
  await A.page.evaluate(() => A33SyncDb.poll());
  assert.ok((await localAll(A.page, 'products')).some(p => p.name === 'NuevoB'));
  await A.page.waitForSelector('#a33-sync-remoto');

  // Edición con cursor.update y borrado con cursor.delete (como a33-product-integrity)
  await B.page.evaluate(() => A33SyncDb.poll());
  await idb(B.page, `const tx = db.transaction('products', 'readwrite'); const c = tx.objectStore('products').openCursor();
    c.onsuccess = () => { const cur = c.result; if (!cur) return; if (cur.value.name === 'NuevoA') cur.update({ ...cur.value, name: 'NuevoA editado' }); if (cur.value.name === 'Vino A') cur.delete(); cur.continue(); };
    tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error);`);
  await settled(B.page);
  assert.equal((await serverRecord('pos.products', idA)).name, 'NuevoA editado');
  assert.equal(await serverRecord('pos.products', 1), null);
  await A.page.evaluate(() => A33SyncDb.poll());
  const namesA = (await localAll(A.page, 'products')).map(p => p.name).sort();
  assert.deepEqual(namesA, ['NuevoA editado', 'NuevoB']);

  // Una transacción abortada no se envía
  await idb(A.page, `const tx = db.transaction('products', 'readwrite'); tx.objectStore('products').put({ id: 9999, name: 'Abortado' });
    tx.onabort = () => resolve(); tx.abort();`);
  await new Promise(r => setTimeout(r, 300));
  assert.equal(await serverRecord('pos.products', 9999), undefined);

  // Almacenes no compartidos (meta: evento seleccionado y colas de recuperación del dispositivo) no se suben
  await idb(A.page, `if (!db.objectStoreNames.contains('meta')) { resolve(); return; } const tx = db.transaction('meta', 'readwrite'); tx.objectStore('meta').put({ id: 'currentEventId', value: 1 }); tx.oncomplete = () => resolve();`);
  await new Promise(r => setTimeout(r, 300));
  const anyMeta = (await db.execute("SELECT COUNT(*) AS n FROM records WHERE store = 'pos.meta'")).rows[0].n;
  assert.equal(Number(anyMeta), 0);

  // Catálogos muestra los productos del servidor al recargar en un tercer dispositivo
  const C = await device(ANA);
  await open(C.page, '/catalogos/');
  assert.deepEqual((await localAll(C.page, 'products')).map(p => p.name).sort(), ['NuevoA editado', 'NuevoB']);

  for (const d of [A, B, C]){ assert.deepEqual(d.errors, []); await d.context.close(); }
});

test('sin servidor de registros la página se bloquea; cambios sin red quedan pendientes y se reenvían', async () => {
  const D = await device(LUIS);
  await D.page.route('**/api/records/sync', route => route.abort('internetdisconnected'));
  await D.page.goto(origin + '/catalogos/');
  await D.page.waitForSelector('#a33-cuenta-aviso');
  assert.match(await D.page.textContent('#a33-cuenta-aviso'), /catálogos/);
  await D.page.unroute('**/api/records/sync');

  await open(D.page, '/catalogos/');
  await D.page.route('**/api/records/write', route => route.abort('internetdisconnected'));
  await idb(D.page, `const tx = db.transaction('banks', 'readwrite'); tx.objectStore('banks').put({ id: 'banco-txt', name: 'Banco sin red' }); tx.oncomplete = () => resolve();`);
  await D.page.waitForSelector('#a33-sync-pendiente');
  assert.equal(await serverRecord('pos.banks', 'banco-txt'), undefined);
  await D.page.unroute('**/api/records/write');
  await open(D.page, '/catalogos/'); // al recargar se envía antes de cargar
  assert.deepEqual(await serverRecord('pos.banks', 'banco-txt'), { id: 'banco-txt', name: 'Banco sin red' });
  await D.context.close();
});
