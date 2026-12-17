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
  await page.goto(url);
  await page.waitForFunction(()=>pedFormDraftState.ready);
  page.on('dialog',dialog=>dialog.accept());
  await page.evaluate(async()=>{
    const open=await new Promise((resolve,reject)=>{const r=indexedDB.open('a33-pos',2);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);r.onupgradeneeded=()=>{if(!r.result.objectStoreNames.contains('products'))r.result.createObjectStore('products',{keyPath:'id'});};});
    await new Promise((resolve,reject)=>{const tr=open.transaction('products','readwrite');tr.objectStore('products').put({id:9531,productId:'9531',name:'Producto E53',price:120,pos:true,isActive:true});tr.oncomplete=resolve;tr.onerror=()=>reject(tr.error);});open.close();
    A33Storage.sharedSet('a33_pos_customersCatalog',[{id:'c53',name:'Cliente E53',isActive:true}],{source:'test'});
    await refreshPedidosProductCatalog(true);renderCustomerSelect('');renderQuickCustomerSelectPED('','');
    setCustomerSelection({id:'c53',name:'Cliente E53'});
    $('clienteReferencia').value='Texto incompleto recuperable';$('clienteReferencia').dispatchEvent(new Event('input',{bubbles:true}));
    const p=PRESENTACIONES.find(p=>String(p.productId)==='9531');if(!p)throw Error('Producto fixture no encontrado');
    $(p.qtyId).value='3';$(p.qtyId).dispatchEvent(new Event('input',{bubbles:true}));
    ensureQuickHistoricalCustomerPED({customerId:'c53',customerName:'Cliente E53'});
    quickOrderItemsDraft=[{productId:'9531',productNameSnapshot:'Producto E53',cantidad:2,productSnapshot:{id:9531,name:'Producto E53',price:120}}];renderQuickProductLinesPED();
    $('quick-delivery-date').value='2026-10-12';$('quick-delivery-date').dispatchEvent(new Event('input',{bubbles:true}));
    document.querySelector('#quick-product-lines input').value='5';document.querySelector('#quick-product-lines input').dispatchEvent(new Event('input',{bubbles:true}));
  });

  const expected=[{diasAntes:10,hora:'08:00'},{diasAntes:5,hora:'08:00'},{diasAntes:0,hora:'08:00'}];
  async function writeAvisos(mode,values){
    await page.evaluate(({mode,values})=>{
      populatePedidoAvisosPED(mode,values);
      $(pedidoAvisoFieldsPED(mode)[0]).dispatchEvent(new Event('input',{bubbles:true}));
    },{mode,values});
  }
  for(const mode of ['completo','rapido'])assert.deepEqual(await page.evaluate(mode=>readPedidoAvisosPED(mode).data,mode),expected,'Predeterminados al abrir pedido nuevo');
  const drafts=await page.evaluate(()=>['completo','rapido'].map(mode=>capturePedidoFormDraftPED(mode)));
  const before=await page.evaluate(()=>[localStorage.getItem('arcano33_pedidos'),localStorage.getItem('arcano33_pedidos_rapidos_v1')]);
  await page.reload();await page.waitForFunction(()=>pedFormDraftState.ready);
  for(const draft of drafts){
    assert.equal(await page.evaluate(record=>restorePedidoFormDraftPED(record),draft),true);
    assert.deepEqual(await page.evaluate(mode=>readPedidoAvisosPED(mode).data,draft.mode),expected);
  }
  assert.deepEqual(await page.evaluate(()=>[localStorage.getItem('arcano33_pedidos'),localStorage.getItem('arcano33_pedidos_rapidos_v1')]),before,'Recuperar no registra pedidos');
  await page.evaluate(()=>{setPedidoModePED('completo');$('pedido-form').requestSubmit();});
  await page.waitForFunction(()=>loadPedidos().length===1 && !A33Saving.active);
  await page.evaluate(()=>{setPedidoModePED('rapido');$('quick-order-form').requestSubmit();});
  await page.waitForFunction(()=>loadQuickOrdersPED().length===1);
  await page.reload();await page.waitForFunction(()=>pedFormDraftState.ready);
  const saved=await page.evaluate(()=>[loadPedidos()[0],loadQuickOrdersPED()[0]]);
  for(const order of saved)assert.deepEqual(order.avisosCalendario,expected);
  // Recorrido integrado E2: guardar, recargar y descargar desde las tarjetas reales.
  for(const [mode,index,selector] of [['completo',0,'#pedidos-table a[aria-label="Calendario"]'],['rapido',1,'#quick-pending-list a']]){
    await page.evaluate(mode=>setPedidoModePED(mode),mode);
    const before=await page.evaluate(()=>[localStorage.getItem('arcano33_pedidos'),localStorage.getItem('arcano33_pedidos_rapidos_v1')]);
    const [download]=await Promise.all([page.waitForEvent('download'),page.locator(selector).first().click()]);
    assert.equal(await download.failure(),null);
    const content=fs.readFileSync(await download.path(),'utf8');
    assert.equal((content.match(/BEGIN:VALARM/g)||[]).length,3);
    for(const aviso of expected){
      const [hour,minute]=aviso.hora.split(':').map(Number);
      const time=new Date(new Date(saved[index].fechaEntrega+'T00:00:00Z').getTime()-aviso.diasAntes*86400000+(hour*60+minute+360)*60000);
      const stamp=time.toISOString().replace(/[-:]/g,'').split('.')[0]+'Z';
      assert.ok(content.includes('TRIGGER;VALUE=DATE-TIME:'+stamp));
    }
    assert.deepEqual(await page.evaluate(()=>[localStorage.getItem('arcano33_pedidos'),localStorage.getItem('arcano33_pedidos_rapidos_v1')]),before);
  }

  for(const [mode,index] of [['completo',0],['rapido',1]]){
    await page.evaluate(({mode,id})=>{setPedidoModePED(mode);if(mode==='completo')editPedido(id);else editQuickOrderPED(id);},{mode,id:saved[index].id});
    assert.deepEqual(await page.evaluate(mode=>readPedidoAvisosPED(mode).data,mode),expected);
    // Campo incompleto: borrador conserva el texto y el guardado no toca el pedido.
    const invalid=await page.evaluate(mode=>{
      const ids=pedidoAvisoFieldsPED(mode);$(ids[1]).value='';$(ids[1]).dispatchEvent(new Event('input',{bubbles:true}));
      return capturePedidoFormDraftPED(mode);
    },mode);
    assert.equal(await page.evaluate(record=>restorePedidoFormDraftPED(record),invalid),true);
    assert.equal(await page.evaluate(mode=>$(pedidoAvisoFieldsPED(mode)[1]).value,mode),'');
    await page.evaluate(mode=>$(mode==='completo'?'pedido-form':'quick-order-form').requestSubmit(),mode);
    await page.waitForFunction(()=>!A33Saving.active);
    assert.deepEqual(await page.evaluate(mode=>(mode==='completo'?loadPedidos():loadQuickOrdersPED())[0].avisosCalendario,mode),expected);
    assert.match(await page.evaluate(mode=>$(mode==='completo'?'archived-notice':'quick-form-notice').textContent,mode),/completá los días y la hora/);
    // Quitar un aviso, editar hora y conservar los demás datos del pedido.
    const changed=[{diasAntes:7,hora:'10:45'},expected[2]];
    await writeAvisos(mode,changed);
    await page.evaluate(mode=>$(mode==='completo'?'pedido-form':'quick-order-form').requestSubmit(),mode);
    await page.waitForFunction(({mode})=>!A33Saving.active && (mode==='completo'?loadPedidos():loadQuickOrdersPED())[0].avisosCalendario[0].hora==='10:45',{mode});
    const updated=await page.evaluate(mode=>(mode==='completo'?loadPedidos():loadQuickOrdersPED())[0],mode);
    assert.deepEqual(updated.avisosCalendario,changed);
    assert.equal(updated.id,saved[index].id);assert.equal(updated.codigo,saved[index].codigo);
    const stableItems=items=>items.map(item=>{
      const copy=JSON.parse(JSON.stringify(item));
      if(copy.productSnapshot)delete copy.productSnapshot.capturedAt;
      return copy;
    });
    assert.deepEqual(stableItems(updated.items),stableItems(saved[index].items));
    if(mode==='completo')assert.equal(updated.totalPagar,saved[index].totalPagar);
    // El formulario fue limpiado tras guardar: volver a abrir antes de quitar avisos.
    await page.evaluate(({mode,id})=>mode==='completo'?editPedido(id):editQuickOrderPED(id),{mode,id:saved[index].id});
    await writeAvisos(mode,[]);
    await page.evaluate(mode=>$(mode==='completo'?'pedido-form':'quick-order-form').requestSubmit(),mode);
    await page.waitForFunction(({mode})=>!A33Saving.active && (mode==='completo'?loadPedidos():loadQuickOrdersPED())[0].avisosCalendario.length===0,{mode});
    // Pedido y borrador históricos: ausencia del campo significa ningún aviso.
    await page.evaluate(({mode,order})=>{
      delete order.avisosCalendario;
      if(mode==='completo')populateForm(order);else editQuickOrderPED(order.id);
      if(mode==='rapido')populatePedidoAvisosPED(mode,order.avisosCalendario);
    },{mode,order:saved[index]});
    assert.deepEqual(await page.evaluate(mode=>readPedidoAvisosPED(mode).data,mode),[]);
    const oldDraft=JSON.parse(JSON.stringify(drafts[index]));
    for(const id of Object.keys(oldDraft.fields))if(id.includes('-aviso-'))delete oldDraft.fields[id];
    await writeAvisos(mode,expected);
    assert.equal(await page.evaluate(record=>restorePedidoFormDraftPED(record),oldDraft),true);
    assert.deepEqual(await page.evaluate(mode=>readPedidoAvisosPED(mode).data,mode),[]);
    await page.evaluate(mode=>mode==='completo'?clearForm({discard:true}):resetQuickOrderFormPED({discard:true}),mode);
    assert.deepEqual(await page.evaluate(mode=>readPedidoAvisosPED(mode).data,mode),expected,'Limpiar inicia un pedido nuevo con predeterminados');
  }
  // Contrato: no aceptar decimales, negativos, horas fuera de rango ni más de tres.
  for(const value of [[{diasAntes:-1,hora:'09:00'}],[{diasAntes:1.5,hora:'09:00'}],[{diasAntes:0,hora:'24:00'}],[{diasAntes:0,hora:'9:00'}],Array(4).fill(expected[0]),null]){
    assert.equal(await page.evaluate(value=>validatePedidoAvisosPED(value).ok,value),false);
  }
  assert.equal(await page.evaluate(()=>validatePedidoAvisosPED(undefined).ok),true);
  const ics=await page.evaluate(()=>[createICSEventFromPedido(loadPedidos()[0]),createQuickOrderICSPED(loadQuickOrdersPED()[0])]);
  for(const content of ics)assert.ok(!content.includes('VALARM'),'Sin avisos configurados no debe haber alarmas');
  for(const width of [375,820]){
    await page.setViewportSize({width,height:1000});
    for(const mode of ['completo','rapido']){
      await page.evaluate(mode=>setPedidoModePED(mode),mode);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,'Sin desborde horizontal');
      const control=page.locator(mode==='completo'?'#pedido-aviso-3-hora':'#quick-aviso-3-hora');
      assert.equal(await control.isVisible(),true,`${mode}: campo visible a ${width}px`);
    }
  }
  assert.deepEqual(errors,[]);
  console.log('PASS avisos E1: ambos pedidos, tres avisos, recarga, edición, borradores incompletos e históricos, validaciones, descarga integrada con tres avisos, móvil/tablet y sin errores JS.');
})().catch(err=>{console.error(err);process.exitCode=1;}).finally(async()=>{if(browser)await browser.close();server.close();});
