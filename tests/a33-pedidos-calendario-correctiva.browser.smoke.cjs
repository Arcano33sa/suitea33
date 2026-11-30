'use strict';
// Chrome comprueba la activación nativa; no emula el importador de iPadOS.
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const os = require('os');
let playwright;
try { playwright = require('playwright'); }
catch (_) { playwright = require(path.join(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')); }
const root = path.resolve(__dirname, '..');
const server = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html');
  res.end('<!doctype html><meta charset="utf-8"><table id="pedidos-table"><tbody></tbody></table><div id="quick"></div>');
});
let browser;
(async () => {
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  browser = await playwright.chromium.launch({headless:true, executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  const context = await browser.newContext({acceptDownloads:true, serviceWorkers:'block'});
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://127.0.0.1:' + server.address().port);
  // Después de DOMContentLoaded: carga las funciones sin arrancar la aplicación.
  await page.addScriptTag({content:fs.readFileSync(path.join(root, 'pedidos/script.js'), 'utf8')});
  await page.evaluate(() => {
    const fixture = {id:'native-calendar', codigo:'PR-001', customerName:'Cliente á, prueba', fechaCreacion:'2026-11-30',
      fechaEntrega:'2026-12-31', estado:'pendiente', prioridad:'normal', items:[{productId:'p1', productNameSnapshot:'Producto', cantidad:2}]};
    window.fixtureBefore = JSON.stringify(fixture);
    loadPedidos = () => [fixture];
    loadQuickOrdersPED = () => [fixture];
    renderTable();
    document.getElementById('quick').appendChild(createQuickOrderCardPED(fixture, false));
    window.calendarClicks = [];
    document.addEventListener('click', event => {
      if (event.target.closest('a')) calendarClicks.push({trusted:event.isTrusted, prevented:event.defaultPrevented});
    });
    // Cualquier clic sintético debe fallar: Playwright acciona el enlace real.
    HTMLElement.prototype.click = () => { throw Error('Clic sintético no permitido'); };
  });
  for (const selector of ['#pedidos-table a[aria-label="Calendario"]', '#quick a']){
    const link = page.locator(selector);
    const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
    assert.equal(await download.failure(), null);
    assert.ok(download.suggestedFilename().endsWith('.ics'));
    const content = fs.readFileSync(await download.path(), 'utf8');
    assert.ok(content.includes('METHOD:PUBLISH'));
    assert.ok(content.includes('UID:native-calendar@arcano33'));
    assert.ok(content.includes('DTSTART;VALUE=DATE:20261231'));
    assert.ok(content.includes('DTEND;VALUE=DATE:20270101'));
    assert.ok(content.includes('Cliente á\\, prueba'));
    assert.ok(content.endsWith('END:VCALENDAR\r\n'));
    assert.equal(await link.getAttribute('target'), '_self');
    assert.equal(context.pages().length, 1, 'No debe abrir la ventana que quedó en blanco');
  }
  assert.deepEqual(await page.evaluate(() => calendarClicks), [{trusted:true, prevented:false}, {trusted:true, prevented:false}]);
  assert.equal(await page.evaluate(() => JSON.stringify(loadPedidos()[0]) === fixtureBefore), true);
  assert.deepEqual(errors, []);
  console.log('PASS Chrome correctiva: controles reales completo/rápido, clics nativos, dos ICS íntegros, sin ventanas adicionales ni cambios del pedido. Pendiente probar guardado en iPad.');
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  if (browser) await browser.close();
  await new Promise(resolve => server.close(resolve));
});
