'use strict';
/*
  Refactor SQLite — Etapa 6: localStorage compartido a través del servidor (kv + A33Sync).
  Ejecutar: node --test tests/backend/etapa6-kv.test.cjs
*/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');

let playwright;
try{ playwright = require('playwright'); }
catch(_){ playwright = require(path.join(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')); }

const ROOT = path.resolve(__dirname, '..', '..');
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'a33-e6-'));
process.env.SUITE_DB_URL = 'file:' + path.join(TMP_DIR, 'e6.db');
process.env.SUITE_SESSION_SECRET = 'secreto-de-prueba-e6-'.padEnd(48, 'x');
delete process.env.VERCEL;

const { getDb, closeDb } = require('../../api/_lib/db');
const { createUser } = require('../../api/_lib/users');
const { createDevServer } = require('../../scripts/dev-server');

const ANA = { name: 'Ana E6', email: 'ana6@arcano33.app', password: 'clave-ana-e6' };
const LUIS = { name: 'Luis E6', email: 'luis6@arcano33.app', password: 'clave-luis-e6' };

let server;
let origin;
let browser;
let cookie;

// ---------- A33Sync en una VM (sin red) para probar la combinación ----------
function loadSyncInVm(){
  const store = new Map();
  class Storage {
    get length(){ return store.size; }
    key(i){ return Array.from(store.keys())[i] ?? null; }
    getItem(k){ return store.has(String(k)) ? store.get(String(k)) : null; }
    setItem(k, v){ store.set(String(k), String(v)); }
    removeItem(k){ store.delete(String(k)); }
  }
  const localStorage = new Storage();
  class XMLHttpRequest { open(){} setRequestHeader(){} send(){ throw new Error('sin red'); } }
  const win = { Storage, localStorage, XMLHttpRequest, document: { hidden: false, addEventListener(){}, body: null, head: null, documentElement: { appendChild(){} }, createElement(){ return { setAttribute(){}, appendChild(){}, addEventListener(){} }; } },
    setTimeout, setInterval(){}, addEventListener(){}, console: { warn(){} }, location: {} };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'assets/js/a33-sync.js'), 'utf8'), { window: win, CustomEvent: class {}, Promise });
  return win.A33Sync;
}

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

async function serverValue(key){
  const db = await getDb();
  const row = (await db.execute({ sql: 'SELECT value, rev, deleted FROM kv WHERE key = ?', args: [key] })).rows[0];
  if (!row) return undefined;
  return Number(row.deleted) ? null : JSON.parse(row.value);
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

// ---------- estático ----------

test('todas las páginas con sesión cargan a33-sync.js y a33-sync-db.js justo después de a33-cuenta.js', () => {
  const pages = execFileSync('git', ['ls-files', '*.html'], { cwd: ROOT, encoding: 'utf8' }).split('\n')
    .filter(p => p && !p.startsWith('entrar/') && !p.startsWith('tests/'));
  for (const p of pages){
    const html = fs.readFileSync(path.join(ROOT, p), 'utf8');
    assert.match(html, /a33-cuenta\.js[^<]*<\/script>\s*<script src="\/assets\/js\/a33-sync\.js\?v=4\.20\.98&r=\d+"><\/script>\s*<script src="\/assets\/js\/a33-sync-db\.js\?v=4\.20\.98&r=\d+"><\/script>/, p);
  }
});

// ---------- combinación ----------

test('clasificación: claves compartidas vs. propias del dispositivo', () => {
  const sync = loadSyncInVm();
  for (const k of ['arcano33_lotes', 'arcano33_inventario', 'a33_pos_customersCatalog', 'suite_a33_identity_v1', 'suite_a33_currency_settings_v1', 'a33_agenda_records_v1', 'arcano33_temporal_lotes_v1'])
    assert.equal(sync.isShared(k), true, k);
  for (const k of ['suite_a33_appearance_preference', 'a33_pedidos_draft_v1', 'a33_agenda_form_draft_v1_x', 'a33_pos_pending_sale_uid_v1', 'a33_production_commit_lock_v1',
    'a33_fin_accounts_usage_cache_v1', 'a33_pos_credit_update_pulse', 'arcano33_lotes__meta', 'a33_kv_seq_v1', 'a33_dispositivo_id_v1', 'suite_a33_pwa_update_status',
    'a33_catalogos_active_tab_v1', 'otra_app_clave', 'a33_pos_customerLast'])
    assert.equal(sync.isShared(k), false, k);
});

test('merge3: listas por id, objetos por propiedad y valores simples', () => {
  const { merge3 } = loadSyncInVm();
  const J = JSON.stringify;
  const base = J([{ id: 1, n: 'a' }, { id: 2, n: 'b' }]);
  // agregado en ambos lados
  assert.deepEqual(JSON.parse(merge3(base, J([{ id: 1, n: 'a' }, { id: 2, n: 'b' }, { id: 3, n: 'local' }]), J([{ id: 1, n: 'a' }, { id: 2, n: 'b' }, { id: 4, n: 'otro' }]))).map(x => x.id), [1, 2, 4, 3]);
  // editado distinto registro en cada lado
  assert.deepEqual(JSON.parse(merge3(base, J([{ id: 1, n: 'A' }, { id: 2, n: 'b' }]), J([{ id: 1, n: 'a' }, { id: 2, n: 'B' }]))), [{ id: 1, n: 'A' }, { id: 2, n: 'B' }]);
  // borrado aquí, sin cambios allá → se borra; borrado aquí pero cambiado allá → se conserva
  assert.deepEqual(JSON.parse(merge3(base, J([{ id: 2, n: 'b' }]), base)), [{ id: 2, n: 'b' }]);
  assert.deepEqual(JSON.parse(merge3(base, J([{ id: 2, n: 'b' }]), J([{ id: 1, n: 'cambiado' }, { id: 2, n: 'b' }]))), [{ id: 1, n: 'cambiado' }, { id: 2, n: 'b' }]);
  // objetos: propiedades distintas en cada lado
  assert.deepEqual(JSON.parse(merge3(J({ a: 1, b: 1 }), J({ a: 2, b: 1 }), J({ a: 1, b: 3, c: 4 }))), { a: 2, b: 3, c: 4 });
  // misma propiedad simple en ambos: gana este dispositivo (último en escribir)
  assert.deepEqual(JSON.parse(merge3(J({ a: 1 }), J({ a: 2 }), J({ a: 3 }))), { a: 2 });
  // sin base conocida: unión por id, gana local en choques
  assert.deepEqual(JSON.parse(merge3(undefined, J([{ id: 1, n: 'L' }]), J([{ id: 1, n: 'S' }, { id: 2 }]))), [{ id: 1, n: 'L' }, { id: 2 }]);
  // textos que no son JSON y borrados
  assert.equal(merge3('x', 'local', 'server'), 'local');
  assert.equal(merge3(base, null, base), null);
  assert.equal(merge3(base, null, J([1])), J([1]));
  assert.equal(merge3(base, J([9]), null), J([9]));
  // listas sin id: gana local
  assert.equal(merge3(J([1]), J([1, 2]), J([1, 3])), J([1, 2]));
});

// ---------- API ----------

test('API kv: sesión, validación, versiones, conflictos y borrado', async () => {
  const saved = cookie;
  cookie = '';
  assert.equal((await request('POST', '/api/kv/sync', { since: 0 })).status, 401);
  assert.equal((await request('PUT', '/api/kv/arcano33_x', { value: '1', baseRev: 0 })).status, 401);
  cookie = saved;

  assert.equal((await request('PUT', '/api/kv/otra_clave', { value: '1', baseRev: 0 })).json.error, 'INVALID_KEY');
  assert.equal((await request('PUT', '/api/kv/arcano33_api', { value: 5, baseRev: 0 })).json.error, 'INVALID_VALUE');
  assert.equal((await request('PUT', '/api/kv/arcano33_api', { value: '1', baseRev: -1 })).json.error, 'INVALID_BASE_REV');

  const a = await request('PUT', '/api/kv/arcano33_api', { value: '{"n":1}', baseRev: 0 });
  assert.equal(a.status, 200);
  assert.equal(a.json.rev, 1);
  const conflict = await request('PUT', '/api/kv/arcano33_api', { value: '{"n":2}', baseRev: 0 });
  assert.equal(conflict.status, 409);
  assert.deepEqual({ value: conflict.json.current.value, rev: conflict.json.current.rev }, { value: '{"n":1}', rev: 1 });
  assert.equal((await request('PUT', '/api/kv/arcano33_api', { value: '{"n":2}', baseRev: 1 })).json.rev, 2);
  assert.equal(await serverValue('arcano33_api'), '{"n":2}');

  const sync1 = await request('POST', '/api/kv/sync', { since: 0 });
  const seq = sync1.json.seq;
  assert.ok(sync1.json.changes.some(c => c.key === 'arcano33_api' && c.value === '{"n":2}' && c.rev === 2));
  assert.deepEqual((await request('POST', '/api/kv/sync', { since: seq })).json.changes, []);

  const del = await request('PUT', '/api/kv/arcano33_api', { deleted: true, baseRev: 2 });
  assert.equal(del.json.deleted, true);
  const sync2 = await request('POST', '/api/kv/sync', { since: seq });
  assert.deepEqual(sync2.json.changes, [{ key: 'arcano33_api', value: null, rev: 3, deleted: true }]);
  assert.equal(await serverValue('arcano33_api'), null);

  // Seed inicial: los dispositivos ya no siembran el servidor con sus datos locales
  const first = await request('POST', '/api/kv/sync', { since: 0, deviceId: 'disp-api', local: { arcano33_api: 'local-viejo', arcano33_nueva_api: '"n"' } });
  assert.equal(first.status, 400);
  assert.equal(first.json.error, 'DEVICE_SEED_DISABLED');
  assert.equal(await serverValue('arcano33_nueva_api'), undefined);
  const db = await getDb();
  assert.equal(Number((await db.execute('SELECT COUNT(*) AS n FROM kv_device_copies')).rows[0].n), 0);
  const actions = (await db.execute("SELECT action FROM audit_log WHERE entity = 'kv' ORDER BY id")).rows.map(r => r.action);
  assert.deepEqual(actions, ['kv.set', 'kv.set', 'kv.delete']);
});

// ---------- navegador: dos dispositivos ----------

async function device(user, localData){
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const ok = await context.request.post(origin + '/api/auth/login', { data: { email: user.email, password: user.password } });
  assert.equal(ok.status(), 200);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  if (localData){
    await page.goto(origin + '/assets/css/a33-theme.css'); // mismo origen, sin a33-sync: datos "viejos" del dispositivo
    await page.evaluate(data => { for (const [k, v] of Object.entries(data)) localStorage.setItem(k, v); }, localData);
  }
  return { context, page, errors };
}

async function open(page, url){
  await page.goto(origin + url);
  await page.waitForSelector('[data-a33-cuenta-slot] .a33-cuenta-chip');
}

const get = (page, key) => page.evaluate(k => localStorage.getItem(k), key);
const settle = page => page.waitForFunction(() => window.A33Sync && A33Sync.status().pending.length === 0);

test('dos dispositivos: limpieza de la versión anterior, datos del servidor, escrituras simultáneas combinadas, borrados y reinicio local', async () => {
  // Datos del servidor (en producción: el seed inicial).
  const lotesA = JSON.stringify([{ id: 1, codigo: 'L-1' }]);
  for (const [key, value] of [['arcano33_lotes', lotesA], ['suite_a33_identity_v1', JSON.stringify({ nombre: 'Arcano 33' })], ['a33_catalog_tapas_v1', JSON.stringify([{ id: 't1' }])]]){
    assert.equal((await request('PUT', '/api/kv/' + key, { value, baseRev: 0 })).status, 200);
  }
  // A tenía datos de la versión anterior: se borran (salvo la apariencia) y no se suben.
  const A = await device(ANA, {
    arcano33_lotes: JSON.stringify([{ id: 7, codigo: 'L-viejo' }]),
    arcano33_solo_local_viejo: '"viejo"',
    a33_pedidos_draft_v1: 'borrador-local',
    suite_a33_appearance_preference: 'dark'
  });
  await open(A.page, '/configuracion/');
  assert.equal(await get(A.page, 'arcano33_lotes'), lotesA, 'gana el servidor');
  assert.equal(await get(A.page, 'arcano33_solo_local_viejo'), null, 'datos viejos borrados');
  assert.equal(await get(A.page, 'a33_pedidos_draft_v1'), null, 'borradores viejos borrados');
  assert.equal(await get(A.page, 'suite_a33_appearance_preference'), 'dark', 'la apariencia se conserva');
  assert.equal(await serverValue('arcano33_solo_local_viejo'), undefined, 'nada local se sube');
  assert.equal(await serverValue('arcano33_lotes'), lotesA);
  assert.equal(await serverValue('suite_a33_appearance_preference'), undefined, 'apariencia es del dispositivo');
  // La limpieza ocurre una sola vez: lo que se guarda después en este navegador se conserva.
  await A.page.evaluate(() => localStorage.setItem('suite_a33_appearance_preference', 'light'));
  await open(A.page, '/pos/');
  assert.equal(await get(A.page, 'suite_a33_appearance_preference'), 'light');
  assert.equal(await get(A.page, 'arcano33_lotes'), lotesA);

  const B = await device(LUIS, { arcano33_lotes: JSON.stringify([{ id: 9, codigo: 'L-9' }]), suite_a33_appearance_preference: 'light' });
  await open(B.page, '/pos/');
  assert.equal(await get(B.page, 'arcano33_lotes'), lotesA);
  assert.equal(await get(B.page, 'suite_a33_appearance_preference'), 'light');
  assert.equal(await get(B.page, 'suite_a33_identity_v1'), JSON.stringify({ nombre: 'Arcano 33' }));
  const db = await getDb();
  assert.equal(Number((await db.execute('SELECT COUNT(*) AS n FROM kv_device_copies')).rows[0].n), 0, 'ya no se guardan copias de dispositivos');

  // B agrega el lote 2; A (pantalla abierta, sin recargar) agrega el lote 3 → se combinan
  await B.page.evaluate(() => { const l = JSON.parse(localStorage.getItem('arcano33_lotes')); l.push({ id: 2, codigo: 'L-2' }); localStorage.setItem('arcano33_lotes', JSON.stringify(l)); });
  await settle(B.page);
  await A.page.evaluate(() => { const l = JSON.parse(localStorage.getItem('arcano33_lotes')); l.push({ id: 3, codigo: 'L-3' }); localStorage.setItem('arcano33_lotes', JSON.stringify(l)); });
  await settle(A.page);
  const ids = v => JSON.parse(v).map(x => x.id).sort();
  assert.deepEqual(ids(await serverValue('arcano33_lotes')), [1, 2, 3]);
  assert.deepEqual(ids(await get(A.page, 'arcano33_lotes')), [1, 2, 3]);
  await A.page.waitForSelector('#a33-sync-remoto'); // A ve el aviso de cambios de otro dispositivo

  // B recibe los cambios de A sin recargar (consulta periódica)
  await B.page.evaluate(() => A33Sync.poll());
  assert.deepEqual(ids(await get(B.page, 'arcano33_lotes')), [1, 2, 3]);
  await B.page.waitForSelector('#a33-sync-remoto');

  // Borrado en A llega a B
  await A.page.evaluate(() => localStorage.removeItem('a33_catalog_tapas_v1'));
  await settle(A.page);
  assert.equal(await serverValue('a33_catalog_tapas_v1'), null);
  await B.page.evaluate(() => A33Sync.poll());
  assert.equal(await get(B.page, 'a33_catalog_tapas_v1'), null);

  // Reinicio local (como el del portal): no toca el servidor; al recargar vuelve
  await B.page.evaluate(() => A33Sync.soloLocal(() => { localStorage.removeItem('arcano33_lotes'); localStorage.removeItem('a33_kv_seq_v1'); }));
  assert.deepEqual(ids(await serverValue('arcano33_lotes')), [1, 2, 3]);
  await open(B.page, '/pos/');
  assert.deepEqual(ids(await get(B.page, 'arcano33_lotes')), [1, 2, 3]);

  // Quién escribió queda registrado
  const writers = (await db.execute("SELECT DISTINCT u.name FROM audit_log a JOIN users u ON u.id = a.user_id WHERE a.entity = 'kv' AND a.record_id = 'arcano33_lotes'")).rows.map(r => r.name).sort();
  assert.deepEqual(writers, ['Ana E6', 'Luis E6']);

  assert.deepEqual(A.errors, []);
  assert.deepEqual(B.errors, []);
  await A.context.close();
  await B.context.close();
});

test('sin servidor la página se bloquea; las escrituras fallidas quedan pendientes y se reenvían', async () => {
  const C = await device(ANA);
  // Servidor de datos caído al abrir
  await C.page.route('**/api/kv/sync', route => route.abort('internetdisconnected'));
  await C.page.goto(origin + '/configuracion/');
  await C.page.waitForSelector('#a33-cuenta-aviso');
  assert.match(await C.page.textContent('#a33-cuenta-aviso'), /No se pudieron cargar los datos/);
  await C.page.unroute('**/api/kv/sync');

  await open(C.page, '/configuracion/');
  // Las escrituras fallan: quedan pendientes (también en localStorage) y se avisa
  await C.page.route('**/api/kv/arcano33_pendiente_e6', route => route.abort('internetdisconnected'));
  await C.page.evaluate(() => localStorage.setItem('arcano33_pendiente_e6', '"sin-red"'));
  await C.page.waitForSelector('#a33-sync-pendiente');
  assert.deepEqual(JSON.parse(await get(C.page, 'a33_kv_pendientes_v1')), { arcano33_pendiente_e6: 0 });
  assert.equal(await serverValue('arcano33_pendiente_e6'), undefined);

  // Al volver la red y recargar, se envían antes de cargar la página
  await C.page.unroute('**/api/kv/arcano33_pendiente_e6');
  await open(C.page, '/configuracion/');
  assert.equal(await serverValue('arcano33_pendiente_e6'), '"sin-red"');
  assert.deepEqual(JSON.parse(await get(C.page, 'a33_kv_pendientes_v1')), {});
  await C.context.close();
});
