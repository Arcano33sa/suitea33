const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const root = path.resolve(__dirname, '..');
const posPath = path.join(root, 'pos', 'app.js');
const lotesPath = path.join(root, 'lotes', 'script.js');
const pos = fs.readFileSync(posPath, 'utf8');
const lotes = fs.readFileSync(lotesPath, 'utf8');

function extractFunction(source, name){
  const marker = `function ${name}(`;
  let start = source.indexOf(marker);
  assert(start >= 0, `No se encontró ${name}`);
  if (source.slice(Math.max(0, start - 6), start) === 'async ') start -= 6;
  const brace = source.indexOf('){', start) + 1;
  let depth = 0;
  let quote = '';
  let escaped = false;
  let lineComment = false;
  let blockComment = false;
  for (let i = brace; i < source.length; i++){
    const ch = source[i], next = source[i+1];
    if (lineComment){ if (ch === '\n') lineComment = false; continue; }
    if (blockComment){ if (ch === '*' && next === '/'){ blockComment = false; i++; } continue; }
    if (quote){
      if (escaped){ escaped = false; continue; }
      if (ch === '\\'){ escaped = true; continue; }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '/' && next === '/'){ lineComment = true; i++; continue; }
    if (ch === '/' && next === '*'){ blockComment = true; i++; continue; }
    if (ch === '"' || ch === "'" || ch === '`'){ quote = ch; continue; }
    if (ch === '{') depth++;
    else if (ch === '}'){
      depth--;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`Función incompleta: ${name}`);
}

const ctx = {
  console, Object, Array, String, Number, Map, Set, Math, Date,
  catalogProductStableIdPOS:p=>p.productId,
  catalogProductInternalIdPOS:p=>p.id || null,
  catalogProductSnapshotNamePOS:p=>p.name,
  lotesPOSContractRowsPOS:p=>p.productosProducidos || [],
};
vm.createContext(ctx);
for (const name of ['productIdentityNormPOS','productIdentityNameKeyPOS','buildProductIdentityIndexPOS','collectProductIdentityCandidatesPOS','resolveCatalogProductIdentityPOS','sobranteUsageSnapshotPOS','sobranteQtyPOS','sobranteSnapshotQtyPOS','sobranteProductRowsPOS','sobranteRowIdentityPOS','buildSobranteTransferItemsPOS','subtractSobranteFromParentSnapshotPOS','getSobranteInputsPOS','renderSobranteProductsPOS']){
  vm.runInContext(extractFunction(pos,name),ctx);
}
for (const name of ['normLoteStatusPOS','effectiveLoteStatusPOS','lotHasSobranteChildPOS','sobranteOutgoingTransfersPOS','replaySobranteTransfersPOS','buildMultiOriginSobrantePOS']) vm.runInContext(extractFunction(pos,name),ctx);

for(const name of ['productIdentityMatchesRefPOS','salesWithEditExclusionPOS','lotFifoKeyFromProductPOS','lotFifoGroupKeyFromInvEntryPOS','lotFifoTsPOS','computeLotFifoForEvent',
'getInventoryEntries','readSobranteTracePoolPOS','sobranteInventoryTransfersPOS','cloneNumMapPOS','normalizeUsageSnapshotPOS','upsertLotEventUsagePOS','deriveLotAvailabilityStatePOS','setLotAvailabilityStatePOS',
'validateLotFifoIntegrityPOS','syncLotsUsageForEvent','readLotesLS_POS','writeLotesLS_POS','makeSobranteCodePOS','updateSobranteMetaPOS','refreshSobranteUIForEventPOS',
'openSobrantePanelPOS','closeSobrantePanelPOS','readSobranteEventStatePOS','createSobranteLotPOS','withSobranteEventCostsPOS','computeStock',
'lotTraceMatchesPOS','inventoryEntryMatchesLotPOS','saleCostFieldValuePOS','saleCostFromFieldsPOS','getExactLotUnitCostPOS',
'lotesPOSContractSourcesPOS','lotesPOSContractRowsPOS','parseLoteContractQtyPOS','parseLoteAvailabilityFlagPOS','lotesPOSQtyInfoFromContractRowPOS','lotesPOSQtyFromContractRowPOS',
'resolveProductFromLoteContractRowPOS','normalizeLoteContentLetterPOS','formatLoteContentQtyPOS','buildLoteAvailableLoadPlanPOS','importFromLoteToInventory','validateReverseAssignPOS']){
 vm.runInContext(extractFunction(pos,name),ctx);
}
vm.runInContext('let sobranteRenderSequencePOS=0; let sobranteCreateBusyPOS=false; const LOTES_LS_KEY="arcano33_lotes";',ctx);
const clone=v=>JSON.parse(JSON.stringify(v));
const products=[{id:1,productId:'p',name:'Pulso',Letra:'P'},{id:2,productId:'x',name:'Otro',Letra:'X'}];
let archived=[], stored=[], inventory=[], sales=[], failures=false, writes=0, syncFailure=false;
const notices=[], successes=[];
const event={value:'10'};
function element(){return {dataset:{},style:{},value:'',children:[],append(...nodes){this.children.push(...nodes)},appendChild(node){this.children.push(node)},replaceChildren(){this.children=[]},querySelectorAll(){return this.children.flatMap(c=>c.children || []).filter(n=>n.dataset.sobranteKey)}};}
const grid=element(),button={},panel=element(),openButton={},meta=element();
ctx.document={getElementById:id=>({'sobrante-products':grid,'btn-sobrante-create':button,'sobrante-panel':panel,'btn-create-sobrante':openButton,'sobrante-lote-meta':meta,'inv-event':event}[id]),createElement:element};
ctx.window={A33Storage:{
 getItem:()=>JSON.stringify(archived),
 sharedGet:()=>clone(stored),
 sharedSet:(key,next,options)=>{assert.equal(key,'arcano33_lotes'); if(failures)return {ok:false}; if(options.baseData)assert.equal(JSON.stringify(options.baseData),JSON.stringify(stored)); stored=clone(next);writes++;return {ok:true};}
}};
Object.assign(ctx,{
 getAll:async store=>clone({products,inventory,sales,events:[{id:10,name:'Anterior',closedAt:'2026-12-03'},{id:20,name:'Nuevo'}]}[store] || []),
 queueLotsUsageSyncPOS:async id=>syncFailure?{ok:false}:ctx.syncLotsUsageForEvent(id),
 isPlainObjPOS:v=>!!v && typeof v==='object' && !Array.isArray(v),safeNumPOS:v=>Number(v)||0,
 saleStableProductIdPOS:s=>s.productStableId || '', saleInternalProductIdPOS:s=>Number(s.productId),
 saleMatchesCatalogProductPOS:(s,p)=>s.productStableId===p.productId,
 findCatalogProductByStableIdPOS:(list,id)=>list.find(p=>p.productId===id),normName:v=>String(v).toLowerCase(),
 normLotCodePOS:v=>String(v||'').toLowerCase(),lotCodeKeyPOS:v=>String(v||'').toLowerCase(),
 round2:v=>Math.round(v*100)/100, posNotify:v=>notices.push(v),toast:v=>successes.push(v),showToast:()=>{},confirm:()=>true,
 renderInventario:async()=>{},refreshSaleStockLabel:async()=>{},
});
function reset(){
 archived=[];
 stored=['a','b'].map((id,i)=>({id,codigo:id,status:'EN_EVENTO',assignedEventId:10,assignedAt:'2026-12-0'+(i+1),assignedCargaId:'load-'+id,
 productosProducidos:[{productId:'p',Letra:'P',cantidad:i?4:3,costoUnitario:i?20:10}],eventUsage:{},assignmentHistory:[{eventId:10}]}));
 inventory=stored.map((l,i)=>({id:i+1,eventId:10,productId:1,type:'restock',qty:i?4:3,unitCost:i?20:10,source:'lote',loteId:l.id,loteCodigo:l.codigo,loteCargaId:l.assignedCargaId,loteGroupKey:l.assignedCargaId,time:l.assignedAt}));
 sales=[{id:1,eventId:10,productId:1,productStableId:'p',qty:1}];
 event.value='10';grid.dataset.eventId='';notices.length=0;successes.length=0;writes=0;failures=false;syncFailure=false;
}
const quantity=()=>grid.querySelectorAll()[0];
(async()=>{
 reset();
 await ctx.openSobrantePanelPOS();
 assert.equal(panel.style.display,'block');assert.equal(button.disabled,false);
 assert.equal(quantity().value,'6'); assert.equal(quantity().max,'6');
 quantity().value='4';
 await Promise.all([ctx.createSobranteLotPOS(),ctx.createSobranteLotPOS()]);
 assert.equal(successes.length,1);assert.equal(stored.length,3);
 const child=clone(stored[2]);
 assert.equal(child.productosProducidos[0].cantidad,4);
 assert.equal(child.productosProducidos[0].costoTotal,60);
 assert.equal(child.parentLotIds.join(','),'a,b');
 assert.equal(stored[0].status,'CERRADO');assert.equal(stored[1].status,'EN_EVENTO');
 for(let i=0;i<2;i++){
  assert((await ctx.syncLotsUsageForEvent(10)).ok);
  const fifo=await ctx.computeLotFifoForEvent(10);
  assert.equal(fifo.soldTotal,1);assert.equal(fifo.remainingTotal,2);
  assert.equal(await ctx.computeStock(10,products[0]),2);
  assert.equal(stored[1].eventUsage[10].remainingTotal,2);
  assert.equal(stored[1].eventUsage[10].transferenciaHijoAplicada,true);
 }
 console.log('OK formulario consolidado, doble clic, descuento, FIFO y stock tras recargas');
 // El hijo se carga por la ruta real a un nuevo evento y conserva su origen.
 Object.assign(ctx,{
  $:()=>({value:'20'}),getEventByIdPOS:async()=>({id:20,name:'Nuevo'}),
  readAllLotesFromSharedPOS:()=>clone(stored),loteIsUsablePOS:l=>l.status==='DISPONIBLE' && !l.assignedEventId,
  readProductsForLotePlanPOS:async()=>products,A33Storage:ctx.window.A33Storage,
  addRestock:async(eventId,productId,qty,extra)=>inventory.push({id:inventory.length+1,eventId,productId,qty,type:'restock',...extra}),
 });
 const imported=await ctx.importFromLoteToInventory({loteId:child.id});
 assert(imported.ok,JSON.stringify(imported));
 const loaded=stored.find(l=>l.id===child.id);
 assert.equal(loaded.assignedEventId,20);assert.equal(loaded.sourceEventId,10);
 assert.equal(loaded.parentLotIds.join(','),'a,b');
 assert.equal(loaded.assignmentHistory[0].eventId,20);
 assert.equal(await ctx.computeStock(20,products[0]),4);
 assert.equal((await ctx.computeLotFifoForEvent(20)).remainingTotal,4);
 sales.push({id:2,eventId:20,productId:1,productStableId:'p',qty:1,loteAllocations:[{loteId:child.id,qty:1}]});
 assert.equal((await ctx.computeLotFifoForEvent(20)).remainingTotal,3);
 assert.equal(await ctx.computeStock(20,products[0]),3);
 console.log('OK hijo cargado mediante Agregar desde lote a otro evento y vendido sin perder orígenes');
 sales.push({id:3,eventId:10,productId:1,productStableId:'p',qty:-1,loteAllocations:[{loteId:'a',qty:1}]});
 await ctx.syncLotsUsageForEvent(10);
 assert.equal(stored[0].status,'EN_EVENTO');assert.equal(stored[0].eventUsage[10].remainingTotal,1);
 assert.equal(stored.find(l=>l.id===child.id).productosProducidos[0].cantidad,4);
 const blocked=await ctx.validateReverseAssignPOS(10,{loteCargaId:'load-a'},new Map([[1,3]]),false);
 assert.equal(blocked.ok,false);assert(blocked.reason.includes('hijo'));
 console.log('OK devolución restaura origen y reverso de carga transferida se bloquea');
 reset();await ctx.openSobrantePanelPOS();quantity().value='4';await ctx.createSobranteLotPOS();
 vm.runInContext(extractFunction(pos,'reempaqueReversePOS'),ctx);
 Object.assign(ctx,{db:{},reempaqueIsMermaTechnicalRecordPOS:()=>false,reempaqueIsLatestForMermaKeysPOS:async()=>true,
  reempaqueInventoryQtyPOS:Number,reempaqueFloorUnitsPOS:Math.floor,reempaqueMovementErrorPOS:message=>new Error(message),
  reempaqueInventoryLotFieldsPOS:trace=>trace,getAvailableLotsForProductPOS:async()=>[{loteId:'b',loteCargaId:'load-b',remaining:2}]});
 await assert.rejects(()=>ctx.reempaqueReversePOS({id:'rp',eventId:10,sourceProductId:2,cantidadOrigen:1,deltaDestinos:[{productId:1,qty:2}],sourceLot:{loteId:'a',loteCargaId:'load-a'}}),/lote original/);
 console.log('OK reverso de reempaque no usa stock ajeno para recuperar unidades transferidas');
 reset();await ctx.openSobrantePanelPOS();quantity().value='7';
 await ctx.createSobranteLotPOS();assert.equal(stored.length,2);assert.equal(successes.length,0);assert(notices.at(-1).includes('saldo'));
 quantity().value='2'; failures=true;
 const before=JSON.stringify(stored);await ctx.createSobranteLotPOS();
 assert.equal(JSON.stringify(stored),before);assert.equal(successes.length,0);assert.equal(panel.style.display,'block');
 failures=false;await ctx.createSobranteLotPOS();assert.equal(stored.length,3);assert.equal(successes.length,1);
 reset();await ctx.openSobrantePanelPOS();event.value='20';await ctx.createSobranteLotPOS();assert.equal(stored.length,2);assert.equal(successes.length,0);
 console.log('OK límites, fallo de guardado sin éxito falso, reintento y cambio de evento');
 reset();await ctx.openSobrantePanelPOS();
 const originalCost=ctx.withSobranteEventCostsPOS;
 ctx.withSobranteEventCostsPOS=async(...args)=>{const result=await originalCost(...args);stored[0].notas='Cambio concurrente';return result;};
 await ctx.createSobranteLotPOS();assert.equal(stored.length,2);assert.equal(stored[0].notas,'Cambio concurrente');assert.equal(successes.length,0);
 ctx.withSobranteEventCostsPOS=originalCost;
 console.log('OK conflicto concurrente conserva datos y bloquea transferencia');
 reset();await ctx.openSobrantePanelPOS();
 ctx.withSobranteEventCostsPOS=async(...args)=>{const result=await originalCost(...args);sales.push({id:2,eventId:10,productId:1,productStableId:'p',qty:1});return result;};
 await ctx.createSobranteLotPOS();assert.equal(stored.length,2);assert.equal(successes.length,0);assert(notices.at(-1).includes('cambiaron'));
 ctx.withSobranteEventCostsPOS=originalCost;
 console.log('OK venta concurrente durante preparación bloquea saldo desactualizado');
 reset();await ctx.openSobrantePanelPOS();await ctx.createSobranteLotPOS();
 const snapshot=clone(stored[0]);archived=[{...snapshot,originalId:snapshot.id}];delete archived[0].id;stored=stored.filter(l=>l.id!==snapshot.id);
 assert.equal(await ctx.computeStock(10,products[0]),0,'Archivar el padre resucita saldo');
 assert.equal((await ctx.computeLotFifoForEvent(10)).remainingTotal,0);
 archived.push(clone(archived[0]));assert.equal(await ctx.computeStock(10,products[0]),0,'Duplica archivo');
 console.log('OK descuentos conservados al archivar el origen, sin duplicar históricos');
 reset();inventory.forEach(entry=>{delete entry.loteId;});
 await ctx.openSobrantePanelPOS();await ctx.createSobranteLotPOS();
 assert.equal(await ctx.computeStock(10,products[0]),0);
 assert.equal((await ctx.computeLotFifoForEvent(10)).remainingTotal,0);
 console.log('OK carga histórica identificada por código conserva el descuento');
 reset(); inventory.push({id:3,eventId:10,productId:1,type:'adjust',qty:-1,source:'reempaque',loteId:'b',loteCargaId:'load-b',loteGroupKey:'load-b'},
 {id:4,eventId:10,productId:2,type:'adjust',qty:2,unitCost:7,source:'reempaque',loteId:'b',loteCargaId:'load-b',loteGroupKey:'load-b'});
 await ctx.openSobrantePanelPOS();await ctx.createSobranteLotPOS();
 const packed=stored.at(-1);assert.equal(packed.productosProducidos.find(p=>p.productId==='x').costoUnitario,7);
 const fifo=await ctx.computeLotFifoForEvent(10);assert.equal(fifo.remainingTotal,0);assert.equal(fifo.soldTotal,1);
 console.log('OK producto creado por reempaque conserva costo, identidad y descuento');
})().catch(error=>{console.error(error);process.exitCode=1;});
