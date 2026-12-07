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
  const target = () => page.url().includes('/catalogos/') ? 'catalogos' : 'receta';
  const hidden = async () => assert.equal(await page.locator('#' + target() + '-contenido').isVisible(), false);
  const open = async value => {
    if (target() !== 'catalogos') await page.locator('#receta-toggle').click();
    await page.locator('#receta-pin').fill(value);
    await page.locator('#receta-pin-aceptar').click();
    await page.waitForFunction(() => !document.getElementById('receta-pin-dialog').open || document.getElementById('receta-pin-error').textContent);
  };
  await page.goto(origin + '/catalogos/?section=costos');
  await hidden();
  await page.evaluate(() => localStorage.setItem('a33_recetas_test_sentinel', 'conservar'));
  await page.locator('#receta-pin-dialog').waitFor({state:'visible'});
  assert.equal(await page.locator('#catalogos-cambiar-pin').isVisible(), false);
  assert.equal(await page.locator('#catalogos-toggle').isVisible(), false);
  assert.equal(await page.locator('#receta-pin').getAttribute('inputmode'), 'numeric');
  assert.equal(await page.locator('#receta-pin').evaluate(node => document.activeElement === node), true);
  await page.locator('#receta-pin').fill('012345');
  await page.locator('#receta-pin-confirmar').fill('999999');
  await page.locator('#receta-pin-aceptar').click();
  await page.getByText('Los PIN nuevos no coinciden.', {exact:true}).waitFor();
  await hidden();
  assert.equal(await page.evaluate(() => localStorage.getItem('a33_recetas_candado_v1')), null);
  await page.locator('#receta-pin-confirmar').fill('012345');
  await page.locator('#receta-pin-aceptar').click();
  await page.locator('#' + target() + '-contenido').waitFor({state:'visible'});
  const stored = await page.evaluate(() => localStorage.getItem('a33_recetas_candado_v1'));
  assert.equal(stored.includes('012345'), false);
  await page.locator('#' + target() + '-toggle').click();
  await hidden();
  await open('999999');
  await page.getByText('PIN incorrecto.', {exact:true}).waitFor();
  await hidden();
  await page.locator('#receta-pin-cancelar').click();
  await page.waitForURL(origin + '/index.html');
  await page.goto(origin + '/catalogos/');
  await open('012345');
  await page.locator('#' + target() + '-contenido').waitFor({state:'visible'});
  await page.goto(origin + '/calculadora_temporal/');
  await hidden();
  await open('012345');
  await page.locator('#' + target() + '-contenido').waitFor({state:'visible'});
  await page.goto(origin + '/catalogos/');
  await open('012345');
  assert.equal(await page.locator('#catalogos-toggle').isVisible(), true);
  await page.locator('#catalogos-cambiar-pin').click();
  await page.locator('#receta-pin-cancelar').click();
  assert.equal(await page.locator('#catalogos-contenido').isVisible(), true);
  await page.locator('#' + target() + '-cambiar-pin').click();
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
  await page.waitForURL(origin + '/index.html');
  await page.goto(origin + '/catalogos/');
  await open('654321');
  await page.locator('#' + target() + '-contenido').waitFor({state:'visible'});
  await page.goto(origin + '/calculadora/');
  await hidden();
  await open('654321');
  await page.locator('#' + target() + '-contenido').waitFor({state:'visible'});
  await page.goto(origin + '/calculadora_temporal/');
  await page.goBack();
  await hidden();
  await open('654321');
  await page.locator('#' + target() + '-contenido').waitFor({state:'visible'});
  // Ejercita la salida de página y el retorno conservando el DOM.
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', {persisted:true})));
  await hidden();
  await open('654321');
  await page.locator('#' + target() + '-contenido').waitFor({state:'visible'});

  // Exportación e importación reales a un contexto de navegador independiente.
  await page.goto(origin + '/configuracion/');
  await page.locator('#cfg-tab-backup').click();
  await page.locator('#cfg-export-backup').click();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', {name:'Descargar respaldo', exact:true}).click();
  const download = await downloadPromise;
  const json = fs.readFileSync(await download.path(), 'utf8');
  const backup = JSON.parse(json);
  const key = 'a33_recetas_candado_v1';
  assert.equal(backup.data.localStorage[key], await page.evaluate(k => localStorage.getItem(k), key));
  assert.equal(backup.data.localStorage[key].includes('654321'), false);
  const receiver = await browser.newContext({serviceWorkers:'block'});
  const imported = await receiver.newPage();
  imported.setDefaultTimeout(15000);
  imported.on('pageerror', e => errors.push(e.message));
  imported.on('dialog', d => d.accept());
  await imported.goto(origin + '/configuracion/');
  await imported.locator('#cfg-tab-backup').click();
  await imported.locator('#backup-file-input').setInputFiles({name:'pin-completo.json', mimeType:'application/json', buffer:Buffer.from(json)});
  await imported.getByRole('button', {name:'Importar y reemplazar', exact:true}).click();
  await imported.getByRole('button', {name:'Descargar respaldo previo', exact:true}).click();
  await imported.getByRole('button', {name:'Continuar importación', exact:true}).click();
  await imported.waitForFunction(() => /Importación|Importado/i.test(document.getElementById('backup-modal-title').textContent) && document.getElementById('backup-modal-title').textContent !== 'Importando...');
  assert.equal(await imported.evaluate(k => localStorage.getItem(k), key), backup.data.localStorage[key]);
  for (const module of ['catalogos','calculadora','calculadora_temporal']) {
    await imported.goto(origin + '/' + module + '/');
    const prefix = module === 'catalogos' ? 'catalogos' : 'receta';
    assert.equal(await imported.locator('#' + prefix + '-contenido').isVisible(), false);
    if (module !== 'catalogos') await imported.locator('#receta-toggle').click();
    await imported.locator('#receta-pin').fill('654321');
    await imported.locator('#receta-pin-aceptar').click();
    await imported.locator('#' + prefix + '-contenido').waitFor({state:'visible'});
    if (module === 'catalogos') {
      await imported.locator('#tab-costos').click();
      await imported.locator('#panel-costos').waitFor({state:'visible'});
      await imported.locator('#' + prefix + '-toggle').click();
      assert.equal(await imported.locator('#panel-costos').isVisible(), false);
    }
  }
  await imported.goto(origin + '/catalogos/#gastos');
  assert.equal(await imported.locator('#catalogos-contenido').isVisible(), false);
  await imported.locator('#receta-pin-dialog').waitFor({state:'visible'});
  await imported.locator('#receta-pin').fill('654321');
  await imported.locator('#receta-pin-aceptar').click();
  await imported.locator('#catalogos-contenido').waitFor({state:'visible'});
  await imported.evaluate(() => {
    Object.defineProperty(document, 'hidden', {configurable:true, value:true});
    document.dispatchEvent(new Event('visibilitychange'));
  });
  assert.equal(await imported.locator('#catalogos-contenido').isVisible(), false);
  await imported.evaluate(() => {
    Object.defineProperty(document, 'hidden', {configurable:true, value:false});
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await imported.locator('#receta-pin-dialog').waitFor({state:'visible'});
  assert.equal(await imported.locator('#catalogos-cambiar-pin').isVisible(), false);
  await imported.reload();
  await imported.evaluate(k => localStorage.setItem(k, '{invalid'), key);
  await imported.reload();
  await imported.locator('#receta-pin-dialog').waitFor({state:'visible'});
  assert.equal(await imported.locator('#receta-pin-aceptar').isDisabled(), true);
  assert.equal(await imported.locator('#catalogos-contenido').isVisible(), false);
  await receiver.close();

  await page.goto(origin + '/catalogos/');
  await open('654321');
  const other = await context.newPage();
  await other.goto(origin + '/calculadora_temporal/');
  await other.evaluate(() => localStorage.setItem('a33_recetas_candado_v1', localStorage.getItem('a33_recetas_candado_v1')));
  // Un PIN alterado en otra pestaña debe bloquear la vista abierta.
  await other.evaluate(() => { const d=JSON.parse(localStorage.getItem('a33_recetas_candado_v1')); d.salt='a'.repeat(32); localStorage.setItem('a33_recetas_candado_v1', JSON.stringify(d)); });
  await page.locator('#' + target() + '-contenido').waitFor({state:'hidden'});
  assert.equal(await page.evaluate(() => localStorage.getItem('a33_recetas_test_sentinel')), 'conservar');
  await page.locator('#receta-pin-dialog').waitFor({state:'visible'});
  await page.keyboard.press('Escape');
  await page.waitForURL(origin + '/index.html');
  assert.deepEqual(errors, []);
  console.log('PASS ingreso automático, foco numérico, controles tras desbloqueo, cancelar/Escape al menú, retorno visible y Catálogos + JSON entre dispositivos: configuración, confirmación, PIN incorrecto, PIN compartido, cambio, recarga, navegación/retorno, pagehide y cambio en otra pestaña.');
})().catch(error => { console.error(error); process.exitCode=1; }).finally(async () => { if(browser) await browser.close(); server.close(); });
