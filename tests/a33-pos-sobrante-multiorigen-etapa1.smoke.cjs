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
const products = [{productId:'p',name:'Pulso',Letra:'P'},{productId:'x',name:'Otro',Letra:'X'}];
const stamp='2026-12-03T12:00:00.000Z';
const event={id:10,name:'Evento anterior'};
function parent(id,qty,cost){
  return {id,codigo:id,status:'EN_EVENTO',assignedEventId:10,assignedAt:id==='a'?'2026-12-01':'2026-12-02',
    operationId:'produccion-'+id,fecha:'2026-01-01',caducidad:'2026-05-01',recipeId:'receta-'+id,
    productosProducidos:[{productId:'p',Letra:'P',cantidad:qty,costoUnitario:cost}],
    eventUsage:{10:{remainingByProductId:{p:qty},remainingByLetter:{P:qty},remainingByKey:{'PID:p':qty},remainingTotal:qty,
      availabilityProducts:[{productId:'p',Letra:'P',cantidadBase:qty,cantidadDisponible:qty}]}},
    assignmentHistory:[{eventId:10}]};
}
const lots=[parent('b',4,20),parent('a',3,10)];
const original=JSON.stringify(lots);
const build=(pool,qty,id='h')=>ctx.buildMultiOriginSobrantePOS(pool,event,products,qty,id,'SOBRANTE '+id,stamp);
let result=build(lots,null);
assert(result.ok);
assert.equal(result.child.productosProducidos[0].cantidad,7);
assert.equal(result.child.productosProducidos[0].costoTotal,110);
assert.equal(result.child.productosProducidos[0].costoUnitario,15.7143);
assert.equal(result.child.parentLotId,null);
assert.equal(result.child.parentLotIds.join(','),'a,b');
assert(result.next.slice(0,2).every(p=>p.status==='CERRADO' && p.eventUsage[10].remainingTotal===0));
assert.equal(JSON.stringify(lots),original,'Modificó el estado de entrada');
for(const key of ['operationId','recipeId','fecha','caducidad']) assert(!(key in result.child),'Heredó '+key);
assert.equal(result.child.status,'DISPONIBLE');
assert.equal(result.child.assignedEventId,null);
assert.equal(result.child.eventUsage[10],undefined);
assert.equal(result.next[0].assignmentHistory[0].eventId,10);
console.log('OK consolidación, costos ponderados, origen, cierre y sin escritura');
result=build(lots,{'PID:p':2});
assert(result.ok);
assert.equal(result.child.parentLotId,'a');
assert.equal(result.next.find(p=>p.id==='a').eventUsage[10].remainingTotal,1);
assert.equal(result.next.find(p=>p.id==='a').status,'EN_EVENTO');
assert.equal(result.next.find(p=>p.id==='b').eventUsage[10].remainingTotal,4);
const second=build(result.next,{'PID:p':2},'h2');
assert(second.ok,'Impide un segundo hijo parcial');
assert.equal(second.child.transferenciaLote.origenes.length,2);
assert.equal(second.next.find(p=>p.id==='a').transferenciasHijos.length,2);
assert(!build(second.next,{'PID:p':1},'h2').ok,'Duplica hijo');
const raw=lots.find(p=>p.id==='a').eventUsage[10];
const updated=second.next.find(p=>p.id==='a');
const replay=ctx.replaySobranteTransfersPOS(updated,10,raw);
assert.equal(replay.remainingTotal,0);
assert.equal(ctx.replaySobranteTransfersPOS(updated,10,raw).remainingTotal,0);
assert.equal(raw.remainingTotal,3);
assert.equal(ctx.replaySobranteTransfersPOS(updated,11,raw).remainingTotal,3);
console.log('OK parciales, múltiples hijos y recálculo bruto sin resucitar saldo');
for(const qty of [8,-1,1.5,NaN,Infinity,'2']) assert(!build(lots,{'PID:p':qty}).ok);
assert(!build(lots,{'PID:extra':1}).ok);
assert(!build(lots,{}).ok);
assert(!build([lots[0],lots[0]],null).ok);
assert(!build([{...lots[0],eventUsage:{}}],null).ok);
assert(!build(lots.map(p=>({...p,assignedEventId:11})),null).ok);
const unknown=build([parent('a',2,null),parent('b',2,10)],null);
assert(unknown.ok);
assert.equal(unknown.child.productosProducidos[0].costoTotal,null);
assert.equal(unknown.child.transferenciaLote.origenes[1].productos[0].costoTotal,20);
assert.equal(build([parent('a',2,0)],null).child.productosProducidos[0].costoTotal,0);
console.log('OK validaciones y costos desconocidos/cero');
const historic=parent('a',2,10); historic.sobranteLotId='viejo';
assert(!build([historic],null).ok);
const legacyChild={id:'viejo',parentLotId:'a',sourceEventId:10,loteType:'SOBRANTE'};
assert(!build([parent('a',2,10),legacyChild],null).ok);
const legacy=parent('a',2,10);
legacy.eventUsage[10].availabilityProducts[0]={Letra:'P',cantidadDisponible:2};
legacy.eventUsage[10].remainingByProductId={};
assert(build([legacy],null).ok,'No resuelve identidad histórica por letra');
const deleted=parent('a',2,10);
deleted.eventUsage[10].availabilityProducts[0].productId='eliminado';
deleted.eventUsage[10].remainingByProductId={eliminado:2};
const deletion=build([deleted],null);
assert(deletion.ok);
assert.equal(deletion.child.productosProducidos[0].productId,'eliminado');
assert.equal(deletion.child.productosProducidos[0].costoTotal,null,'Reasignó costo por letra');
console.log('OK compatibilidad histórica e identidad eliminada');

// Lotes lee los mismos aportes sin descontar el total del hijo a cada padre.
const lotCtx={console,Map,Set,Array,Object,String,Number,
  normalizeQtyValue:v=>Number(v)||0,
  normalizeProductIdForPOS:v=>String(v||'').trim(),
  normalizeProductLetter:v=>String(v||'').toUpperCase(),
  listView:{allSorted:[]},loteNormalizationPoolA33:[]};
vm.createContext(lotCtx);
for(const name of ['getTransferredToChildrenA33']) vm.runInContext(extractFunction(lotes,name),lotCtx);
lotCtx.getLoteTransferProductsA33=l=>l.transferenciaLote?.productos || [];
const all=build(lots,null);
lotCtx.listView.allSorted=all.next;
assert.equal(lotCtx.getTransferredToChildrenA33({id:'a'}).byProductId.p,3);
assert.equal(lotCtx.getTransferredToChildrenA33({id:'b'}).byProductId.p,4);
const partialParent=second.next.find(l=>l.id==='a');
assert.equal(lotCtx.getTransferredToChildrenA33(partialParent).byProductId.p,3);
assert.equal(lotCtx.getTransferredToChildrenA33({id:'legacy',transferenciaHijo:{productos:[{productId:'p',cantidad:2}]}}).byProductId.p,2);
const combined=parent('a',2,10);
combined.eventUsage[10].remainingByProductId={};
const net=build([combined],{'PID:p':1});
assert.equal(net.next[0].eventUsage[10].remainingTotal,1,'Total ignora mapa histórico vacío');
console.log('OK lector de Lotes: aportes por origen, múltiples salidas y resumen histórico');
