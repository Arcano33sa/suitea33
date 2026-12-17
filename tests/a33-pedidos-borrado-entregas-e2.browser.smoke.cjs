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

  const list=()=>page.evaluate(()=>loadQuickOrdersPED());
  const before=await list();
  const bulk=page.locator('#quick-calendar-delete');
  assert.equal(await bulk.isDisabled(),true);
  assert.equal(await bulk.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(185, 28, 28)');
  assert.equal(await page.locator('#quick-pending-list .quick-delete-btn').count(),30);
  async function confirmClick(locator,accept,count){
    const handled=new Promise(resolve=>page.once('dialog',async dialog=>{
      assert.match(dialog.message(),/Borrar definitivamente/);
      if(count>1)assert.ok(dialog.message().includes(`${count} entregas`));
      if(accept)await dialog.accept();else await dialog.dismiss();resolve();
    }));
    await locator.click();await handled;
  }
  await page.locator('#quick-calendar-selection').click();
  await page.locator('[data-order-id="batch-1"]').check();
  await page.locator('[data-order-id="batch-3"]').check();
  await confirmClick(bulk,false,2);
  assert.deepEqual(await list(),before,'Cancelar no modifica pedidos');
  await confirmClick(bulk,true,2);
  assert.equal((await list()).length,35);
  assert.equal((await list()).some(order=>['batch-1','batch-3'].includes(order.id)),false);
  assert.equal(await bulk.isDisabled(),true);
  // Borrado individual: confirmar y cancelar.
  const individual=page.locator('#quick-pending-list article').filter({has:page.locator('[data-order-id="batch-5"]')}).getByRole('button',{name:'Borrar',exact:true});
  const beforeSingle=await list();
  await confirmClick(individual,false,1);assert.deepEqual(await list(),beforeSingle);
  await confirmClick(individual,true,1);assert.equal((await list()).some(order=>order.id==='batch-5'),false);
  // Todos respeta la búsqueda e incluye resultados más allá de la página inicial.
  await page.locator('#quick-pending-search').fill('Alpha');
  await page.waitForFunction(()=>$('quick-pending-list').querySelectorAll('article').length===29);
  await page.locator('#quick-calendar-all').click();
  assert.equal(await page.locator('#quick-calendar-count').innerText(),'29 seleccionados');
  await confirmClick(bulk,true,29);
  assert.deepEqual((await list()).map(order=>order.id).sort(),['batch-32','batch-33','batch-34','cancelled','delivered']);
  const historyBefore=(await list()).filter(order=>['cancelled','delivered'].includes(order.id));
  // Cambio durante confirmación: no eliminar registros modificados ni parcialmente.
  await page.locator('#quick-pending-search').fill('Beta');
  await page.waitForFunction(()=>$('quick-calendar-count').textContent==='3 seleccionados');
  await page.evaluate(()=>{
    window.realConfirm=window.confirm;
    window.confirm=()=>{const records=loadQuickOrdersPED();records.find(order=>order.id==='batch-32').updatedAt=999;saveQuickOrdersPED(records,['batch-32']);return true;};
  });
  await bulk.click();
  assert.equal((await list()).length,5);
  assert.equal(await page.getByText('Una entrega cambió durante la confirmación. No se borró ninguna; revisá la lista e intentá de nuevo.',{exact:true}).isVisible(),true);
  await page.evaluate(()=>{window.confirm=window.realConfirm;});
  // Fallo de almacenamiento: conservar datos y selección.
  await page.evaluate(()=>{window.realSave=saveQuickOrdersPED;saveQuickOrdersPED=()=>({ok:false,message:'Fallo de prueba al borrar'});});
  const beforeFailure=await list();
  await confirmClick(bulk,true,3);
  assert.deepEqual(await list(),beforeFailure);
  assert.equal(await bulk.isDisabled(),false);
  await page.evaluate(()=>{saveQuickOrdersPED=window.realSave;});
  // Entregado conserva su flujo al histórico y se quita de pendientes.
  const delivered=page.locator('#quick-pending-list article').first().getByRole('button',{name:'Entregado',exact:true});
  page.once('dialog',dialog=>dialog.accept());await delivered.click();
  assert.equal(await page.locator('#quick-pending-list article').count(),2);
  assert.equal((await list()).filter(order=>order.estado==='entregado').length,2);
  await confirmClick(bulk,true,2);
  assert.equal((await list()).length,3);
  assert.deepEqual((await list()).filter(order=>['cancelled','delivered'].includes(order.id)),historyBefore);
  assert.equal(await bulk.isDisabled(),true);
  // Restaurar solo fixtures de este origen temporal para comprobar 35 y paginación.
  await page.evaluate(records=>{saveQuickOrdersPED(records,records.map(order=>order.id));$('quick-pending-search').value='';quickCalendarModePED='';renderQuickOrdersPED();},before);
  await page.locator('#quick-calendar-all').click();
  await confirmClick(bulk,true,35);
  assert.equal((await list()).length,2);
  for(const width of [375,820]){
    await page.setViewportSize({width,height:1000});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    assert.equal(await bulk.isVisible(),true);
  }
  assert.equal(downloads,0);
  assert.deepEqual(errors,[]);
  console.log('PASS borrado E2: confirmación/cancelación individual y múltiple, filtro, Todos con paginación, selección, histórico intacto, Entregado, conflicto, fallo de guardado, móvil/tablet y sin errores JS.');
})().catch(err=>{console.error(err);process.exitCode=1;}).finally(async()=>{if(browser)await browser.close();server.close();});
