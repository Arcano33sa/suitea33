'use strict';
/*
  Refactor SQLite — Etapa 8: POS (eventos, ventas, inventario, reempaques, archivos de período)
  en el servidor. Combinación por campos con "base", consecutivo de ventas del servidor,
  sincronización por tandas y repetición de la primera sincronización al agregar almacenes.
  Ejecutar: node --test tests/backend/etapa8-pos.test.cjs
*/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const vm = require('node:vm');

let playwright;
try{ playwright = require('playwright'); }
catch(_){ playwright = require(path.join(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')); }

const ROOT = path.resolve(__dirname, '..', '..');
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'a33-e8-'));
process.env.SUITE_DB_URL = 'file:' + path.join(TMP_DIR, 'e8.db');
process.env.SUITE_SESSION_SECRET = 'secreto-de-prueba-e8-'.padEnd(48, 'x');
delete process.env.VERCEL;

const { getDb, closeDb } = require('../../api/_lib/db');
const { createUser } = require('../../api/_lib/users');
const { createDevServer } = require('../../scripts/dev-server');
const { mergeValues } = require('../../api/_lib/merge');
const { SYNC_PAGE } = require('../../api/_lib/records');

const ANA = { name: 'Ana E8', email: 'ana8@arcano33.app', password: 'clave-ana-e8' };
const LUIS = { name: 'Luis E8', email: 'luis8@arcano33.app', password: 'clave-luis-e8' };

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
        resolve({ status: res.statusCode, json });
      });
    });
    req.on('error', reject);
    req.end(data);
  });
}
const write = ops => request('POST', '/api/records/write', { ops });

async function serverRecord(store, id){
  const db = await getDb();
  const row = (await db.execute({ sql: 'SELECT data, deleted FROM records WHERE store = ? AND id = ?', args: [store, String(id)] })).rows[0];
  if (!row) return undefined;
  return Number(row.deleted) ? null : JSON.parse(row.data);
}
async function serverCount(store){
  const db = await getDb();
  return Number((await db.execute({ sql: 'SELECT COUNT(*) AS n FROM records WHERE store = ? AND deleted = 0', args: [store] })).rows[0].n);
}

test.before(async () => {
  server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = 'http://127.0.0.1:' + server.address().port;
  const db = await getDb();
  await createUser(db, ANA);
  await createUser(db, LUIS);
  cookie = '';
  await new Promise((resolve, reject) => {
    const body = JSON.stringify({ email: ANA.email, password: ANA.password });
    const req = http.request({ host: '127.0.0.1', port: server.address().port, path: '/api/auth/login', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, res => {
      cookie = String(res.headers['set-cookie'][0]).split(';')[0]; res.resume(); res.on('end', resolve);
    });
    req.on('error', reject); req.end(body);
  });
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  browser = await playwright.chromium.launch({ headless: true, ...(fs.existsSync(chrome) ? { executablePath: chrome } : {}) });
});

test.after(async () => {
  if (browser) await browser.close();
  server.close();
  await closeDb();
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
});

// ---------- combinación ----------

const CASES = [
  // [base, local, server, esperado]
  [{ a: 1, b: 1 }, { a: 2, b: 1 }, { a: 1, b: 3 }, { a: 2, b: 3 }],
  [{ saleSeq: 1, cerrado: false }, { saleSeq: 2, cerrado: false }, { saleSeq: 1, cerrado: true }, { saleSeq: 2, cerrado: true }],
  [{ pagos: [{ id: 'p1', m: 10 }] }, { pagos: [{ id: 'p1', m: 10 }, { id: 'p2', m: 5 }] }, { pagos: [{ id: 'p1', m: 10 }, { id: 'p3', m: 7 }] }, { pagos: [{ id: 'p1', m: 10 }, { id: 'p3', m: 7 }, { id: 'p2', m: 5 }] }],
  [{ x: 1 }, { x: 2 }, { x: 3 }, { x: 2 }],
  [{ lista: [1, 2] }, { lista: [1, 2, 3] }, { lista: [0, 1, 2] }, { lista: [1, 2, 3] }],
  [{ a: { b: 1, c: 1 } }, { a: { b: 2, c: 1 } }, { a: { b: 1, c: 2 } }, { a: { b: 2, c: 2 } }],
  [{ quitar: 1, otro: 1 }, { otro: 1 }, { quitar: 1, otro: 2 }, { otro: 2 }]
];

test('combinación: el servidor y el navegador dan el mismo resultado', () => {
  const store = new Map();
  class Storage { get length(){ return store.size; } key(i){ return Array.from(store.keys())[i] ?? null; } getItem(k){ return store.has(k) ? store.get(k) : null; } setItem(k, v){ store.set(k, String(v)); } removeItem(k){ store.delete(k); } }
  class XMLHttpRequest { open(){} setRequestHeader(){} send(){ throw new Error('sin red'); } }
  const win = { Storage, localStorage: new Storage(), XMLHttpRequest, document: { hidden: false, addEventListener(){}, documentElement: { appendChild(){} }, createElement(){ return { setAttribute(){}, appendChild(){}, addEventListener(){} }; } },
    setTimeout, setInterval(){}, addEventListener(){}, console: { warn(){} }, location: {} };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'assets/js/a33-sync.js'), 'utf8'), { window: win, CustomEvent: class {}, Promise });
  for (const [base, local, srv, expected] of CASES){
    assert.deepEqual(mergeValues(base, local, srv), expected, JSON.stringify([base, local, srv]));
    assert.deepEqual(JSON.parse(win.A33Sync.merge3(JSON.stringify(base), JSON.stringify(local), JSON.stringify(srv))), expected, 'navegador: ' + JSON.stringify([base, local, srv]));
  }
});

test('API: con base, los cambios de dos dispositivos se combinan; sin base gana el último', async () => {
  const orig = { id: 500, name: 'Evento', saleSeq: 1, cerrado: false, pagos: [{ id: 'p1', m: 10 }] };
  await write([{ op: 'put', store: 'pos.events', id: 500, data: orig }]);
  // Dispositivo X cierra el evento; Y (con la versión vieja) cambia saleSeq y agrega un pago
  await write([{ op: 'put', store: 'pos.events', id: 500, base: orig, data: { ...orig, cerrado: true } }]);
  const r = await write([{ op: 'put', store: 'pos.events', id: 500, base: orig, data: { ...orig, saleSeq: 2, pagos: [...orig.pagos, { id: 'p2', m: 5 }] } }]);
  assert.equal(r.json.results[0].merged, true);
  assert.deepEqual(await serverRecord('pos.events', 500), { id: 500, name: 'Evento', saleSeq: 2, cerrado: true, pagos: [{ id: 'p1', m: 10 }, { id: 'p2', m: 5 }] });
  const db = await getDb();
  const actions = (await db.execute("SELECT action FROM audit_log WHERE entity='record' AND store='pos.events' AND record_id='500' ORDER BY id")).rows.map(x => x.action);
  assert.deepEqual(actions, ['record.create', 'record.update', 'record.merge']);
  // Sin base: reemplaza
  await write([{ op: 'put', store: 'pos.events', id: 500, data: { id: 500, name: 'Reemplazo' } }]);
  assert.deepEqual(await serverRecord('pos.events', 500), { id: 500, name: 'Reemplazo' });
});

test('API: consecutivo por evento único y nunca menor que el último local', async () => {
  const take = async min => (await request('POST', '/api/records/ids', { store: 'pos.saleSeq_77', count: 1, minimum: min })).json.start;
  assert.equal(await take(0), 1);
  assert.equal(await take(0), 2);
  assert.equal(await take(1), 3);
  assert.equal(await take(10), 11); // el dispositivo ya conocía 10
  assert.equal(await take(5), 12);
});

test('API: /sync entrega por tandas', async () => {
  const total = SYNC_PAGE * 2 + 37;
  const ops = [];
  for (let i = 1; i <= total; i++) ops.push({ op: 'put', store: 'pos.inventory', id: 10000 + i, data: { id: 10000 + i, qty: i } });
  for (let i = 0; i < ops.length; i += 1500) assert.equal((await write(ops.slice(i, i + 1500))).status, 200);
  let since = 0;
  const seen = new Set();
  let pages = 0;
  for (;;){
    const r = await request('POST', '/api/records/sync', { since, stores: ['pos.inventory'] });
    r.json.changes.forEach(c => seen.add(c.id));
    since = r.json.seq;
    pages++;
    if (!r.json.more) break;
  }
  assert.equal(seen.size, total);
  assert.equal(pages, 3);
  await write([{ op: 'clear', store: 'pos.inventory' }]);
});

// ---------- navegador ----------

async function device(user, { seed, localStorageData } = {}){
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const ok = await context.request.post(origin + '/api/auth/login', { data: { email: user.email, password: user.password } });
  assert.equal(ok.status(), 200);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  if (seed || localStorageData){
    await page.goto(origin + '/assets/css/a33-theme.css');
    await page.evaluate(({ seedData, lsData }) => new Promise((resolve, reject) => {
      for (const [k, v] of Object.entries(lsData || {})) localStorage.setItem(k, v);
      if (!seedData){ resolve(); return; }
      const req = indexedDB.open('a33-pos', 1);
      req.onupgradeneeded = () => {
        for (const name of ['products', 'extras', 'banks', 'rawMaterials', 'events', 'sales', 'inventory']) req.result.createObjectStore(name, { keyPath: 'id', autoIncrement: true });
        for (const name of ['reempaques', 'summaryArchives']) req.result.createObjectStore(name, { keyPath: 'id' });
      };
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(Object.keys(seedData), 'readwrite');
        for (const [store, rows] of Object.entries(seedData)) rows.forEach(r => tx.objectStore(store).put(r));
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
    }), { seedData: seed || null, lsData: localStorageData || null });
  }
  return { context, page, errors };
}

async function openPos(page){
  await page.goto(origin + '/pos/');
  await page.waitForSelector('[data-a33-cuenta-slot] .a33-cuenta-chip');
  await page.waitForFunction(() => window.A33SyncDb && A33SyncDb.status().active.includes('a33-pos') && typeof saveSaleAndEventAtomicPOS === 'function' && typeof db !== 'undefined' && db);
}
const settled = page => page.waitForFunction(() => A33SyncDb.status().pending === 0);

// Venta como la hace el POS: consecutivo + venta y evento en una transacción.
function sell(page, eventName, total){
  return page.evaluate(async ({ eventName, total }) => {
    const ev = (await getAll('events')).find(e => e.name === eventName);
    const sale = { eventId: ev.id, eventName: ev.name, date: '2026-12-01', productName: 'Copa', qty: 1, unitPrice: total, total, payment: 'efectivo' };
    await ensureNewSaleSeqIdPOS(ev, sale);
    const id = await saveSaleAndEventAtomicPOS({ saleRecord: sale, eventUpdated: ev });
    return { id, seqId: sale.seqId };
  }, { eventName, total });
}

test('dos cajas en el mismo evento: consecutivos únicos, ventas sin choques y evento sin cambios perdidos', async () => {
  const A = await device(ANA);
  await openPos(A.page);
  await A.page.evaluate(() => put('events', { name: 'Feria E8', groupName: 'Grupo E8', createdAt: '2026-12-01' }));
  await settled(A.page);

  const B = await device(LUIS);
  await openPos(B.page);
  assert.ok(await B.page.evaluate(async () => (await getAll('events')).some(e => e.name === 'Feria E8')));

  // Ventas intercaladas sin que ninguna caja recargue ni consulte cambios
  const results = [];
  results.push(await sell(A.page, 'Feria E8', 100));
  results.push(await sell(B.page, 'Feria E8', 200));
  results.push(await sell(A.page, 'Feria E8', 300));
  results.push(await sell(B.page, 'Feria E8', 400));
  await settled(A.page); await settled(B.page);

  assert.deepEqual(results.map(r => r.seqId).sort((a, b) => a - b), [1, 2, 3, 4], 'consecutivos únicos');
  assert.equal(new Set(results.map(r => r.id)).size, 4, 'ids de venta distintos');
  assert.equal(await serverCount('pos.sales'), 4);

  // A cambia el evento; B (con la versión vieja) vende de nuevo: el cambio de A no se pierde
  await A.page.evaluate(async () => { const ev = (await getAll('events')).find(e => e.name === 'Feria E8'); ev.notaCierre = 'Revisado por Ana'; await put('events', ev); });
  await settled(A.page);
  const last = await sell(B.page, 'Feria E8', 500);
  await settled(B.page);
  assert.equal(last.seqId, 5);
  const db = await getDb();
  const evRow = (await db.execute("SELECT data FROM records WHERE store='pos.events'")).rows.map(r => JSON.parse(r.data)).find(e => e.name === 'Feria E8');
  assert.equal(evRow.notaCierre, 'Revisado por Ana');
  assert.equal(evRow.saleSeq, 5);

  // Ambas cajas ven las 5 ventas tras consultar cambios
  for (const d of [A, B]){
    await d.page.evaluate(() => A33SyncDb.poll());
    const sales = await d.page.evaluate(() => getAll('sales'));
    assert.deepEqual(sales.map(s => s.seqId).sort((a, b) => a - b), [1, 2, 3, 4, 5]);
  }
  const sellers = (await db.execute("SELECT u.name, COUNT(*) AS n FROM records r JOIN users u ON u.id = r.created_by WHERE r.store='pos.sales' GROUP BY u.name ORDER BY u.name")).rows.map(r => [r.name, Number(r.n)]);
  assert.deepEqual(sellers, [['Ana E8', 2], ['Luis E8', 3]]);

  // Cerrar período: se archiva y se vacían las ventas para todos
  await A.page.evaluate(async () => {
    const sales = await getAll('sales');
    await put('summaryArchives', { id: 'periodo-e8', ventas: sales.length, total: sales.reduce((t, s) => t + s.total, 0) });
    await clearStore('sales');
  });
  await settled(A.page);
  assert.equal(await serverCount('pos.sales'), 0);
  await B.page.evaluate(() => A33SyncDb.poll());
  assert.deepEqual(await B.page.evaluate(() => getAll('sales')), []);
  assert.deepEqual(await B.page.evaluate(async () => (await getAll('summaryArchives')).map(a => [a.id, a.ventas, a.total])), [['periodo-e8', 5, 1500]]);

  for (const d of [A, B]){ assert.deepEqual(d.errors, []); await d.context.close(); }
});

test('muchas ventas del servidor llegan por tandas; un dispositivo con ventas de la versión anterior las descarta', async () => {
  const many = [];
  for (let i = 1; i <= SYNC_PAGE + 250; i++) many.push({ id: 90000 + i, eventId: 7, total: i, seqId: i });
  // Datos del servidor (en producción: el seed inicial).
  await write([{ op: 'put', store: 'pos.events', id: 7, data: { id: 7, name: 'Evento del servidor' } },
    ...many.map(s => ({ op: 'put', store: 'pos.sales', id: s.id, data: s }))]);
  // C tenía ventas y un evento de la versión anterior: se borran y no se suben.
  const C = await device(ANA, {
    seed: { sales: [{ id: 3333, eventId: 3333, total: 999 }], events: [{ id: 3333, name: 'Evento viejo C' }] },
    localStorageData: { a33_db_seq_v1: JSON.stringify({ 'a33-pos|pos.products,pos.extras,pos.banks,pos.rawMaterials': 3 }) }
  });
  await openPos(C.page);
  assert.equal(await serverCount('pos.sales'), SYNC_PAGE + 250);
  assert.equal(await serverRecord('pos.events', 3333), undefined, 'nada local se sube');
  assert.equal(await serverRecord('pos.sales', 3333), undefined);
  const salesC = await C.page.evaluate(async () => (await getAll('sales')).map(s => s.id));
  assert.equal(salesC.length, SYNC_PAGE + 250);
  assert.ok(!salesC.includes(3333), 'venta vieja borrada');
  assert.deepEqual(await C.page.evaluate(async () => (await getAll('events')).map(e => e.name)).then(n => n.filter(x => /viejo/.test(x))), []);

  // Un dispositivo nuevo las recibe todas (varias páginas)
  const D = await device(LUIS);
  await openPos(D.page);
  assert.equal(await D.page.evaluate(async () => (await getAll('sales')).length), SYNC_PAGE + 250);
  for (const d of [C, D]){ assert.deepEqual(d.errors, []); await d.context.close(); }
});
