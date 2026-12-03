'use strict';
// Perfil y origen temporales. Lotes, inventario y ventas usan datos de prueba.
const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
let playwright;
try { playwright = require('playwright'); }
catch (_) { playwright = require(path.join(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')); }
const root = path.resolve(__dirname,'..');
const origin = 'http://a33-sobrante-e3.test';
const mime = {'.html':'text/html','.js':'application/javascript','.css':'text/css','.json':'application/json','.webmanifest':'application/manifest+json','.png':'image/png'};
let browser;

(async()=>{
  browser = await playwright.chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  const context = await browser.newContext({serviceWorkers:'block',timezoneId:'America/Managua'});
  await context.route('**/*',async route=>{
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const pathname = decodeURIComponent(url.pathname);
    const file = path.resolve(root,'.' + pathname + (pathname.endsWith('/') ? 'index.html' : ''));
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return route.fulfill({status:404,body:''});
    await route.fulfill({body:fs.readFileSync(file),contentType:mime[path.extname(file)] || 'application/octet-stream'});
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(origin + '/pos/');
  await page.waitForFunction(()=>document.querySelector('#credit-collection-dialog').dataset.bound === '1');
  await page.evaluate(async()=>{
    await put('products',{id:901,productId:'sobrante-p',name:'Producto sobrante prueba',Letra:'Z',letra:'Z',active:true,manageStock:true});
    await put('events',{id:901,name:'Origen sobrante',groupName:'Prueba',closedAt:'2026-12-03T10:00:00Z'});
    await put('events',{id:902,name:'Destino sobrante',groupName:'Prueba'});
    const lots=['a','b'].map((id,i)=>({id:'test-'+id,codigo:'TEST-'+id,status:'EN_EVENTO',assignedEventId:901,assignedEventName:'Origen sobrante',assignedAt:'2026-12-0'+(i+1),assignedCargaId:'load-'+id,
      productosProducidos:[{productId:'sobrante-p',Letra:'Z',nombreSnapshot:'Producto sobrante prueba',cantidad:i?4:3,costoUnitario:i?20:10}],eventUsage:{}}));
    const save=A33Storage.sharedSet('arcano33_lotes',lots,{source:'test'});if(!save.ok)throw Error(save.message);
    for(let i=0;i<lots.length;i++)await put('inventory',{eventId:901,productId:901,type:'restock',qty:i?4:3,unitCost:i?20:10,source:'lote',loteId:lots[i].id,loteCodigo:lots[i].codigo,loteCargaId:lots[i].assignedCargaId,loteGroupKey:lots[i].assignedCargaId,time:lots[i].assignedAt});
    await put('sales',{id:901,eventId:901,productId:901,productStableId:'sobrante-p',productName:'Producto sobrante prueba',qty:1,total:10,time:'2026-12-03T09:00:00Z'});
    await refreshEventUI();
  });
  await page.locator('button[data-tab="inventario"]').click();
  await page.locator('#inv-event').selectOption('901');
  await page.locator('#btn-create-sobrante').click();
  await page.waitForFunction(()=>!document.getElementById('btn-sobrante-create').disabled && document.getElementById('sobrante-products').dataset.eventId==='901');
  const input=page.locator('#sobrante-products input');
  assert.equal(await input.count(),1);assert.equal(await input.inputValue(),'6');
  await input.fill('4');await page.locator('#btn-sobrante-create').click();
  await page.waitForFunction(()=>readLotesLS_POS().some(l=>l.loteType==='SOBRANTE'));
  const child=await page.evaluate(()=>readLotesLS_POS().find(l=>l.loteType==='SOBRANTE'));
  assert.equal(child.productosProducidos[0].cantidad,4);assert.equal(child.parentLotIds.length,2);
  assert.equal(child.productosProducidos[0].costoTotal,60);
  assert.equal(await page.evaluate(()=>computeStock(901,901)),2);
  await page.reload();await page.waitForFunction(()=>document.querySelector('#credit-collection-dialog').dataset.bound==='1');
  assert.equal(await page.evaluate(()=>computeStock(901,901)),2);
  const imported=await page.evaluate(async id=>importFromLoteToInventory({evId:902,loteId:id}),child.id);
  assert(imported.ok,JSON.stringify(imported));
  assert.equal(await page.evaluate(()=>computeStock(902,901)),4);
  const loaded=await page.evaluate(id=>readLotesLS_POS().find(l=>l.id===id),child.id);
  assert.equal(loaded.sourceEventId,901);assert.equal(loaded.assignedEventId,902);assert.equal(loaded.parentLotIds.length,2);
  const sale=await page.evaluate(async()=>{
    const plan=await resolveSaleLotAllocationPOS(902,901,'Producto sobrante prueba',1);
    const unitCost=await getExactLotUnitCostPOS(902,901,plan.allocations);
    await put('sales',{id:902,eventId:902,productId:901,productStableId:'sobrante-p',qty:1,total:30,loteAllocations:plan.allocations,time:new Date().toISOString()});
    return {plan,unitCost};
  });
  assert.equal(sale.plan.unassignedQty,0);assert.equal(sale.plan.allocations[0].loteId,child.id);assert.equal(sale.unitCost,15);
  assert.equal(await page.evaluate(()=>computeStock(902,901)),3);
  await page.locator('button[data-tab="inventario"]').click();
  await page.locator('#inv-event').selectOption('902');
  page.once('dialog',dialog=>dialog.accept());
  await page.locator('#btn-create-sobrante').click();
  await page.waitForFunction(()=>document.getElementById('sobrante-products').dataset.eventId==='902');
  assert.equal(await page.locator('#sobrante-products input').inputValue(),'3');
  await page.locator('#btn-sobrante-create').click();
  await page.waitForFunction(()=>readLotesLS_POS().some(l=>l.sourceEventId===902));
  const grandchild=await page.evaluate(()=>readLotesLS_POS().find(l=>l.sourceEventId===902));
  assert.equal(grandchild.parentLotId,child.id);assert.equal(grandchild.productosProducidos[0].cantidad,3);
  assert.equal(await page.evaluate(()=>computeStock(902,901)),0);
  const lotesPage=await context.newPage();lotesPage.on('pageerror',error=>errors.push(error.message));
  await lotesPage.goto(origin+'/lotes/');
  await lotesPage.waitForFunction(()=>document.querySelectorAll('button[data-action="view"]').length>0);
  await lotesPage.evaluate(()=>{
    const parent=loadLotes().find(l=>l.id==='test-a');archiveLote(parent,'2026-12-03T12:00:00Z');
    const current=loadLotes().filter(l=>l.id!==parent.id);if(!saveLotes(current,[parent.id]))throw Error('No se pudo preparar archivo de prueba');
    renderTable({reset:true,force:true});
  });
  const before=await lotesPage.evaluate(()=>({lotes:localStorage.getItem('arcano33_lotes'),archived:localStorage.getItem('arcano33_lotes_archived')}));
  await lotesPage.locator('#list-search').fill('TEST-a');
  await lotesPage.waitForFunction(()=>document.querySelector('table').textContent.includes('SOBRANTE'));
  await lotesPage.locator('button[data-action="view"][data-id="'+child.id+'"]').locator('visible=true').first().click();
  await lotesPage.waitForFunction(()=>document.querySelector('[data-lote-trace]')?.textContent.includes('Ventas de este lote:') && !document.getElementById('lote-detail-export').disabled);
  const detail=await lotesPage.locator('#lote-detail-body').innerText();
  assert(detail.includes('TEST-a') && detail.includes('TEST-b'));
  assert(detail.includes('Origen sobrante') && detail.includes('Destino sobrante'));
  assert(detail.includes('Venta 902') && detail.includes('1 unidad(es)'));
  assert(detail.includes('Ventas de lotes vinculados:'));
  const image=await lotesPage.evaluate(()=>renderLoteDetailImage());assert(image.startsWith('data:image/png;base64,'));
  const sheets=await lotesPage.evaluate(async()=>{
    let result;const original=XLSX.writeFile;XLSX.writeFile=wb=>{result=Object.fromEntries(wb.SheetNames.map(name=>[name,XLSX.utils.sheet_to_json(wb.Sheets[name],{header:1,defval:''})]));};
    try{await exportToCSV();return result;}finally{XLSX.writeFile=original;}
  });
  assert.equal(sheets['Ventas por lote'].filter(row=>row[0]==='902').length,1);
  assert.equal(sheets.Transferencias.filter(row=>row[0]==='TEST-a' && row[1]===child.codigo).length,1);
  assert(sheets.Eventos.some(row=>row[0]===child.codigo && row[1]==='Destino sobrante'));
  assert(sheets.Lotes.some(row=>row[0]==='TEST-a' && row[1]==='Eliminado'));
  await lotesPage.locator('#lote-detail-close').click();
  await lotesPage.setViewportSize({width:390,height:844});
  await lotesPage.locator('#clear-search-btn').click();
  const card=lotesPage.locator('#lotes-cards .lote-card').filter({has:lotesPage.locator('button[data-id="'+child.id+'"]')});
  assert((await card.innerText()).includes('TEST-a'));
  assert((await card.innerText()).includes('TEST-b'));
  await card.locator('button[data-action="view"]').click();
  await lotesPage.waitForFunction(()=>document.querySelector('[data-lote-trace]')?.textContent.includes('Venta 902'));
  await lotesPage.screenshot({path:'/private/tmp/a33-e3-lotes-mobile.png'});
  assert.equal(await lotesPage.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
  const after=await lotesPage.evaluate(()=>({lotes:localStorage.getItem('arcano33_lotes'),archived:localStorage.getItem('arcano33_lotes_archived')}));assert.deepEqual(after,before);
  await lotesPage.locator('#lote-detail-close').click();
  await lotesPage.evaluate(()=>showArchivedDetails(loadArchivedLotes().find(l=>l.originalId==='test-a')));
  await lotesPage.waitForFunction(()=>document.querySelector('[data-lote-trace]')?.textContent.includes('Venta 902'));
  assert.deepEqual(errors,[]);
  await browser.close();browser=null;
  console.log('BROWSER OK E3: detalle y archivo reales, ambos orígenes, eventos, venta fechada, búsqueda por origen, tarjetas móviles, PNG y XLSX sin duplicación ni cambios de datos');
})().catch(async error=>{console.error(error);if(browser)await browser.close();process.exitCode=1;});
