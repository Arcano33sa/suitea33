'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname,'..');
const source = fs.readFileSync(path.join(root,'lotes/script.js'),'utf8');
const api = require('../assets/js/a33-lot-assignments.js');
const storage = {getItem:()=>null,setItem(){throw Error('La lectura no debe guardar');}};
const ctx = vm.createContext({console,setTimeout,clearTimeout,A33Storage:storage,localStorage:storage,
  window:{A33LotAssignments:api},navigator:{},document:{addEventListener(){},getElementById:()=>null,querySelectorAll:()=>[]}});
vm.runInContext(source,ctx);
const lot = {id:'e2',codigo:'E2-PRUEBA',fecha:'2026-12-01',createdAt:'2026-12-01T12:00:00Z',status:'DISPONIBLE',
  productosProducidos:[{productId:'g',Letra:'G',nombreSnapshot:'Galón',cantidad:5},{productId:'d',Letra:'D',nombreSnapshot:'Djeba',cantidad:7}],
  posAssignments:{schema:1,entries:[
    {id:'x1',eventId:'X',eventName:'Feria X',items:[{productId:'g',qty:2},{productId:'d',qty:4}]},
    {id:'x2',eventId:'X',eventName:'Feria X',items:[{productId:'g',qty:1}]},
    {id:'y1',eventId:'Y',eventName:'Feria Y',items:[{productId:'g',qty:1},{productId:'d',qty:2}]}]},
  eventUsage:{X:{remainingByProductId:{g:2,d:4}},Y:{remainingByProductId:{g:1,d:2}}}};
ctx.lot = lot;
const run = expr => vm.runInContext(expr,ctx);
const before=JSON.stringify(lot);
const graph=run('buildLoteTraceGraphPOS([lot])');ctx.graph=graph;
assert(run('loteTraceSearchPOS(lot,graph)').includes('Feria Y'));
const report=run('buildLoteTraceReportPOS(lot,graph,{events:[],sales:[],available:true})');
assert(report.visits.some(visit=>visit.eventId==='Y' && visit.eventName==='Feria Y'));
const saleTrace=run('buildLoteTraceSalesPOS(graph,[{id:"sale-y",eventId:"Y",qty:1,loteCargaId:"y1"}])');
assert.equal(saleTrace.rows[0].loteId,'e2','Trazabilidad conserva el vínculo por carga');

assert.equal(run('getLoteDisplayStatus(lot)'),'EN_EVENTO');
assert.equal(run('getLoteSemaforoState(lot)'),'PARCIAL');
assert.equal(run('computeRemainingTotals([lot]).G'),4);
assert.equal(run('computeRemainingTotals([lot]).D'),7);
assert.equal(run('getLoteAssignmentsView(lot).events.length'),2,'Recargas de X se agrupan');
assert.equal(run('getLoteQuantitiesByLetter(lot).G'),4);
assert.equal(run('getSnapshotRemainingInfo(lot).remainingByLetter.G'),4);
const contract=run('buildLotePOSAvailabilityContract(lot)');
assert.equal(contract.productos.find(row=>row.productId==='g').cantidadDisponible,1,'POS solo recibe sin asignar');
assert.equal(contract.productos.find(row=>row.productId==='g').cantidadRestante,4);
assert.equal(run('loteAssignmentEventNames(lot)'),'Feria X · Feria Y');
const detail=[];ctx.lines=detail;run('appendLoteAssignmentDetail(lines,lot)');
assert(detail.some(line=>line.includes('Feria X')) && detail.some(line=>line.includes('Feria Y')));
assert(detail.some(line=>line.includes('Sin asignar:') && line.includes('1G') && line.includes('1D')));
const archived=run('buildArchiveSnapshot(lot,"2026-12-09T12:00:00Z")');
assert.equal(JSON.stringify(archived.eventUsage),JSON.stringify(lot.eventUsage));
assert.equal(JSON.stringify(archived.posAssignments),JSON.stringify(lot.posAssignments));
archived.posAssignments.entries[0].eventName='Copia';
assert.equal(lot.posAssignments.entries[0].eventName,'Feria X');
const fingerprint=run('nonEditableFingerprint(lot)');
lot.posAssignments.entries[0].items[0].qty=1;
assert.notEqual(run('nonEditableFingerprint(lot)'),fingerprint);
lot.posAssignments.entries[0].items[0].qty=2;
assert.equal(JSON.stringify(lot),before,'Cálculos y archivo conservan el original');
// Un evento agotado no vuelve vendido al lote si quedan otros o sin asignar.
lot.eventUsage.X.remainingByProductId={g:0,d:0};
assert.equal(run('getLoteDisplayStatus(lot)'),'EN_EVENTO');
assert.equal(run('computeRemainingTotals([lot]).G'),2);
// Transferencia a hijo: el padre conserva el resto; la suma no duplica.
lot.eventUsage.X.remainingByProductId={g:2,d:4};
lot.transferenciasHijos=[{sourceEventId:'X',productos:[{productId:'g',cantidad:1}]}];
ctx.child={id:'child',status:'DISPONIBLE',productosProducidos:[{productId:'g',Letra:'G',cantidad:1}]};
assert.equal(run('computeRemainingTotals([lot,child]).G'),4);
lot.eventUsage.X.remainingByProductId.g=1;
lot.eventUsage.X.transferenciaHijoAplicada=true;
assert.equal(run('computeRemainingTotals([lot,child]).G'),4);
// Reempaque: incluir la nueva presentación con identidad y Letra guardadas.
lot.eventUsage.Y.remainingByProductId={g:0,d:2,p:10};
lot.eventUsage.Y.availabilityProducts=[{productId:'p',Letra:'P',nombreSnapshot:'Pulso',cantidadBase:10,cantidadDisponible:10}];
assert.equal(run('computeRemainingTotals([lot]).P'),10);
assert.equal(run('getLoteQuantitiesByLetter(lot).P'),10);
// Sin snapshot: mostrar pendiente en vez de inventar un total exacto.
delete lot.eventUsage.Y;
assert.equal(run('getLoteAssignmentsView(lot).pending'),true);
assert.equal(run('computeRemainingTotals([lot]).G'),null);
assert.equal(run('buildLotePOSAvailabilityContract(lot).saldoPendiente'),true);
assert.equal(run('getLoteDisplayStatus(lot)'),'EN_EVENTO');
// Contrato inválido o dependencia ausente: lectura tolerante y saldo pendiente.
lot.posAssignments.schema=99;
assert.equal(run('computeRemainingTotals([lot]).D'),null);
assert.equal(run('getLoteDisplayStatus(lot)'),'EN_EVENTO');
lot.posAssignments.schema=1;
lot.posAssignments.entries.push(null);
assert.equal(run('getLoteDisplayStatus(lot)'),'EN_EVENTO');
lot.posAssignments.entries.pop();
delete ctx.window.A33LotAssignments;
assert.equal(run('getLoteAssignmentsView(lot).pending'),true);
ctx.window.A33LotAssignments=api;
// Todo asignado y vendido, sin campos singulares legacy.
lot.posAssignments.entries.push({id:'z',eventId:'Z',eventName:'Feria Z',items:[{productId:'g',qty:1},{productId:'d',qty:1}]});
lot.eventUsage={X:{remainingByProductId:{g:0,d:0},transferenciaHijoAplicada:true},Y:{remainingByProductId:{g:0,d:0}},Z:{remainingByProductId:{g:0,d:0}}};
assert.equal(run('getLoteDisplayStatus(lot)'),'VENDIDO');
assert.equal(run('computeRemainingTotals([lot]).G'),0);
assert.equal(run('computeRemainingTotals([lot]).D'),0);
const html=fs.readFileSync(path.join(root,'lotes/index.html'),'utf8');
assert(html.indexOf('/assets/js/a33-lot-assignments.js')<html.indexOf('src="script.js?'));
console.log('PASS E2: totales globales, varias cargas, eventos, contrato POS, archivo íntegro, concurrencia, sobrantes, reempaque y saldos pendientes.');

// Exportación real a XLSX en memoria: todos los eventos y producción original.
(async()=>{
  const XLSX=require('../lotes/vendor/xlsx.full.min.js');
  let captured;
  ctx.XLSX={...XLSX,writeFile(book){captured=XLSX.read(XLSX.write(book,{type:'buffer',bookType:'xlsx'}),{type:'buffer'});}};
  ctx.window.A33Notice={show(){},alert(message){throw Error(message);}};
  await run('loadLotes = () => [lot]; loadArchivedLotes = () => []; exportToCSV()');
  const rows=XLSX.utils.sheet_to_json(captured.Sheets.Lotes,{header:1});
  assert(rows[1][2].includes('Feria X') && rows[1][2].includes('Feria Y') && rows[1][2].includes('Feria Z'));
  assert(rows[1][6].includes('G5') && rows[1][6].includes('D7'));
  console.log('PASS E2 XLSX: eventos múltiples y cantidades originales, sin escribir datos ni archivos.');
})().catch(error=>{console.error(error);process.exitCode=1;});
