'use strict';
// Integración aislada: SQLite nativo de Node, mismas migraciones/handlers y Chromium.
// No requiere instalar @libsql/client y no abre la base configurada de la aplicación.
const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { runMigrations, MIGRATIONS } = require('../../api/_lib/migrations');
const raw = new DatabaseSync(':memory:');
let lock = Promise.resolve();
const db = {
  async execute(input){
    const { sql, args = [] } = typeof input === 'string' ? { sql: input } : input;
    const stmt = raw.prepare(sql);
    if (stmt.columns().length) return { rows: stmt.all(...args) };
    const result = stmt.run(...args);
    return { rows: [], rowsAffected: result.changes, lastInsertRowid: result.lastInsertRowid };
  },
  async transaction(){
    const previous = lock;
    let release;
    lock = new Promise(resolve => { release = resolve; });
    await previous;
    raw.exec('BEGIN IMMEDIATE');
    let done = false;
    const finish = sql => { if (!done){ raw.exec(sql); done = true; release(); } };
    return { execute: db.execute, commit: async () => finish('COMMIT'), rollback: async () => finish('ROLLBACK'), close(){} };
  },
  async batch(statements){
    const tx = await db.transaction();
    try{ const out = []; for (const s of statements) out.push(await tx.execute(s)); await tx.commit(); return out; }
    catch(error){ await tx.rollback(); throw error; }
  }
};
require.cache[require.resolve('../../api/_lib/db')] = { exports: { getDb: async () => db } };
process.env.SUITE_SESSION_SECRET = 'dispositivo-etapa1-test-'.padEnd(48, 'x');
const { createUser } = require('../../api/_lib/users');
const { putKey, syncKv } = require('../../api/_lib/kv');
const { writeOps, syncRecords } = require('../../api/_lib/records');
const { createDevServer } = require('../../scripts/dev-server');
let playwright;
try{ playwright = require('playwright'); }
catch(_){ playwright = require(path.join(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')); }
let server, origin, browser, user;
const errors = [];
const actor = { actorId: 1, req: null };
const label = 'iPad de José 📱';
const originReq = name => ({ headers: { 'x-a33-origin': encodeURIComponent(JSON.stringify({ deviceId: 'disp-test', deviceName: name, tabId: 'tab-test', userId: 999, userName: 'Falso', at: '1900' })) } });

test.before(async () => {
  // Simula actualización de una base v5 con datos históricos; no se altera su contenido.
  await runMigrations(db, { migrations: MIGRATIONS.filter(m => m.version < 6) });
  await db.execute("INSERT INTO kv(key,value,created_at,updated_at) VALUES('a33_historico','\"conservar\"','2020','2020')");
  await runMigrations(db);
  user = await createUser(db, { name: 'Juan prueba', email: 'juan@prueba.test', password: 'clave-prueba-123' });
  actor.actorId = user.id;
  server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = 'http://127.0.0.1:' + server.address().port;
  browser = await playwright.chromium.launch({ headless: true, executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
});
test.after(async () => { if (browser) await browser.close(); if (server) await new Promise(resolve => server.close(resolve)); raw.close(); });

test('migración conserva historia; origen validado por servidor, nombres históricos, deletes y clear', async () => {
  const historical = (await db.execute("SELECT value,origin FROM kv WHERE key='a33_historico'")).rows[0];
  assert.equal(historical.value, '"conservar"'); assert.equal(historical.origin, null);
  assert.deepEqual((await runMigrations(db)).appliedNow, []);
  const ctx = { actorId: user.id, req: originReq(label) };
  await putKey(db, 'a33_origen_prueba', { value: 'uno', baseRev: 0 }, ctx);
  const result = await syncKv(db, { since: 0 }, actor);
  const change = result.changes.find(c => c.key === 'a33_origen_prueba');
  assert.equal(change.origin.deviceName, label); assert.equal(change.origin.userId, user.id);
  assert.equal(change.origin.userName, 'Juan prueba'); assert.ok(Date.parse(change.origin.at) > Date.parse('2020'));
  await putKey(db, 'a33_origen_prueba', { deleted: true, baseRev: 1 }, { ...ctx, req: originReq('Nombre nuevo') });
  const audits = (await db.execute("SELECT origin FROM audit_log WHERE entity='kv' ORDER BY id")).rows;
  assert.equal(JSON.parse(audits[0].origin).deviceName, label);
  assert.equal(JSON.parse(audits[1].origin).deviceName, 'Nombre nuevo');
  await writeOps(db, [{ op: 'put', store: 'pos.banks', id: 'api-origin', data: { id: 'api-origin', name: 'Banco' } }], ctx);
  await writeOps(db, [{ op: 'put', store: 'pos.banks', id: 'api-origin', data: { id: 'api-origin', name: 'Editado' } }], ctx);
  await writeOps(db, [{ op: 'delete', store: 'pos.banks', id: 'api-origin' }], ctx);
  await writeOps(db, [{ op: 'put', store: 'pos.banks', id: 'api-origin', data: { id: 'api-origin', name: 'Restaurado' } }], ctx);
  await writeOps(db, [{ op: 'clear', store: 'pos.banks' }], ctx);
  const records = await syncRecords(db, { since: 0, stores: ['pos.banks'] }, actor);
  assert.equal(records.changes[0].deleted, true); assert.equal(records.changes[0].origin.deviceName, label);
  await putKey(db, 'a33_cliente_anterior', { value: 'ok', baseRev: 0 }, actor);
  const legacy = (await syncKv(db, { since: 0 }, actor)).changes.find(c => c.key === 'a33_cliente_anterior');
  assert.equal(legacy.origin.deviceId, null); assert.equal(legacy.origin.userId, user.id);
});

async function device(context){
  context ||= await browser.newContext({ viewport: { width: 1024, height: 1366 } });
  const page = await context.newPage();
  page.on('pageerror', e => errors.push(e.message));
  await context.request.post(origin + '/api/auth/login', { data: { email: 'juan@prueba.test', password: 'clave-prueba-123' } });
  await page.goto(origin + '/configuracion/');
  await page.waitForFunction(() => window.A33Sync && A33Sync.status().active);
  // Una sola apertura de prueba comparte las APIs reales de IndexedDB.
  await page.evaluate(() => new Promise((resolve, reject) => {
    const r = indexedDB.open('a33-pos', 99);
    r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains('banks')) r.result.createObjectStore('banks', { keyPath: 'id' }); };
    r.onerror = () => reject(r.error); r.onsuccess = () => { window.testDb = r.result; resolve(); };
  }));
  await page.waitForFunction(() => A33SyncDb.status().active.includes('a33-pos'));
  return { context, page };
}
async function write(page, name){
  await page.evaluate(name => new Promise((resolve, reject) => {
    const tx = testDb.transaction('banks', 'readwrite'); tx.objectStore('banks').put({ id: 'browser-bank', name });
    tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
  }), name);
  await page.waitForFunction(() => A33SyncDb.status().pending === 0);
}
async function poll(page){ await page.evaluate(async () => { await A33Sync.poll(); await A33SyncDb.poll(); }); }

test('smoke en viewport iPad: configuración, cambios propios, externos y otra pestaña del mismo dispositivo', async () => {
  const A = await device();
  const cards = await A.page.locator('.cfg-tab').evaluateAll(nodes => nodes.map(n => n.dataset.target));
  assert.equal(cards[cards.indexOf('users') + 1], 'device');
  await A.page.click('#cfg-tab-device');
  await A.page.fill('#cfg-device-name', label);
  await A.page.click('#cfg-device-form button[type=submit]');
  assert.match(await A.page.textContent('#cfg-device-status'), /guardado/);
  const id = await A.page.inputValue('#cfg-device-id'); assert.ok(id);
  await write(A.page, 'Propio');
  await A.page.evaluate(() => { localStorage.setItem('a33_test_device', 'propio'); });
  await A.page.waitForFunction(() => A33Sync.status().pending.length === 0);
  await poll(A.page);
  assert.equal(await A.page.locator('#a33-sync-remoto').count(), 0, 'sin falso aviso por escritura propia');
  // Una respuesta atrasada no puede deshacer una edición propia ya confirmada.
  let release;
  let intercepted;
  const captured = new Promise(resolve => { intercepted = resolve; });
  const resume = new Promise(resolve => { release = resolve; });
  await A.page.route('**/api/records/sync', async route => {
    const response = await route.fetch();
    intercepted(); await resume; await route.fulfill({ response });
  });
  const delayedPoll = A.page.evaluate(() => A33SyncDb.poll());
  await captured;
  await write(A.page, 'Propio más reciente');
  release(); await delayedPoll;
  await A.page.unroute('**/api/records/sync');
  assert.equal(await A.page.evaluate(() => new Promise(resolve => {
    const r = testDb.transaction('banks').objectStore('banks').get('browser-bank'); r.onsuccess = () => resolve(r.result.name);
  })), 'Propio más reciente');
  assert.equal(await A.page.locator('#a33-sync-remoto').count(), 0, 'respuesta atrasada no genera aviso');

  const record = (await db.execute("SELECT origin FROM records WHERE store='pos.banks' AND id='browser-bank'")).rows[0];
  assert.equal(JSON.parse(record.origin).deviceName, label);
  // Un 409 por revisión distinta, sin contenido remoto nuevo, no es un cambio externo.
  await putKey(db, 'a33_test_device', { value: 'propio', baseRev: 1 }, actor);
  await A.page.evaluate(() => localStorage.setItem('a33_test_device', 'edición propia'));
  await A.page.waitForFunction(() => A33Sync.status().pending.length === 0);
  await poll(A.page);
  assert.equal(await A.page.locator('#a33-sync-remoto').count(), 0, 'conflicto sin cambio real no avisa');
  const B = await device();
  await write(B.page, 'Desde otro dispositivo');
  await poll(A.page);
  assert.equal(await A.page.locator('#a33-sync-remoto').count(), 1, 'cambio externo sí avisa');
  await A.page.evaluate(() => A33Sync.aviso('remoto', false));
  const tab = await device(A.context);
  assert.equal(await tab.page.evaluate(() => A33Sync.deviceId()), id);
  assert.equal(await tab.page.evaluate(() => A33Sync.deviceName()), label);
  await write(tab.page, 'Desde otra pestaña');
  await poll(tab.page);
  assert.equal(await tab.page.locator('#a33-sync-remoto').count(), 0);
  await poll(A.page);
  assert.equal(await A.page.locator('#a33-sync-remoto').count(), 1, 'otra pestaña avisa aunque IndexedDB ya esté actualizado');
  await A.page.evaluate(() => A33Sync.aviso('remoto', false));
  await tab.page.evaluate(() => localStorage.setItem('a33_test_device', 'otra pestaña'));
  await tab.page.waitForFunction(() => A33Sync.status().pending.length === 0);
  await A.page.evaluate(() => A33Sync.poll());
  assert.equal(await A.page.locator('#a33-sync-remoto').count(), 1, 'localStorage de otra pestaña también avisa');
  assert.equal(await A.page.evaluate(() => localStorage.getItem('a33_dispositivo_nombre_v1')), label);
  assert.equal((await db.execute("SELECT COUNT(*) AS n FROM kv WHERE key='a33_dispositivo_nombre_v1'")).rows[0].n, 0);
  assert.deepEqual(errors, []);
  await B.context.close(); await A.context.close();
});

test('Etapa 2: aviso real de POS con autor, dispositivo, fecha y efectos agrupados; actualiza el último cambio', async () => {
  await createUser(db, { name: 'Ana de ventas', email: 'ana@prueba.test', password: 'clave-prueba-123' });
  async function posDevice(email){
    const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1024, height: 1366 } });
    await context.request.post(origin + '/api/auth/login', { data: { email, password: 'clave-prueba-123' } });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', e => pageErrors.push(e.message));
    await page.goto(origin + '/pos/');
    await page.waitForFunction(() => window.A33SyncDb && A33SyncDb.status().active.includes('a33-pos') && typeof db !== 'undefined' && db);
    return { context, page, pageErrors };
  }
  const W = await posDevice('ana@prueba.test');
  await W.page.evaluate(async () => {
    A33Sync.setDeviceName('iPad de Ana');
    await put('events', { name: 'Evento de avisos', groupName: 'Prueba', createdAt: new Date().toISOString() });
  });
  await W.page.waitForFunction(() => A33SyncDb.status().pending === 0 && A33Sync.status().pending.length === 0);
  const R = await posDevice('juan@prueba.test');
  await poll(R.page);
  await R.page.evaluate(() => A33Sync.aviso('remoto', false));
  const saved = await W.page.evaluate(async () => {
    const event = (await getAll('events')).find(e => e.name === 'Evento de avisos');
    const sale = { eventId: event.id, eventName: event.name, date: '2026-12-23',
      productId: 'p-aviso', productName: 'Producto de prueba', qty: 1, total: 100,
      unitPrice: 100, payment: 'efectivo', uid: 'venta-aviso-e2' };
    sale.id = await saveSaleAndEventAtomicPOS({ saleRecord: sale, eventUpdated: event });
    applyFinishedFromSalePOS(sale, +1);
    await ensurePhysicalCupConsumptionForSalePOS(sale);
    return { id: sale.id, operation: saleSyncOperationPOS(sale) };
  });
  await W.page.waitForFunction(() => A33SyncDb.status().pending === 0 && A33Sync.status().pending.length === 0);
  const saleRow = (await db.execute({ sql: "SELECT origin FROM records WHERE store='pos.sales' AND id=?", args: [String(saved.id)] })).rows[0];
  const inventoryRow = (await db.execute("SELECT origin FROM kv WHERE key='arcano33_inventario'")).rows[0];
  assert.equal(JSON.parse(saleRow.origin).operationId, saved.operation);
  assert.equal(JSON.parse(inventoryRow.origin).operationId, saved.operation);
  await poll(W.page);
  assert.equal(await W.page.locator('#a33-sync-remoto').count(), 0, 'los efectos propios no avisan');
  await poll(R.page);
  let text = await R.page.textContent('#a33-sync-remoto');
  assert.match(text, /Ana de ventas, desde iPad de Ana, registró una venta en POS/);
  assert.match(text, /\d{2}\/\d{2}\/\d{4}/);
  assert.doesNotMatch(text, /adicional/);
  assert.equal(await R.page.locator('#a33-sync-remoto button').textContent(), 'Recargar');
  // Una operación independiente actualiza el banner ya visible y suma un cambio, no tres registros.
  await W.page.evaluate(() => put('banks', { id: 'banco-aviso', name: 'Banco aviso' }));
  await W.page.waitForFunction(() => A33SyncDb.status().pending === 0);
  await poll(R.page);
  text = await R.page.textContent('#a33-sync-remoto');
  assert.match(text, /registró un banco en Catálogos/);
  assert.match(text, /Hay 1 cambio adicional/);
  assert.equal(await R.page.locator('#a33-sync-remoto').count(), 1);
  // Cambios viejos entregados después no reemplazan el último por orden de llegada.
  await R.page.evaluate(origin => A33Sync.notifyChanges([{ key: 'a33_retrasado', rev: 1,
    origin: { ...origin, operationId: 'operacion-vieja', at: '2020-01-01T00:00:00Z' } }]), JSON.parse(saleRow.origin));
  text = await R.page.textContent('#a33-sync-remoto');
  assert.match(text, /registró un banco/); assert.match(text, /Hay 2 cambios adicionales/);
  // Nombres se insertan como texto y el aviso cabe en una pantalla estrecha.
  await R.page.evaluate(() => {
    A33Sync.aviso('remoto', false);
    A33Sync.notifyChanges([{ key: 'a33_seguro', rev: 1, origin: {
      operationId: 'seguro', userName: '<img src=x onerror=alert(1)>', deviceName: '<script>equipo</script>',
      at: new Date().toISOString(), change: { summary: 'actualizó datos compartidos de Inventario' }
    } }]);
  });
  assert.equal(await R.page.locator('#a33-sync-remoto img, #a33-sync-remoto script').count(), 0);
  await R.page.setViewportSize({ width: 375, height: 812 });
  const bounds = await R.page.locator('#a33-sync-remoto').boundingBox();
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 375);
  // Históricos sin origen no reciben atribuciones inventadas.
  await R.page.evaluate(() => { A33Sync.aviso('remoto', false); A33Sync.notifyChanges([{ store: 'pos.sales', id: 'viejo', rev: 1 }]); });
  text = await R.page.textContent('#a33-sync-remoto');
  assert.match(text, /Usuario no registrado/); assert.match(text, /Dispositivo no registrado/); assert.match(text, /Fecha no registrada/);
  await R.page.evaluate(() => A33Sync.aviso('remoto', false));
  // Recargar conserva el destino y rehidrata con los datos recibidos.
  await R.page.evaluate(() => A33Sync.notifyChanges([{ key: 'a33_prueba_boton', rev: 1 }]));
  await Promise.all([R.page.waitForNavigation(), R.page.click('#a33-sync-remoto button')]);
  assert.match(R.page.url(), /\/pos\/$/);
  await R.page.waitForFunction(() => A33SyncDb.status().active.includes('a33-pos'));
  assert.deepEqual(W.pageErrors, []); assert.deepEqual(R.pageErrors, []);
  await R.context.close(); await W.context.close();
});
