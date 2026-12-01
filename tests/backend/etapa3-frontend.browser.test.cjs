'use strict';
/*
  Refactor SQLite — Etapa 3: login y Configuración > Usuarios en el navegador.
  Ejecutar: node --test tests/backend/etapa3-frontend.browser.test.cjs
  Servidor local + base SQLite temporal + Chrome headless (contexto desechable).
*/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let playwright;
try{ playwright = require('playwright'); }
catch(_){ playwright = require(path.join(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')); }

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'a33-frontend-e3-'));
process.env.SUITE_DB_URL = 'file:' + path.join(TMP_DIR, 'e3.db');
process.env.SUITE_SESSION_SECRET = 'secreto-de-prueba-e3-'.padEnd(48, 'x');
delete process.env.VERCEL;

const { getDb, closeDb } = require('../../api/_lib/db');
const { createUser } = require('../../api/_lib/users');
const { createDevServer } = require('../../scripts/dev-server');

const ADMIN = { name: 'Admin Prueba', email: 'admin@arcano33.app', password: 'clave-admin-e3' };

let server;
let origin;
let browser;

test.before(async () => {
  server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = 'http://127.0.0.1:' + server.address().port;
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  browser = await playwright.chromium.launch({ headless: true, ...(fs.existsSync(chrome) ? { executablePath: chrome } : {}) });
});

test.after(async () => {
  if (browser) await browser.close();
  server.close();
  await closeDb();
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
});

async function newPage(){
  const context = await browser.newContext({ viewport: { width: 820, height: 1180 }, serviceWorkers: 'block' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  return { context, page, errors };
}

async function login(page, email, password){
  await page.fill('#entrar-email', email);
  await page.fill('#entrar-password', password);
  await page.click('#entrar-submit');
}

test('sin usuarios: la portada redirige a /entrar/ y avisa cómo crear el primero', async () => {
  const { context, page } = await newPage();
  await page.goto(origin + '/');
  await page.waitForURL(/\/entrar\/\?next=%2F$/);
  await page.waitForFunction(() => /npm run user:create/.test(document.getElementById('entrar-msg').textContent));
  await context.close();
});

test('login, portada, Configuración > Usuarios y cierre de sesión', async () => {
  const db = await getDb();
  await createUser(db, ADMIN);

  const { context, page, errors } = await newPage();

  // Portada protegida → entrar
  await page.goto(origin + '/');
  await page.waitForURL(/\/entrar\//);

  // Credenciales incorrectas
  await login(page, ADMIN.email, 'incorrecta-123');
  await page.waitForFunction(() => /incorrectos/.test(document.getElementById('entrar-msg').textContent));
  assert.equal(await page.inputValue('#entrar-password'), '');

  // Correctas → vuelve a la portada, visible, con el usuario en el encabezado
  await login(page, ADMIN.email, ADMIN.password);
  await page.waitForURL(origin + '/');
  await page.waitForSelector('[data-a33-cuenta-slot] .a33-cuenta-chip');
  assert.match(await page.textContent('[data-a33-cuenta-slot]'), /Admin Prueba/);
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).visibility), 'visible');
  const cookies = await context.cookies();
  const sid = cookies.find(c => c.name === 'a33_sid');
  assert.ok(sid && sid.httpOnly, 'cookie httpOnly');
  assert.equal(await page.evaluate(() => document.cookie.includes('a33_sid')), false);

  // Ninguna clave nueva en localStorage/sessionStorage relacionada con la sesión
  const storageKeys = await page.evaluate(() => Object.keys(localStorage).concat(Object.keys(sessionStorage)));
  assert.ok(!storageKeys.some(k => /cuenta|sid|session|auth|login/i.test(k)), 'sin claves de sesión en storage: ' + storageKeys.join(','));

  // Configuración > Usuarios
  await page.goto(origin + '/configuracion/');
  await page.waitForSelector('[data-a33-cuenta-slot] .a33-cuenta-chip');
  await page.click('#cfg-tab-users');
  await page.waitForSelector('#cfg-panel-users:not([hidden])');
  await page.waitForFunction(() => /Admin Prueba \(tú\)/.test(document.getElementById('cfg-users-list').textContent));
  const selfDeactivate = page.locator('#cfg-users-list .cfg-users-item', { hasText: '(tú)' }).getByRole('button', { name: 'Desactivar' });
  assert.equal(await selfDeactivate.isDisabled(), true, 'no puede desactivarse a sí mismo desde la UI');

  // Validación local
  await page.fill('#cfg-users-name', 'Ana');
  await page.fill('#cfg-users-email', 'ana@arcano33.app');
  await page.fill('#cfg-users-password', 'corta');
  await page.click('#cfg-users-save');
  await page.waitForFunction(() => /al menos 8/.test(document.getElementById('cfg-users-status').textContent));

  // Alta
  await page.fill('#cfg-users-password', 'clave-ana-e3');
  await page.click('#cfg-users-save');
  await page.waitForFunction(() => /Usuario creado/.test(document.getElementById('cfg-users-status').textContent));
  await page.waitForFunction(() => /ana@arcano33\.app/.test(document.getElementById('cfg-users-list').textContent));
  assert.match(await page.textContent('#cfg-users-count'), /2 activos · 2 total/);

  // Duplicado (mensaje del servidor)
  await page.fill('#cfg-users-name', 'Ana 2');
  await page.fill('#cfg-users-email', 'ANA@arcano33.app');
  await page.fill('#cfg-users-password', 'clave-ana-e3b');
  await page.click('#cfg-users-save');
  await page.waitForFunction(() => /Ya existe un usuario/.test(document.getElementById('cfg-users-status').textContent));
  await page.fill('#cfg-users-name', '');
  await page.fill('#cfg-users-email', '');
  await page.fill('#cfg-users-password', '');

  // Edición
  const anaItem = page.locator('#cfg-users-list .cfg-users-item', { hasText: 'ana@arcano33.app' });
  await anaItem.getByRole('button', { name: 'Editar' }).click();
  assert.equal(await page.inputValue('#cfg-users-name'), 'Ana');
  assert.equal(await page.isHidden('#cfg-users-cancel'), false);
  await page.fill('#cfg-users-name', 'Ana Pérez');
  await page.click('#cfg-users-save');
  await page.waitForFunction(() => /Cambios guardados/.test(document.getElementById('cfg-users-status').textContent));
  await page.waitForFunction(() => /Ana Pérez/.test(document.getElementById('cfg-users-list').textContent));

  // Desactivación con confirmación
  page.once('dialog', dialog => dialog.accept());
  await anaItem.getByRole('button', { name: 'Desactivar' }).click();
  await page.waitForFunction(() => /Usuario desactivado/.test(document.getElementById('cfg-users-status').textContent));
  await page.waitForFunction(() => {
    const item = Array.from(document.querySelectorAll('#cfg-users-list .cfg-users-item')).find(li => /ana@arcano33\.app/.test(li.textContent));
    return item && item.classList.contains('is-inactive') && /Inactivo/.test(item.textContent);
  });

  // La barra global del módulo vuelve a Configuración y los demás apartados siguen abriendo
  await page.click('.a33-context-back');
  await page.waitForSelector('#cfg-panel-users', { state: 'hidden' });
  await page.click('#cfg-tab-identity');
  await page.waitForSelector('#cfg-panel-identity:not([hidden])');

  // Cerrar sesión
  await page.click('[data-a33-cuenta-slot] button');
  await page.waitForURL(/\/entrar\/$/);
  await page.goto(origin + '/');
  await page.waitForURL(/\/entrar\/\?next=/);

  assert.deepEqual(errors, [], 'sin errores JS en página');
  await context.close();
});

test('next: vuelve a la página pedida y no permite redirecciones externas', async () => {
  const { context, page } = await newPage();
  await page.goto(origin + '/configuracion/');
  await page.waitForURL(/\/entrar\/\?next=%2Fconfiguracion%2F$/);
  await login(page, ADMIN.email, ADMIN.password);
  await page.waitForURL(origin + '/configuracion/');

  // Ya con sesión, /entrar/ redirige solo; con destino externo, va a la portada
  await page.goto(origin + '/entrar/?next=' + encodeURIComponent('//evil.example.com/x'));
  await page.waitForURL(origin + '/');
  await page.goto(origin + '/entrar/?next=' + encodeURIComponent('https://evil.example.com'));
  await page.waitForURL(origin + '/');
  await context.close();
});

test('sin conexión con la API (con sesión válida): aviso bloqueante con reintento', async () => {
  const { context, page } = await newPage();
  // Sesión válida para pasar el bloqueo del servidor; luego se corta solo la API.
  const ok = await context.request.post(origin + '/api/auth/login', { data: { email: ADMIN.email, password: ADMIN.password } });
  assert.equal(ok.status(), 200);
  let fail = true;
  await page.route('**/api/auth/me', route => (fail ? route.abort('internetdisconnected') : route.continue()));
  await page.goto(origin + '/');
  await page.waitForSelector('#a33-cuenta-aviso');
  assert.match(await page.textContent('#a33-cuenta-aviso'), /Sin conexión con el servidor/);
  assert.equal(page.url(), origin + '/', 'no redirige a entrar si el servidor no responde');

  fail = false;
  await page.click('#a33-cuenta-aviso button');
  await page.waitForSelector('[data-a33-cuenta-slot] .a33-cuenta-chip'); // la API vuelve: sesión confirmada
  assert.equal(await page.isVisible('#a33-cuenta-aviso'), false);
  await context.close();
});
