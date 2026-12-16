'use strict';
// Navegador con contexto temporal y origen localhost aleatorio: nunca usa datos reales.
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const os = require('os');
let playwright;
try{ playwright = require('playwright'); }
catch(_){ playwright = require(path.join(os.homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')); }
const root = path.resolve(__dirname,'..');
const types={'.html':'text/html','.js':'text/javascript','.css':'text/css','.png':'image/png','.webmanifest':'application/manifest+json'};
const server=http.createServer((req,res)=>{
  const pathname=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
  const file=path.resolve(root,'.'+pathname+(pathname.endsWith('/')?'index.html':''));
  if(!file.startsWith(root+path.sep)){res.writeHead(403);res.end();return;}
  fs.readFile(file,(error,data)=>{if(error){res.writeHead(404);res.end();}else{res.writeHead(200,{'Content-Type':types[path.extname(file)]||'application/octet-stream','Cache-Control':'no-store'});res.end(data);}});
});
let browser;
(async()=>{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url=`http://127.0.0.1:${server.address().port}/pedidos/index.html`;
  const chrome='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  browser=await playwright.chromium.launch({headless:true,...(fs.existsSync(chrome)?{executablePath:chrome}:{})});
  const context=await browser.newContext({viewport:{width:1280,height:900},serviceWorkers:'block'});
  // Prueba local del formulario: sesión y sincronización remotas fuera de alcance.
  await context.route(/\/assets\/js\/a33-(cuenta|sync|sync-db)\.js(?:\?|$)/,route=>route.fulfill({contentType:'application/javascript',body:'/* Backend aislado en esta prueba. */'}));
  const page=await context.newPage();const errors=[];
  page.on('pageerror',error=>errors.push(error.message));

  let downloads=0;page.on('download',()=>downloads++);
  await page.goto(url);await page.waitForFunction(()=>pedFormDraftState.ready);
  await page.evaluate(()=>{
    const records=Array.from({length:35},(_,index)=>({
      id:'batch-'+index,codigo:'PR-20261220-'+String(index+1).padStart(3,'0'),
      customerName:(index<32?'Alpha':'Beta')+' '+index,fechaEntrega:index%2?'2026-12-20':'2026-12-25',
      prioridad:'normal',estado:['pendiente','en_preparacion','listo'][index%3],createdAt:1,updatedAt:1,
      items:[{productId:'p',productNameSnapshot:'Producto con acentos áéíóú y nombre largo '.repeat(5),cantidad:2}],
      avisosCalendario:[{diasAntes:7,hora:'09:00'},{diasAntes:2,hora:'14:30'},{diasAntes:0,hora:'08:15'}]
    }));
    records.push({...records[0],id:'delivered',estado:'entregado',customerName:'Alpha entregado'});
    records.push({...records[0],id:'cancelled',estado:'cancelado',customerName:'Alpha cancelado'});
    A33Storage.sharedSet('arcano33_pedidos_rapidos_v1',records,{source:'test'});
    setPedidoModePED('rapido');
  });
  const snapshot=()=>page.evaluate(()=>localStorage.getItem('arcano33_pedidos_rapidos_v1'));
  const initial=await snapshot();
  const button=page.locator('#quick-calendar-export');
  assert.equal(await button.getAttribute('aria-disabled'),'true');
  assert.equal(await page.locator('#quick-pending-list article').count(),30);
  assert.equal(await page.locator('#quick-pending-list input[type=checkbox]').count(),0);
  // La barra está entre el título y el buscador.
  assert.equal(await page.evaluate(()=>{
    const title=document.querySelector('.quick-order-list-card h2');
    const tools=$('quick-calendar-all').parentElement;
    return !!(title.compareDocumentPosition(tools)&Node.DOCUMENT_POSITION_FOLLOWING) && !!(tools.compareDocumentPosition($('quick-pending-search'))&Node.DOCUMENT_POSITION_FOLLOWING);
  }),true);
  async function exported(expectedIds){
    const before=await snapshot();
    const [download]=await Promise.all([page.waitForEvent('download'),button.click()]);
    assert.equal(await download.failure(),null);
    const raw=fs.readFileSync(await download.path(),'utf8');
    const content=raw.replace(/\r\n /g,'');
    assert.equal((content.match(/BEGIN:VCALENDAR/g)||[]).length,1);
    assert.equal((content.match(/BEGIN:VEVENT/g)||[]).length,expectedIds.length);
    assert.equal((content.match(/BEGIN:VALARM/g)||[]).length,expectedIds.length*3);
    assert.deepEqual([...content.matchAll(/^UID:([^@]+)@arcano33/gm)].map(match=>match[1]).sort(),expectedIds.slice().sort());
    assert.match(content,/DTSTART;VALUE=DATE:\d{8}\r\n/);
    assert.ok(content.includes('TRIGGER;VALUE=DATE-TIME:202612'));
    for(const line of raw.split('\r\n'))assert.ok(Buffer.byteLength(line)<=75);
    assert.ok(content.includes('acentos áéíóú'));
    assert.equal(await snapshot(),before,'Exportar no escribe pedidos');
    assert.equal(context.pages().length,1);
    return content;
  }
  await page.locator('#quick-calendar-all').click();
  assert.equal(await page.locator('#quick-calendar-count').innerText(),'35 seleccionados');
  await exported(Array.from({length:35},(_,i)=>'batch-'+i));
  assert.equal(await snapshot(),initial);
  await page.locator('#quick-pending-search').fill('Alpha');
  await page.waitForFunction(()=>$('quick-calendar-count').textContent==='32 seleccionados');
  await exported(Array.from({length:32},(_,i)=>'batch-'+i));
  await page.locator('#quick-pending-more').click();
  assert.equal(await page.locator('#quick-pending-list article').count(),32);
  await page.locator('#quick-calendar-selection').click();
  assert.equal(await page.locator('#quick-calendar-count').innerText(),'0 seleccionados');
  await page.locator('#quick-pending-list input[data-order-id="batch-0"]').check();
  await page.locator('#quick-pending-list input[data-order-id="batch-31"]').check();
  await exported(['batch-0','batch-31']);
  // Cambios externos: uno deja de estar pendiente y el otro cambia de fecha/avisos.
  await page.evaluate(()=>{
    const records=loadQuickOrdersPED();
    records.find(r=>r.id==='batch-0').estado='entregado';
    records.find(r=>r.id==='batch-31').fechaEntrega='2027-01-01';
    saveQuickOrdersPED(records,['batch-0','batch-31']);
  });
  const changed=await exported(['batch-31']);
  assert.ok(changed.includes('DTSTART;VALUE=DATE:20270101'));
  assert.ok(changed.includes('TRIGGER;VALUE=DATE-TIME:20261225T150000Z'));
  // El filtro vigente se respeta aunque todavía no haya corrido el debounce.
  await page.evaluate(()=>{$('quick-pending-search').value='Beta';});
  const countBefore=downloads;
  await button.click();
  assert.equal(downloads,countBefore);
  assert.equal(await page.locator('#quick-calendar-count').innerText(),'0 seleccionados');
  await page.evaluate(()=>renderQuickOrdersPED());
  await page.locator('#quick-calendar-all').click();
  assert.equal(await page.locator('#quick-calendar-count').innerText(),'3 seleccionados');
  await exported(['batch-32','batch-33','batch-34']);
  // Un pedido inválido bloquea el archivo entero, sin exportación parcial.
  await page.evaluate(()=>{
    const records=loadQuickOrdersPED();records.find(r=>r.id==='batch-32').fechaEntrega='2026-02-31';
    saveQuickOrdersPED(records,['batch-32']);
  });
  const beforeInvalid=downloads;
  await button.click();
  assert.equal(downloads,beforeInvalid);
  assert.equal(await page.getByText('No se pudo exportar la selección. Revisá las fechas y los avisos de los pedidos.',{exact:true}).isVisible(),true);
  await page.locator('#quick-calendar-selection').click();
  assert.equal(await button.getAttribute('aria-disabled'),'true');
  await page.locator('#quick-pending-search').fill('Sin coincidencias');
  await page.waitForFunction(()=>!$('quick-pending-list').querySelector('article'));
  await page.locator('#quick-calendar-all').click();
  assert.equal(await page.locator('#quick-calendar-count').innerText(),'0 seleccionados');
  for(const width of [375,820]){
    await page.setViewportSize({width,height:1000});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    assert.equal(await page.locator('#quick-calendar-all').isVisible(),true);
    assert.equal(await button.isVisible(),true);
  }
  await page.reload();await page.waitForFunction(()=>pedFormDraftState.ready);
  assert.equal(await page.evaluate(()=>quickCalendarSelectedPED.size),0,'Selección no persistente');
  assert.equal(await page.evaluate(()=>{
    const order=loadQuickOrdersPED()[0];
    return createQuickOrdersICSPED([])===null && createQuickOrdersICSPED([order,order])===null;
  }),true);
  assert.deepEqual(errors,[]);
  console.log('PASS calendario conjunto E2: todos con filtro/paginación, selección manual, un ICS con avisos y UTF-8, cambios vigentes, bloqueo inválidos, sin escrituras al exportar, móvil/tablet y sin errores JS.');
})().catch(err=>{console.error(err);process.exitCode=1;}).finally(async()=>{if(browser)await browser.close();server.close();});
