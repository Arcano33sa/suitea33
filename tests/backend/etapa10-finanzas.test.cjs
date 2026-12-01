'use strict';
/*
  Refactor SQLite — Etapa 10: Finanzas (finanzasDB) en el servidor.
  Ejecutar: node --test tests/backend/etapa10-finanzas.test.cjs
*/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let playwright;
try{ playwright = require('playwright'); }
catch(_){ playwright = require(path.join(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')); }

const ROOT = path.resolve(__dirname, '..', '..');
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'a33-e10-'));
process.env.SUITE_DB_URL = 'file:' + path.join(TMP_DIR, 'e10.db');
process.env.SUITE_SESSION_SECRET = 'secreto-de-prueba-e10-'.padEnd(48, 'x');
delete process.env.VERCEL;

const { getDb, closeDb } = require('../../api/_lib/db');
const { createUser } = require('../../api/_lib/users');
const { createDevServer } = require('../../scripts/dev-server');

const ANA = { name: 'Ana E10', email: 'ana10@arcano33.app', password: 'clave-ana-e10' };
const LUIS = { name: 'Luis E10', email: 'luis10@arcano33.app', password: 'clave-luis-e10' };

let server;
let origin;
let browser;

async function serverRows(store){
  const db = await getDb();
  return (await db.execute({ sql: 'SELECT id, data, created_by FROM records WHERE store = ? AND deleted = 0', args: [store] })).rows
    .map(r => ({ id: r.id, data: JSON.parse(r.data), by: Number(r.created_by) }));
}

test.before(async () => {
  server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = 'http://127.0.0.1:' + server.address().port;
  const db = await getDb();
  await createUser(db, ANA);
  await createUser(db, LUIS);
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  browser = await playwright.chromium.launch({ headless: true, ...(fs.existsSync(chrome) ? { executablePath: chrome } : {}) });
});

test.after(async () => {
  if (browser) await browser.close();
  server.close();
  await closeDb();
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
});

async function device(user, url = '/finanzas/'){
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const ok = await context.request.post(origin + '/api/auth/login', { data: { email: user.email, password: user.password } });
  assert.equal(ok.status(), 200);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(origin + url);
  await page.waitForSelector('[data-a33-cuenta-slot] .a33-cuenta-chip');
  await page.waitForFunction(() => window.A33SyncDb && A33SyncDb.status().active.includes('finanzasDB'));
  return { context, page, errors };
}
const settled = page => page.waitForFunction(() => A33SyncDb.status().pending === 0);

// Transacción en finanzasDB como lo haría el módulo.
function fin(page, src, arg){
  return page.evaluate(({ src, arg }) => new Promise((resolve, reject) => {
    const req = indexedDB.open('finanzasDB');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      // eslint-disable-next-line no-new-func
      new Function('db', 'arg', 'resolve', 'reject', src)(db, arg, v => { db.close(); resolve(v); }, e => { db.close(); reject(e); });
    };
  }), { src, arg });
}

test('el código de Finanzas reserva el número de recibo en el servidor y sincroniza antes de importar cierres', () => {
  for (const pre of ['', 'pruebas/']){
    const js = fs.readFileSync(path.join(ROOT, pre + 'finanzas/script.js'), 'utf8');
    assert.match(js, /A33SyncDb\.reservar\('fin\.receiptNumber', max\)/, pre + 'finanzas');
    assert.match(js, /async function importPosDailyClosuresToFinanzas\(\) \{\s*\/\/[^\n]*\n\s*try \{ if \(typeof window !== 'undefined' && window\.A33SyncDb[^\n]*A33SyncDb\.poll\(\)/, pre + 'finanzas');
  }
});

test('dos dispositivos en Finanzas: asientos atómicos, proveedores sin choques, recibos con números únicos y caja chica compartida', async () => {
  const A = await device(ANA);
  const B = await device(LUIS);

  // Asiento con sus líneas en una transacción (A) y otro en B, sin verse
  const entry = `const tx = db.transaction(['journalEntries','journalLines'], 'readwrite');
    const e = tx.objectStore('journalEntries').put({ date: '2026-12-01', description: arg, source: 'manual' });
    e.onsuccess = () => {
      tx.objectStore('journalLines').put({ entryId: e.result, accountCode: '1101', debe: 100, haber: 0 });
      tx.objectStore('journalLines').put({ entryId: e.result, accountCode: '4101', debe: 0, haber: 100 });
    };
    tx.oncomplete = () => resolve(e.result); tx.onerror = () => reject(tx.error);`;
  const eA = await fin(A.page, entry, 'Asiento Ana');
  const eB = await fin(B.page, entry, 'Asiento Luis');
  assert.notEqual(eA, eB);
  await settled(A.page); await settled(B.page);
  const entries = await serverRows('fin.journalEntries');
  assert.deepEqual(entries.map(e => e.data.description).sort(), ['Asiento Ana', 'Asiento Luis']);
  const lines = await serverRows('fin.journalLines');
  assert.equal(lines.length, 4);
  for (const e of [eA, eB]){
    const ls = lines.filter(l => l.data.entryId === e);
    assert.equal(ls.reduce((t, l) => t + l.data.debe - l.data.haber, 0), 0, 'asiento cuadrado');
  }
  assert.equal(new Set(lines.map(l => l.id)).size, 4, 'ids de línea distintos entre dispositivos');

  // Proveedores (autoincremento) y caja chica (settings)
  await fin(A.page, `const tx = db.transaction('suppliers','readwrite'); tx.objectStore('suppliers').put({ name: 'Proveedor A' }); tx.oncomplete = () => resolve();`);
  await fin(B.page, `const tx = db.transaction('suppliers','readwrite'); tx.objectStore('suppliers').put({ name: 'Proveedor B' }); tx.oncomplete = () => resolve();`);
  await fin(A.page, `const tx = db.transaction('settings','readwrite'); tx.objectStore('settings').put({ id: 'caja_chica_e10', data: { NIO: 500 } }); tx.oncomplete = () => resolve();`);
  await settled(A.page); await settled(B.page);
  const suppliers = await serverRows('fin.suppliers');
  assert.deepEqual(suppliers.map(s => s.data.name).sort(), ['Proveedor A', 'Proveedor B']);
  assert.equal(new Set(suppliers.map(s => s.id)).size, 2);

  await B.page.evaluate(() => A33SyncDb.poll());
  const onB = await fin(B.page, `const tx = db.transaction(['journalEntries','suppliers','settings']);
    const out = {}; tx.objectStore('journalEntries').getAll().onsuccess = ev => { out.entries = ev.target.result.map(e => e.description).sort(); };
    tx.objectStore('suppliers').getAll().onsuccess = ev => { out.suppliers = ev.target.result.map(s => s.name).sort(); };
    tx.objectStore('settings').get('caja_chica_e10').onsuccess = ev => { out.cc = ev.target.result; };
    tx.oncomplete = () => resolve(out);`);
  assert.deepEqual(onB.entries, ['Asiento Ana', 'Asiento Luis']);
  assert.deepEqual(onB.suppliers, ['Proveedor A', 'Proveedor B']);
  assert.deepEqual(onB.cc.data, { NIO: 500 });

  // Número de recibo: reservado en el servidor, único aunque ambos partan del mismo máximo local
  const numbers = [];
  numbers.push(await A.page.evaluate(() => A33SyncDb.reservar('fin.receiptNumber', 0)));
  numbers.push(await B.page.evaluate(() => A33SyncDb.reservar('fin.receiptNumber', 0)));
  numbers.push(await A.page.evaluate(() => A33SyncDb.reservar('fin.receiptNumber', 1)));
  assert.deepEqual(numbers, [1, 2, 3]);

  // Recibo emitido en A llega a B
  await fin(A.page, `const tx = db.transaction('receipts','readwrite'); tx.objectStore('receipts').put({ receiptId: 'rc-e10', number: '0003', status: 'ISSUED', amount: 250 }); tx.oncomplete = () => resolve();`);
  await settled(A.page);
  await B.page.evaluate(() => A33SyncDb.poll());
  assert.equal((await fin(B.page, `const r = db.transaction('receipts').objectStore('receipts').get('rc-e10'); r.onsuccess = () => resolve(r.result);`)).number, '0003');

  // Quién registró cada asiento
  assert.deepEqual(Object.fromEntries(entries.map(e => [e.data.description, e.by])), { 'Asiento Ana': 1, 'Asiento Luis': 2 });

  for (const d of [A, B]){ assert.deepEqual(d.errors, []); await d.context.close(); }
});

test('POS usa a33-pos y finanzasDB: ambas bases se sincronizan en la misma página', async () => {
  const P = await device(ANA, '/pos/');
  await P.page.waitForFunction(() => A33SyncDb.status().active.includes('a33-pos'));
  const status = await P.page.evaluate(() => A33SyncDb.status());
  assert.ok(status.active.includes('finanzasDB') && status.active.includes('a33-pos'));
  assert.deepEqual(P.errors, []);
  await P.context.close();
});

test('dos pestañas del mismo dispositivo (POS y Finanzas) no repiten ids ni pierden pendientes', async () => {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const ok = await context.request.post(origin + '/api/auth/login', { data: { email: ANA.email, password: ANA.password } });
  assert.equal(ok.status(), 200);
  const tabs = [];
  for (const url of ['/pos/', '/finanzas/']){
    const page = await context.newPage();
    await page.goto(origin + url);
    await page.waitForFunction(() => window.A33SyncDb && A33SyncDb.status().active.includes('finanzasDB'));
    tabs.push(page);
  }
  const add = (page, desc) => fin(page, `const tx = db.transaction('journalEntries','readwrite'); const r = tx.objectStore('journalEntries').add({ description: arg });
    tx.oncomplete = () => resolve(r.result); tx.onerror = () => reject(tx.error);`, desc);
  const ids = [];
  for (let i = 0; i < 4; i++){ ids.push(await add(tabs[0], 'pestaña POS ' + i)); ids.push(await add(tabs[1], 'pestaña Finanzas ' + i)); }
  assert.equal(new Set(ids).size, ids.length, 'ids únicos entre pestañas: ' + ids);
  for (const p of tabs) await settled(p);
  const descs = (await serverRows('fin.journalEntries')).map(r => r.data.description).filter(d => /^pestaña/.test(d));
  assert.equal(descs.length, 8);
  // Cada pestaña guarda sus pendientes aparte
  const keys = await tabs[0].evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('a33_db_pendientes_v1')));
  assert.deepEqual(keys, [], 'sin pendientes tras enviar');
  await context.close();
});
