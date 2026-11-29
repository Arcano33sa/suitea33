'use strict';
// Contexto desechable y localhost aleatorio: no utiliza datos del usuario.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const os = require('node:os');
let playwright;
try { playwright = require('playwright'); }
catch (_) { playwright = require(path.join(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')); }
const root = path.resolve(__dirname, '..');
const types = { '.html':'text/html', '.js':'text/javascript', '.css':'text/css', '.json':'application/json', '.webmanifest':'application/manifest+json', '.png':'image/png' };
const server = http.createServer((req, res) => {
  const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  const file = path.resolve(root, '.' + pathname + (pathname.endsWith('/') ? 'index.html' : ''));
  if (!file.startsWith(root + path.sep)) { res.writeHead(403); res.end(); return; }
  fs.readFile(file, (error, data) => {
    res.writeHead(error ? 404 : 200, { 'Content-Type':types[path.extname(file)] || 'application/octet-stream', 'Cache-Control':'no-store' });
    res.end(error ? '' : data);
  });
});

let browser;
(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  browser = await playwright.chromium.launch({headless:true, ...(fs.existsSync(chrome) ? {executablePath:chrome} : {})});
  const context = await browser.newContext({viewport:{width:820,height:1180}, serviceWorkers:'block'});
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const hidden = async () => assert.equal(await page.locator('#receta-contenido').isVisible(), false);
  const open = async value => {
    await page.locator('#receta-toggle').click();
    await page.locator('#receta-pin').fill(value);
    await page.locator('#receta-pin-aceptar').click();
    await page.waitForFunction(() => !document.getElementById('receta-pin-dialog').open || document.getElementById('receta-pin-error').textContent);
  };
  await page.goto(origin + '/calculadora/');
  await hidden();
  await page.evaluate(() => localStorage.setItem('a33_recetas_test_sentinel', 'conservar'));
  await page.locator('#receta-toggle').click();
  await page.locator('#receta-pin').fill('012345');
  await page.locator('#receta-pin-confirmar').fill('999999');
  await page.locator('#receta-pin-aceptar').click();
  await page.getByText('Los PIN nuevos no coinciden.', {exact:true}).waitFor();
  await hidden();
  assert.equal(await page.evaluate(() => localStorage.getItem('a33_recetas_candado_v1')), null);
  await page.locator('#receta-pin-confirmar').fill('012345');
  await page.locator('#receta-pin-aceptar').click();
  await page.locator('#receta-contenido').waitFor({state:'visible'});
  const stored = await page.evaluate(() => localStorage.getItem('a33_recetas_candado_v1'));
  assert.equal(stored.includes('012345'), false);
  await page.locator('#receta-toggle').click();
  await hidden();
  await open('999999');
  await page.getByText('PIN incorrecto.', {exact:true}).waitFor();
  await hidden();
  await page.locator('#receta-pin-cancelar').click();
  await open('012345');
  await page.locator('#receta-contenido').waitFor({state:'visible'});
  await page.goto(origin + '/calculadora_temporal/');
  await hidden();
  await open('012345');
  await page.locator('#receta-contenido').waitFor({state:'visible'});
  await page.locator('#receta-cambiar-pin').click();
  await page.locator('#receta-pin').fill('012345');
  await page.locator('#receta-pin-nuevo').fill('654321');
  await page.locator('#receta-pin-confirmar').fill('654321');
  await page.locator('#receta-pin-aceptar').click();
  await page.locator('#receta-pin-dialog').waitFor({state:'hidden'});
  await page.reload();
  await hidden();
  await open('012345');
  await page.getByText('PIN incorrecto.', {exact:true}).waitFor();
  await page.locator('#receta-pin-cancelar').click();
  await open('654321');
  await page.locator('#receta-contenido').waitFor({state:'visible'});
  await page.goto(origin + '/calculadora/');
  await hidden();
  await open('654321');
  await page.locator('#receta-contenido').waitFor({state:'visible'});
  await page.goto(origin + '/calculadora_temporal/');
  await page.goBack();
  await hidden();
  await open('654321');
  await page.locator('#receta-contenido').waitFor({state:'visible'});
  // Ejercita la salida de página y el retorno conservando el DOM.
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', {persisted:true})));
  await hidden();
  await open('654321');
  await page.locator('#receta-contenido').waitFor({state:'visible'});
  const other = await context.newPage();
  await other.goto(origin + '/calculadora_temporal/');
  await other.evaluate(() => localStorage.setItem('a33_recetas_candado_v1', localStorage.getItem('a33_recetas_candado_v1')));
  // Un PIN alterado en otra pestaña debe bloquear la vista abierta.
  await other.evaluate(() => { const d=JSON.parse(localStorage.getItem('a33_recetas_candado_v1')); d.salt='a'.repeat(32); localStorage.setItem('a33_recetas_candado_v1', JSON.stringify(d)); });
  await page.locator('#receta-contenido').waitFor({state:'hidden'});
  assert.equal(await page.evaluate(() => localStorage.getItem('a33_recetas_test_sentinel')), 'conservar');
  assert.deepEqual(errors, []);
  console.log('PASS: configuración, confirmación, PIN incorrecto, PIN compartido, cambio, recarga, navegación/retorno, pagehide y cambio en otra pestaña.');
})().catch(error => { console.error(error); process.exitCode=1; }).finally(async () => { if(browser) await browser.close(); server.close(); });
