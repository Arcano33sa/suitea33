'use strict';
// Perfil temporal y origen de prueba; no usa servidores, cuentas ni datos reales.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
let playwright;
try{playwright=require('playwright');}catch(_){playwright=require(path.join(os.homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}
const root=path.resolve(__dirname,'..'), origin='http://a33-e3.test';
const mime={'.html':'text/html','.js':'application/javascript','.css':'text/css','.json':'application/json','.webmanifest':'application/manifest+json','.png':'image/png','.svg':'image/svg+xml'};
(async()=>{
  const browser=await playwright.chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  try{
    const context=await browser.newContext({serviceWorkers:'block',timezoneId:'America/Managua'});
    await context.route('**/*',async route=>{
      const url=new URL(route.request().url());if(url.origin!==origin)return route.abort();
      const filename=path.resolve(root,'.'+decodeURIComponent(url.pathname)+(url.pathname.endsWith('/')?'index.html':''));
      if(!filename.startsWith(root+path.sep)||!fs.existsSync(filename)||!fs.statSync(filename).isFile())return route.fulfill({status:404,body:''});
      let body=fs.readFileSync(filename);
      // Únicamente el transporte/autenticación quedan fuera del escenario local aislado.
      if(path.extname(filename)==='.html')body=body.toString().replace(/<script[^>]*src="\/assets\/js\/a33-(?:cuenta|sync|sync-db)\.js[^"\n]*"[^>]*><\/script>/g,'');
      return route.fulfill({body,contentType:mime[path.extname(filename)]||'application/octet-stream'});
    });
    const page=await context.newPage(),errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.goto(origin+'/pos/');
    await page.waitForFunction(()=>document.querySelector('#credit-collection-dialog').dataset.bound==='1');
    await page.evaluate(async()=>{
      await put('products',{id:901,productId:'e3-g',name:'Galón prueba',capacityMl:3750,Letra:'G',letra:'G',active:true,manageStock:true});
      await put('products',{id:902,productId:'e3-d',name:'Djeba prueba',capacityMl:750,Letra:'D',letra:'D',active:true,manageStock:true});
      await put('events',{id:901,name:'Evento X',groupName:'Prueba'});
      await put('events',{id:902,name:'Evento Y',groupName:'Prueba'});
      const lot={id:'e3-lot',codigo:'E3-LOTE',status:'DISPONIBLE',createdAt:'2026-12-09T10:00:00Z',notas:'Conservar original',
        productosProducidos:[{productId:'e3-g',Letra:'G',cantidad:5,costoUnitario:100},{productId:'e3-d',Letra:'D',cantidad:7,costoUnitario:25}]};
      const result=A33Storage.sharedSet('arcano33_lotes',[lot],{source:'test'});if(!result.ok)throw Error(result.message);
      await refreshEventUI();
    });
    await page.locator('button[data-tab="inventario"]').click();
    await page.locator('#inv-event').selectOption('901');
    await page.locator('#btn-inv-from-lote').click();
    await page.waitForFunction(()=>document.querySelectorAll('.inv-lote-product-choice input').length===2);
    await page.waitForFunction(()=>document.getElementById('inv-lote-selector-modal').getAttribute('aria-hidden')==='false' && document.getElementById('inv-lote-selector-event').textContent.includes('Evento X'));
    const inputs=page.locator('.inv-lote-product-choice input'),apply=page.getByRole('button',{name:'Cargar selección',exact:true});
    assert(await apply.isDisabled());
    await inputs.nth(0).fill('3');await inputs.nth(1).fill('4');
    assert(await apply.isEnabled());
    await page.screenshot({path:'/tmp/a33-e3-pos-modal.png'});
    await apply.click();
    await page.waitForFunction(()=>readLotesLS_POS()[0].posAssignments?.entries.length===1);
    let state=await page.evaluate(async()=>({xG:await computeStock(901,901),xD:await computeStock(901,902),raw:(await getAll('inventory')).length,balance:loteAssignmentBalancePOS(readLotesLS_POS()[0])}));
    assert.equal(state.xG,3);assert.equal(state.xD,4);assert.equal(state.raw,0,'Una carga no debe quedar escrita a medias entre dos almacenes');assert.equal(state.balance.remainingTotal,12);
    await page.locator('#inv-lote-selector-close').click();
    await page.locator('#inv-event').selectOption('902');await page.locator('#btn-inv-from-lote').click();
    await page.waitForFunction(()=>document.querySelector('.inv-lote-product-choice input')?.max==='2');
    await page.waitForFunction(()=>document.getElementById('inv-lote-selector-modal').getAttribute('aria-hidden')==='false' && document.getElementById('inv-lote-selector-event').textContent.includes('Evento Y'));
    await inputs.nth(0).fill('3');assert(await apply.isDisabled(),'No permite superar lo disponible');
    await inputs.nth(0).fill('1');await inputs.nth(1).fill('2');await apply.click();
    await page.waitForFunction(()=>readLotesLS_POS()[0].posAssignments.entries.length===2);
    assert.equal(await page.evaluate(()=>computeStock(902,902)),2);
    // Carga posterior al mismo evento X: el snapshot suma los grupos.
    await page.locator('#inv-lote-selector-close').click();await page.locator('#inv-event').selectOption('901');await page.locator('#btn-inv-from-lote').click();
    await page.waitForFunction(()=>document.getElementById('inv-lote-selector-modal').getAttribute('aria-hidden')==='false' && document.getElementById('inv-lote-selector-event').textContent.includes('Evento X') && document.querySelector('.inv-lote-product-choice input')?.max==='1');
    await page.getByRole('button',{name:'Seleccionar todo lo disponible',exact:true}).click();
    await apply.click();await page.waitForFunction(()=>readLotesLS_POS()[0].posAssignments.entries.length===3);
    assert.equal(await page.evaluate(()=>computeStock(901,901)),4);assert.equal(await page.evaluate(()=>computeStock(901,902)),5);
    assert.equal(await page.evaluate(()=>loteAssignmentBalancePOS(readLotesLS_POS()[0]).remainingTotal),12);
    await page.reload();await page.waitForFunction(()=>document.querySelector('#credit-collection-dialog').dataset.bound==='1');
    assert.equal(await page.evaluate(()=>computeStock(901,901)),4,'Recarga no duplica entradas');
    assert.equal(await page.evaluate(async()=>{const plan=await resolveSaleLotAllocationPOS(901,901,'Galón prueba',1);return getExactLotUnitCostPOS(901,901,plan.allocations);}),100,'Conserva costo unitario de la producción');
    // Una venta en X no modifica Y y reduce el total sin vender.
    await page.evaluate(async()=>{await put('sales',{id:910,eventId:901,productId:901,productStableId:'e3-g',productName:'Galón prueba',qty:1,total:150,time:'2026-12-09T13:00:00Z'});await queueLotsUsageSyncPOS(901);});
    state=await page.evaluate(async()=>({x:await computeStock(901,901),y:await computeStock(902,901),remaining:loteAssignmentBalancePOS(readLotesLS_POS()[0]).remainingTotal}));
    assert.deepEqual(state,{x:3,y:1,remaining:11});
    const lotesPage=await context.newPage();lotesPage.on('pageerror',error=>errors.push(error.message));await lotesPage.goto(origin+'/lotes/');
    await lotesPage.waitForFunction(()=>document.querySelectorAll('button[data-action="view"]').length>0);
    assert.equal(await lotesPage.locator('[data-total-key="G"]').textContent(),'4');
    assert.equal(await lotesPage.locator('[data-total-key="D"]').textContent(),'7');
    const text=await lotesPage.locator('#lotes-table').textContent();assert(text.includes('Evento X')&&text.includes('Evento Y'));
    // Reverso de Y: devuelve solo la última carga sin afectar X.
    await page.locator('button[data-tab="inventario"]').click();await page.locator('#inv-event').selectOption('902');
    const reversed=await page.evaluate(async()=>{const lot=readLotesLS_POS()[0],group=await getRestockGroupForLotePOS(902,lot);return reversePartialLoteAssignmentPOS(902,lot,group,'Prueba aislada');});
    assert(reversed.ok);
    assert.equal(await page.evaluate(()=>computeStock(902,901)),0);assert.equal(await page.evaluate(()=>computeStock(901,901)),3);
    assert.equal(await page.evaluate(()=>loteAssignmentBalancePOS(readLotesLS_POS()[0]).products.find(row=>row.productId==='e3-g').unassigned),1);
    assert.equal(await page.evaluate(()=>loteAssignmentBalancePOS(readLotesLS_POS()[0]).remainingTotal),11);
    // El reverso en X queda bloqueado por ventas.
    const blocked=await page.evaluate(async()=>{const lot=readLotesLS_POS()[0],group=await getRestockGroupForLotePOS(901,lot),sum=await summarizeRestockGroupPOS(group);return validateReverseAssignPOS(901,group,sum.sumsByPid,sum.hasGallon);});assert.equal(blocked.ok,false);
    // Sobran 3G/5D en X; transferirlos mantiene vivo el padre por el saldo sin asignar.
    await page.locator('#inv-event').selectOption('901');
    await page.evaluate(async()=>{await queueLotsUsageSyncPOS(901);const base=readLotesLS_POS(),products=await getAll('products');const plan=buildMultiOriginSobrantePOS(base,{id:901,name:'Evento X'},products,{'PID:e3-g':3,'PID:e3-d':5},'e3-child','E3-HIJO','2026-12-09T14:00:00Z');if(!plan.ok)throw Error(plan.errors.join(' '));if(!writeLotesLS_POS(plan.next,base))throw Error('No se guardó el sobrante');await queueLotsUsageSyncPOS(901);});
    assert.equal(await page.evaluate(()=>computeStock(901,901)),0);
    assert.equal(await page.evaluate(()=>readLotesLS_POS().find(l=>l.id==='e3-lot').status),'EN_EVENTO');
    await lotesPage.reload();await lotesPage.waitForFunction(()=>document.querySelectorAll('button[data-action="view"]').length>=2);
    assert.equal(await lotesPage.locator('[data-total-key="G"]').textContent(),'4','Sobrante no duplica al padre');
    assert.equal(await lotesPage.locator('[data-total-key="D"]').textContent(),'7');
    await page.locator('#btn-inv-from-lote').click();await page.waitForFunction(()=>document.querySelectorAll('.inv-lote-product-choice input').length>0);
    for(const width of [1280,768,390]){await page.setViewportSize({width,height:900});assert.equal(await page.locator('#inv-lote-selector-modal .panel').evaluate(node=>node.scrollWidth<=node.clientWidth+2),true,`Modal desborda a ${width}px`);}
    // Fallos y concurrencia: una operación rechazada no deja una carga parcial.
    const failureCases=await page.evaluate(async()=>{
      const lote=readLotesLS_POS().find(l=>l.id==='e3-lot');
      const base=JSON.stringify(readLotesLS_POS());
      const request={evId:901,loteId:lote.id,expectedLote:JSON.stringify(lote),items:[{productId:'e3-g',qty:1}]};
      const rejected=[];
      for(const items of [[{productId:'e3-g',qty:99}],[{productId:'e3-g',qty:-1}],[{productId:'e3-g',qty:0.5}],[{productId:'e3-g',qty:0}],[{productId:'missing',qty:1}]]){
        try{await importSelectedLoteToInventoryPOS({...request,items});rejected.push(false);}catch(_){rejected.push(true);}
      }
      try{await importSelectedLoteToInventoryPOS({...request,expectedLote:'stale'});rejected.push(false);}catch(_){rejected.push(true);}
      const writer=writeLotesLS_POS;
      try{writeLotesLS_POS=()=>false;await importSelectedLoteToInventoryPOS(request);rejected.push(false);}catch(_){rejected.push(true);}finally{writeLotesLS_POS=writer;}
      return {rejected,unchanged:JSON.stringify(readLotesLS_POS())===base};
    });
    assert(failureCases.rejected.every(Boolean) && failureCases.rejected.length===7);assert(failureCases.unchanged);
    // Reempaque real sobre una nueva carga del mismo lote: conserva el grupo y transforma las presentaciones.
    await page.evaluate(async()=>{
      document.getElementById('inv-event').value='902';
      await importSelectedLoteToInventoryPOS({evId:902,loteId:'e3-lot',items:[{productId:'e3-g',qty:1}]});
      const lot=readLotesLS_POS().find(row=>row.id==='e3-lot'),entry=lot.posAssignments.entries.at(-1);
      await reempaqueApplyMovementPOS({id:'e3-repack',eventId:902,sourceProductId:901,targetProductId:902,cantidadOrigen:1,capacidadOrigenMl:3750,capacidadDestinoMl:750,costoUnitarioOrigen:100,loteId:lot.id,loteCodigo:lot.codigo,loteCargaId:entry.id,loteGroupKey:entry.id});
      await queueLotsUsageSyncPOS(902);
    });
    assert.equal(await page.evaluate(()=>computeStock(902,901)),0);
    assert.equal(await page.evaluate(()=>computeStock(902,902)),5);
    await lotesPage.reload();await lotesPage.waitForFunction(()=>document.querySelectorAll('button[data-action="view"]').length>=2);
    assert.equal(await lotesPage.locator('[data-total-key="G"]').textContent(),'3');
    assert.equal(await lotesPage.locator('[data-total-key="D"]').textContent(),'12');
    assert.deepEqual(errors,[]);
    console.log('PASS E3 navegador: selección parcial/total, X/Y, recarga X, persistencia, ventas, costos, reversos, sobrantes, reempaque, Lotes y modal responsive; sin errores JS.');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
