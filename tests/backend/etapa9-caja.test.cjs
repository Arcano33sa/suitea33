'use strict';
/*
  Refactor SQLite — Etapa 9: caja (cashV2, cashv2hist, cashv2snap) y cierres (dayLocks,
  dailyClosures) de POS en el servidor; choques de índices únicos que no bloquean la carga.
  Ejecutar: node --test tests/backend/etapa9-caja.test.cjs
*/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let playwright;
try{ playwright = require('playwright'); }
catch(_){ playwright = require(path.join(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')); }

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'a33-e9-'));
process.env.SUITE_DB_URL = 'file:' + path.join(TMP_DIR, 'e9.db');
process.env.SUITE_SESSION_SECRET = 'secreto-de-prueba-e9-'.padEnd(48, 'x');
delete process.env.VERCEL;

const { getDb, closeDb } = require('../../api/_lib/db');
const { createUser } = require('../../api/_lib/users');
const { createDevServer } = require('../../scripts/dev-server');

const ANA = { name: 'Ana E9', email: 'ana9@arcano33.app', password: 'clave-ana-e9' };
const LUIS = { name: 'Luis E9', email: 'luis9@arcano33.app', password: 'clave-luis-e9' };

let server;
let origin;
let browser;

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
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  browser = await playwright.chromium.launch({ headless: true, ...(fs.existsSync(chrome) ? { executablePath: chrome } : {}) });
});

test.after(async () => {
  if (browser) await browser.close();
  server.close();
  await closeDb();
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
});

async function device(user){
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const ok = await context.request.post(origin + '/api/auth/login', { data: { email: user.email, password: user.password } });
  assert.equal(ok.status(), 200);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(origin + '/pos/');
  await page.waitForSelector('[data-a33-cuenta-slot] .a33-cuenta-chip');
  await page.waitForFunction(() => window.A33SyncDb && A33SyncDb.status().active.includes('a33-pos') && typeof db !== 'undefined' && db && typeof getOne === 'function');
  return { context, page, errors };
}
const settled = page => page.waitForFunction(() => A33SyncDb.status().pending === 0);

test('caja del día: movimientos de dos cajas se combinan; cierres y bloqueos viajan; cerrar período limpia para todos', async () => {
  const A = await device(ANA);
  const B = await device(LUIS);
  const KEY = 'cash:v2:1:2026-12-01';
  const base = { key: KEY, eventId: '1', dayKey: '2026-12-01', status: 'OPEN', openTs: 1, movements: [], audit: [], meta: {} };

  await A.page.evaluate(rec => put('cashV2', rec), base);
  await settled(A.page);
  await B.page.evaluate(() => A33SyncDb.poll());

  // Cada caja agrega un movimiento leyendo y reescribiendo el registro (como el POS), sin ver el del otro
  const addMovement = (page, id, amount) => page.evaluate(async ({ key, id, amount }) => {
    const day = await getOne('cashV2', key);
    day.movements = [...(day.movements || []), { id, kind: 'IN', amount, currency: 'NIO' }];
    day.audit = [...(day.audit || []), { id: 'AUD-' + id, action: 'MOVE' }];
    day.meta = { ...(day.meta || {}), lastMovementId: id };
    await put('cashV2', day);
  }, { key: KEY, id, amount });
  await addMovement(A.page, 'M-ana', 100);
  await addMovement(B.page, 'M-luis', 250);
  await settled(A.page); await settled(B.page);

  const merged = await serverRecord('pos.cashV2', KEY);
  assert.deepEqual(merged.movements.map(m => m.id).sort(), ['M-ana', 'M-luis']);
  assert.equal(merged.movements.reduce((t, m) => t + m.amount, 0), 350, 'no se pierde efectivo');
  assert.deepEqual(merged.audit.map(a => a.id).sort(), ['AUD-M-ana', 'AUD-M-luis']);
  for (const d of [A, B]){
    await d.page.evaluate(() => A33SyncDb.poll());
    const local = await d.page.evaluate(k => getOne('cashV2', k), KEY);
    assert.deepEqual(local.movements.map(m => m.id).sort(), ['M-ana', 'M-luis']);
  }

  // Cierre del día + bloqueo (A) llegan a B
  await A.page.evaluate(async () => {
    await put('dailyClosures', { key: 'close:1:2026-12-01:v1', eventId: 1, dateKey: '2026-12-01', version: 1, totals: { totalGeneral: 350 }, createdAt: 1 });
    await put('dayLocks', { key: 'lock:1:2026-12-01', eventId: 1, dateKey: '2026-12-01', isClosed: true, lastClosureVersion: 1 });
    await put('cashv2hist', { key: 'hist:1:2026-12-01', eventId: '1', dayKey: '2026-12-01', totalNIO: 350 });
    await put('cashv2snap', { key: 'snap:1:2026-12-01:1', eventId: '1', dayKey: '2026-12-01', v: 1 });
  });
  await settled(A.page);
  await B.page.evaluate(() => A33SyncDb.poll());
  const onB = await B.page.evaluate(async () => ({
    closure: await getOne('dailyClosures', 'close:1:2026-12-01:v1'),
    lock: await getOne('dayLocks', 'lock:1:2026-12-01'),
    hist: await getOne('cashv2hist', 'hist:1:2026-12-01'),
    snap: await getOne('cashv2snap', 'snap:1:2026-12-01:1')
  }));
  assert.equal(onB.closure.totals.totalGeneral, 350);
  assert.equal(onB.lock.isClosed, true);
  assert.equal(onB.hist.totalNIO, 350);
  assert.equal(onB.snap.v, 1);

  // Cerrar período (limpieza atómica del POS): operativos compartidos se vacían para todos;
  // el índice de recordatorios es propio de cada dispositivo.
  await B.page.evaluate(() => put('sales', { eventId: 1, total: 10, uid: 'u-e9' }));
  await settled(B.page);
  await A.page.evaluate(() => A33SyncDb.poll());
  await A.page.evaluate(() => clearStoresAtomicPOS(['sales', 'inventory', 'dayLocks', 'dailyClosures', 'posRemindersIndex']));
  await settled(A.page);
  for (const s of ['pos.sales', 'pos.dayLocks', 'pos.dailyClosures']) assert.equal(await serverCount(s), 0, s);
  assert.equal(await serverCount('pos.cashV2'), 1, 'la caja no se toca al cerrar período');
  const db = await getDb();
  assert.equal(Number((await db.execute("SELECT COUNT(*) AS n FROM records WHERE store = 'pos.posRemindersIndex'")).rows[0].n), 0);
  await B.page.evaluate(() => A33SyncDb.poll());
  assert.deepEqual(await B.page.evaluate(async () => [(await getAll('sales')).length, (await getAll('dayLocks')).length, (await getAll('dailyClosures')).length]), [0, 0, 0]);

  for (const d of [A, B]){ assert.deepEqual(d.errors, []); await d.context.close(); }
});

test('dos eventos con el mismo nombre (índice único): no bloquea la carga ni aborta los demás cambios', async () => {
  const A = await device(ANA);
  const B = await device(LUIS);
  // Ambos crean "Feria Duplicada" sin verse (ids distintos, mismo nombre)
  await A.page.evaluate(() => put('events', { name: 'Feria Duplicada', groupName: 'G' }));
  await B.page.evaluate(() => put('events', { name: 'Feria Duplicada', groupName: 'G' }));
  // y A crea además otro evento que sí debe llegar
  await A.page.evaluate(() => put('events', { name: 'Feria Única', groupName: 'G' }));
  await settled(A.page); await settled(B.page);
  const db0 = await getDb();
  const serverNames = (await db0.execute("SELECT data FROM records WHERE store = 'pos.events' AND deleted = 0")).rows.map(r => JSON.parse(r.data).name);
  assert.equal(serverNames.filter(n => n === 'Feria Duplicada').length, 2, 'los dos quedan en el servidor: ' + serverNames);
  assert.ok(serverNames.includes('Feria Única'));

  await B.page.evaluate(() => A33SyncDb.poll());
  const status = await B.page.evaluate(() => A33SyncDb.status());
  assert.equal(status.conflicts.length, 1);
  assert.equal(status.conflicts[0].store, 'pos.events');
  assert.equal(status.conflicts[0].error, 'ConstraintError');
  const names = await B.page.evaluate(async () => (await getAll('events')).map(e => e.name));
  assert.equal(names.filter(n => n === 'Feria Duplicada').length, 1, 'el suyo se conserva');
  assert.ok(names.includes('Feria Única'), 'el resto de cambios sí se aplicó');

  // Al recargar, la carga inicial tampoco se bloquea
  const C = await device(LUIS);
  assert.equal(await C.page.isVisible('#a33-cuenta-aviso'), false);
  for (const d of [A, B, C]){ assert.deepEqual(d.errors, []); await d.context.close(); }
});
