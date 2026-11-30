'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'pedidos/script.js'), 'utf8');

async function run(navigator){
  const links = [{}, {}], timers = [], revoked = [], blobs = [];
  const document = {
    getElementById(){ return null; }, querySelectorAll(){ return []; }, addEventListener(){},
    body:{ appendChild(){ throw Error("No debe crear enlaces intermedios"); } },
    createElement(){ throw Error("No debe simular un segundo clic"); }
  };
  const window = { document, addEventListener(){}, location:{ origin:'https://example.test' } };
  const context = vm.createContext({
    window, document, navigator, console, Blob, links,
    URL:{ createObjectURL(blob){ blobs.push(blob); return 'blob:test/' + blobs.length; }, revokeObjectURL(url){ revoked.push(url); } },
    setTimeout(fn, delay){ timers.push({fn, delay}); }, clearTimeout(){}
  });
  vm.runInContext(source, context);
  vm.runInContext(`
    const fixture = {id:'calendar-test', codigo:'PR-001', customerName:'Cliente de prueba',
      fechaEntrega:'2026-12-31', items:[{productId:'p1', productNameSnapshot:'Producto', cantidad:2}]};
    loadQuickOrdersPED = () => [fixture];
    loadPedidos = () => [fixture];
    exportQuickOrderCalendarPED(fixture.id, links[0]);
    exportPedidoToCalendar(fixture.id, links[1]);
  `, context);
  for (const [i, link] of links.entries()){
    assert.equal(link.href, 'blob:test/' + (i + 1));
    assert.equal(link.target, '_self', 'No debe abrir una ventana nueva con el blob');
    assert.ok(link.download.endsWith('.ics'));
    const content = await blobs[i].text();
    assert.ok(blobs[i].type.startsWith('text/calendar'));
    assert.ok(content.includes('BEGIN:VCALENDAR'));
    assert.ok(content.includes('METHOD:PUBLISH'));
    assert.ok(content.endsWith('END:VCALENDAR\r\n'));
    assert.ok(blobs[i].type.includes('method=publish'));
    assert.ok(content.includes('UID:calendar-test@arcano33'));
    assert.ok(content.includes('DTSTART;VALUE=DATE:20261231'));
    assert.ok(content.includes('DTEND;VALUE=DATE:20270101'));
    assert.ok(content.includes('Cliente de prueba'));
  }
  assert.deepEqual(revoked, [], 'El recurso debe seguir disponible al abrir la vista');
  assert.equal(timers.length, 2);
  for (const timer of timers){ assert.equal(timer.delay, 300000); timer.fn(); }
  assert.deepEqual(revoked, ['blob:test/1', 'blob:test/2']);
  vm.runInContext("exportPedidoToCalendar('inexistente'); exportQuickOrderCalendarPED('inexistente')", context);
  assert.equal(blobs.length, 2);
}

(async () => {
  await run({userAgent:'Mozilla/5.0 (iPad; CPU OS 27_2_1)', platform:'iPad', maxTouchPoints:5});
  await run({userAgent:'Mozilla/5.0 (Macintosh; Intel Mac OS X)', platform:'MacIntel', maxTouchPoints:5});
  await run({userAgent:'Mozilla/5.0 (Macintosh; Intel Mac OS X)', platform:'MacIntel', maxTouchPoints:0});
  await run({userAgent:'Mozilla/5.0 (Linux; Android)', platform:'Linux', maxTouchPoints:5});
  console.log('PASS calendario correctiva: ambos enlaces, sin ventana nueva ni clic simulado, METHOD:PUBLISH, fechas y vigencia. No valida la UI nativa de iPadOS.');
})().catch(error => { console.error(error); process.exitCode = 1; });
