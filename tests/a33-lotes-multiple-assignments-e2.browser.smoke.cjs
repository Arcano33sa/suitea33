'use strict';
// Renderiza las funciones reales con datos aislados; no abre el perfil ni la BD del usuario.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
let playwright;
try{playwright=require('playwright');}catch(_){playwright=require(path.join(os.homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}
const root=path.resolve(__dirname,'..');
(async()=>{
  const browser=await playwright.chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  try{
    const context=await browser.newContext({serviceWorkers:'block'});
    const page=await context.newPage();
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.setContent('<html><body class="lotes-visual"><div id="totals-bar"><div class="totals-chips"></div></div><div class="table-wrapper"><table id="lotes-table"><tbody></tbody></table></div><div id="lotes-cards"></div></body></html>');
    await page.addStyleTag({path:path.join(root,'lotes/style.css')});
    await page.addScriptTag({path:path.join(root,'assets/js/a33-lot-assignments.js')});
    // Carga tras DOMContentLoaded: se comprueban los renders sin arrancar servicios ni escrituras.
    await page.addScriptTag({path:path.join(root,'lotes/script.js')});
    await page.evaluate(()=>{
      window.testLot={id:'e2-ui',codigo:'E2-UI',fecha:'2026-12-01',status:'DISPONIBLE',
        productosProducidos:[{productId:'g',Letra:'G',nombreSnapshot:'Galón',cantidad:5},{productId:'d',Letra:'D',nombreSnapshot:'Djeba',cantidad:7}],
        posAssignments:{schema:1,entries:[{id:'x',eventId:'X',eventName:'Evento X',items:[{productId:'g',qty:3},{productId:'d',qty:4}]},{id:'y',eventId:'Y',eventName:'Evento Y',items:[{productId:'g',qty:1},{productId:'d',qty:2}]}]},
        eventUsage:{X:{remainingByProductId:{g:2,d:4}},Y:{remainingByProductId:{g:1,d:2}}}};
      window.draw=()=>{
        document.querySelector('tbody').replaceChildren(buildLoteRow(testLot));
        document.getElementById('lotes-cards').replaceChildren(buildLoteCard(testLot));
        updateTotalsBarUI(computeRemainingTotals([testLot]));
      };
      draw();
    });
    for(const selector of ['#lotes-table','#lotes-cards']){
      const text=await page.locator(selector).textContent();
      assert(text.includes('Evento X') && text.includes('Evento Y'));
      assert(text.includes('Sin asignar:') && text.includes('1G') && text.includes('1D'));
      assert(text.includes('G: 4 restantes') && text.includes('D: 7 restantes'));
      assert(text.includes('PARCIAL'));
    }
    assert.equal(await page.locator('[data-total-key="G"]').textContent(),'4');
    assert.equal(await page.locator('[data-total-key="D"]').textContent(),'7');
    const eventTitles=await page.locator('#lotes-table .chip--event').evaluateAll(nodes=>nodes.map(node=>node.title));
    assert(eventTitles.some(title=>title.includes('Cargado:') && title.includes('Restante:')));
    for(const width of [1280,768,390]){
      await page.setViewportSize({width,height:900});
      const card=page.locator('.lote-card');
      assert(await card.count());
      // Las etiquetas largas se mantienen dentro de la tarjeta.
      assert.equal(await card.evaluate(node=>node.scrollWidth<=node.clientWidth+1),true,`Desborde de tarjeta a ${width}px`);
    }
    await page.evaluate(()=>{delete testLot.eventUsage.Y;draw();});
    assert.equal(await page.locator('[data-total-key="G"]').textContent(),'Pendiente');
    assert((await page.locator('#lotes-cards').textContent()).includes('Saldo pendiente'));
    assert.equal(await page.locator('#lotes-cards .chip--product-dynamic').count(),0,'No mostrar saldos supuestos como exactos');
    // Todos los productos asignados y vendidos: un único estado VENDIDO.
    await page.evaluate(()=>{
      testLot.posAssignments.entries.push({id:'z',eventId:'Z',eventName:'Evento Z',items:[{productId:'g',qty:1},{productId:'d',qty:1}]});
      testLot.eventUsage={X:{remainingByProductId:{g:0,d:0}},Y:{remainingByProductId:{g:0,d:0}},Z:{remainingByProductId:{g:0,d:0}}};draw();
    });
    assert.equal(await page.locator('#lotes-table .chip--sold').count(),1);
    assert.equal(await page.locator('#lotes-cards .chip--sold').count(),1);
    assert.equal(await page.locator('.chip--partial').count(),0);
    assert.equal(await page.locator('[data-total-key="G"]').textContent(),'0');
    assert.deepEqual(errors,[]);
    console.log('PASS navegador E2: tabla, tarjetas 1280/768/390px, eventos, totales, saldos pendientes y vendido; sin errores JS.');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
