'use strict';
/*
  Refactor SQLite — Etapa 3C: login en todas las páginas y Service Workers retirados.
  Ejecutar: node --test tests/backend/etapa3c-sin-sw.test.cjs
  Estático (todas las páginas/sw.js del repo) + servidor local + Chrome headless desechable.
*/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFileSync } = require('node:child_process');

let playwright;
try{ playwright = require('playwright'); }
catch(_){ playwright = require(path.join(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')); }

const ROOT = path.resolve(__dirname, '..', '..');
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'a33-e3c-'));
process.env.SUITE_DB_URL = 'file:' + path.join(TMP_DIR, 'e3c.db');
process.env.SUITE_SESSION_SECRET = 'secreto-de-prueba-e3c-'.padEnd(48, 'x');
delete process.env.VERCEL;

const { getDb, closeDb } = require('../../api/_lib/db');
const { createUser } = require('../../api/_lib/users');
const gate = require('../../api/_lib/gate');
const { createDevServer } = require('../../scripts/dev-server');
const { isRetiredSw } = require('../publication-contract.cjs');

const ADMIN = { name: 'Admin 3C', email: 'admin3c@arcano33.app', password: 'clave-admin-e3c' };
const CUENTA_TAG = '<script src="/assets/js/a33-cuenta.js?v=4.20.98&r=2" data-a33-cuenta="requerida"></script>';

let server;
let origin;
let browser;

function gitFiles(pattern){
  const tracked = execFileSync('git', ['ls-files', pattern], { cwd: ROOT, encoding: 'utf8' }).split('\n');
  const untracked = execFileSync('git', ['ls-files', '--others', '--exclude-standard', pattern], { cwd: ROOT, encoding: 'utf8' }).split('\n');
  return Array.from(new Set(tracked.concat(untracked).filter(Boolean))).sort();
}

function rawGet(pathname, headers = {}){
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: server.address().port, path: pathname, headers }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', c => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }).on('error', reject);
  });
}

test.before(async () => {
  server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = 'http://127.0.0.1:' + server.address().port;
  const db = await getDb();
  await createUser(db, ADMIN);
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  browser = await playwright.chromium.launch({ headless: true, ...(fs.existsSync(chrome) ? { executablePath: chrome } : {}) });
});

test.after(async () => {
  if (browser) await browser.close();
  server.close();
  await closeDb();
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
});

// ---------- Estático ----------

test('todas las páginas (menos /entrar/) exigen sesión con a33-cuenta.js en el <head>', () => {
  const pages = gitFiles('*.html').filter(p => !p.startsWith('entrar/') && !p.startsWith('tests/'));
  assert.ok(pages.length >= 50, 'páginas revisadas: ' + pages.length);
  for (const p of pages){
    const html = fs.readFileSync(path.join(ROOT, p), 'utf8');
    assert.equal(html.split(CUENTA_TAG).length - 1, 1, p + ': debe cargar a33-cuenta.js exactamente una vez');
    const head = html.slice(0, html.search(/<\/head>/i));
    assert.ok(head.includes(CUENTA_TAG), p + ': a33-cuenta.js debe ir en el <head>');
  }
});

test('todos los sw.js son el Service Worker de retiro y ningún módulo registra uno', () => {
  const sws = gitFiles('*sw.js').filter(p => path.basename(p) === 'sw.js');
  assert.ok(sws.length >= 20, 'sw.js encontrados: ' + sws.length);
  for (const p of sws){
    assert.ok(isRetiredSw(fs.readFileSync(path.join(ROOT, p), 'utf8')), p + ' no es el SW de retiro');
  }
  const sources = gitFiles('*.js').concat(gitFiles('*.html'))
    .filter(p => !p.startsWith('tests/') && !p.startsWith('node_modules/') && path.basename(p) !== 'sw.js');
  const offenders = sources.filter(p => /serviceWorker\s*\.\s*register\s*\(/.test(fs.readFileSync(path.join(ROOT, p), 'utf8')));
  assert.deepEqual(offenders, [], 'nadie debe registrar Service Workers');
});

test('Configuración: el apartado PWA ahora es "Versión" (sin buscar/instalar actualizaciones)', () => {
  for (const pre of ['', 'pruebas/']){
    const html = fs.readFileSync(path.join(ROOT, pre + 'configuracion/index.html'), 'utf8');
    assert.match(html, /<span class="cfg-tab-title">Versión<\/span>/);
    assert.ok(html.includes('id="cfg-version-reload"'));
    assert.ok(!html.includes('cfg-pwa-check') && !html.includes('cfg-pwa-apply'), pre + ': botones PWA retirados');
    const js = fs.readFileSync(path.join(ROOT, pre + 'configuracion/script.js'), 'utf8');
    assert.ok(!/getRegistrations|skipWaiting|controllerchange/.test(js), pre + ': sin lógica de Service Worker');
  }
});

// ---------- Servidor ----------

test('gate: los sw.js de retiro son públicos; el resto sigue exigiendo sesión', async () => {
  for (const p of ['/pos/sw.js', '/centro_mando/sw.js', '/pruebas/pos/sw.js']){
    assert.equal(gate.decide({ pathname: p }).action, 'allow', p);
    const r = await rawGet(p);
    assert.equal(r.status, 200, p);
    assert.ok(isRetiredSw(r.body), p + ' sirve el SW de retiro');
  }
  for (const p of ['/pos/app.js', '/pos/sw.json', '/pos/x/sw.js', '/sw.js', '/pos/../pos/app.js']){
    assert.notEqual(gate.decide({ pathname: p }).action, 'allow', p);
  }
  assert.equal((await rawGet('/pos/app.js')).status, 401);
});

// ---------- Navegador ----------

async function loggedContext(options = {}){
  const context = await browser.newContext({ viewport: { width: 1024, height: 900 }, ...options });
  const res = await context.request.post(origin + '/api/auth/login', { data: { email: ADMIN.email, password: ADMIN.password } });
  assert.equal(res.status(), 200);
  return context;
}

test('módulos: el usuario aparece en la barra de módulos y la página se muestra', async () => {
  const context = await loggedContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  // (pruebas/pos/ tiene un error JS previo ajeno a esta etapa: canManageProtectedClosuresPOS no existe en HEAD)
  for (const p of ['/pos/', '/finanzas/', '/pruebas/inventario/']){
    await page.goto(origin + p);
    await page.waitForSelector('[data-a33-cuenta-slot] .a33-cuenta-chip');
    assert.match(await page.textContent('[data-a33-cuenta-slot]'), /Admin 3C/, p);
    assert.equal(await page.evaluate(() => getComputedStyle(document.body).visibility), 'visible', p);
    assert.equal(await page.locator('[data-a33-cuenta-slot]').count(), 1, p + ': un solo espacio de usuario');
  }
  await page.goto(origin + '/pos/');
  await page.waitForSelector('.a33-module-controls .a33-module-account .a33-cuenta-chip');

  // Sin barra de módulos: se agrega al encabezado
  await page.goto(origin + '/venta_temporal/');
  await page.waitForSelector('.a33-header [data-a33-cuenta-slot] .a33-cuenta-chip');
  assert.deepEqual(errors, [], 'sin errores JS');
  await context.close();
});

test('Configuración > Versión muestra la versión y recarga', async () => {
  const context = await loggedContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  await page.goto(origin + '/configuracion/');
  await page.waitForSelector('[data-a33-cuenta-slot] .a33-cuenta-chip');
  await page.click('#cfg-tab-pwa');
  await page.waitForSelector('#cfg-panel-pwa:not([hidden])');
  assert.equal(await page.textContent('#cfg-version-label'), 'v4.20.98 r6');
  assert.match(await page.textContent('#cfg-version-loaded'), /^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}$/);
  await Promise.all([page.waitForEvent('load'), page.click('#cfg-version-reload')]);
  await context.close();
});

test('un Service Worker viejo se reemplaza por el de retiro: borra cachés a33 y se desregistra', async () => {
  const context = await loggedContext({ serviceWorkers: 'allow' });
  const page = await context.newPage();
  await page.goto(origin + '/pos/');
  await page.waitForSelector('[data-a33-cuenta-slot] .a33-cuenta-chip');

  // Simula lo que deja una versión anterior: cachés de la Suite + SW registrado en /pos/.
  await page.evaluate(async () => {
    await (await caches.open('a33-v4.20.98-pos-r8-m64')).put('/pos/vieja', new Response('vieja'));
    await caches.open('arcano33-vieja');
    await caches.open('otra-app');
    await navigator.serviceWorker.register('./sw.js?v=4.20.98&r=8');
  });
  await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistrations()).length === 0, null, { timeout: 15000 });
  const keys = await page.evaluate(() => caches.keys());
  assert.ok(!keys.includes('a33-v4.20.98-pos-r8-m64') && !keys.includes('arcano33-vieja'), 'cachés de la Suite borradas: ' + keys);
  assert.ok(keys.includes('otra-app'), 'no toca cachés ajenas');

  // localStorage intacto
  await page.evaluate(() => localStorage.setItem('arcano33_prueba_e3c', '1'));

  // Y a33-cuenta.js limpia en cada carga aunque el SW no llegue a activarse.
  await page.evaluate(async () => { await caches.open('a33-residuo'); });
  await page.reload();
  await page.waitForSelector('[data-a33-cuenta-slot] .a33-cuenta-chip');
  await page.waitForFunction(async () => !(await caches.keys()).includes('a33-residuo'));
  assert.equal(await page.evaluate(() => localStorage.getItem('arcano33_prueba_e3c')), '1');
  await context.close();
});

test('sin sesión, un navegador con SW viejo igual puede descargar el SW de retiro', async () => {
  const context = await browser.newContext({ serviceWorkers: 'allow' });
  const res = await context.request.get(origin + '/inventario/sw.js?v=4.20.98&r=2');
  assert.equal(res.status(), 200);
  assert.ok(isRetiredSw(await res.text()));
  await context.close();
});
