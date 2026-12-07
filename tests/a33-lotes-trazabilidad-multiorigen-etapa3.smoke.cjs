'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname,'../lotes/script.js'),'utf8');
const XLSX = require('../lotes/vendor/xlsx.full.min.js');
const storage = new Map();
let writes=0;
const ctx=vm.createContext({console,setTimeout,clearTimeout,localStorage:{},
 A33Storage:{getItem:key=>storage.get(key) || null,setItem(){writes++;}},
 document:{addEventListener(){},getElementById(){return null;},querySelectorAll(){return [];}},
 window:{},navigator:{},matchMedia:()=>({matches:false})});
vm.runInContext(source,ctx);
const clone=value=>JSON.parse(JSON.stringify(value));
const products=[{productId:'p',nombreSnapshot:'Producto histórico',Letra:'P',cantidad:3,costoUnitario:10,costoTotal:30}];
const a={id:'a',codigo:'001',assignedEventId:10,assignedEventName:'Feria inicial',assignedAt:'2026-11-01T10:00:00Z',assignedCargaId:'ca'};
const b={id:'b',codigo:'002',assignedEventId:10,assignedEventName:'Feria inicial'};
const h={id:'h',codigo:'MEZCLA',loteType:'SOBRANTE',parentLotIds:['a','b'],sourceEventId:10,sourceEventName:'Feria inicial',createdAt:'2026-11-02T10:00:00Z',
 transferenciaLote:{schema:2,createdAt:'2026-11-02T10:00:00Z',origenes:[{parentLotId:'a',parentLotCode:'001',productos:products},{parentLotId:'b',parentLotCode:'002',productos:[{...products[0],cantidad:2}]}]},
 assignedEventId:20,assignedEventName:'Feria siguiente',assignedAt:'2026-11-03T10:00:00Z',assignedCargaId:'ch',assignmentHistory:[{type:'ASSIGN',eventId:20,eventName:'Feria siguiente',at:'2026-11-03T10:00:00Z',loteCargaId:'ch'}]};
const g={id:'g',codigo:'SEGUNDO',parentLotId:'h',loteType:'SOBRANTE',sourceEventId:20,createdAt:'2026-11-04T10:00:00Z',transferenciaLote:{schema:1,productos:[{...products[0],cantidad:1}]}};
a.transferenciasHijos=[{childLotId:'h',sourceEventId:10,createdAt:h.createdAt,productos:products}];
const k={id:'k',codigo:'OTRA RAMA',parentLotId:'b',sourceEventId:30};
const current=[b,h,g,k,{id:'d1',codigo:'REPETIDO'},{id:'d2',codigo:'REPETIDO'}];
const archived=[{...a,originalId:'a',id:undefined,deletedAt:'2026-11-10T10:00:00Z'},{originalId:'a',codigo:'ARCHIVO VIEJO',deletedAt:'2026-11-09'}];
const before=JSON.stringify({current,archived});
const pool=ctx.getLotesForExcelExport(current,archived).map(entry=>entry.lote);
const graph=ctx.buildLoteTraceGraphPOS(pool);
assert.equal(graph.edges.filter(edge=>edge.parentId==='a' && edge.childId==='h').length,1,'Duplicó padre e hijo');
assert.equal(graph.records.get('a').codigo,'001');
const older=ctx.buildLoteTraceGraphPOS([{id:'a',transferenciaHijo:{childLotId:'h',sourceEventId:10,productos:products}},{id:'h',parentLotId:'a'}]);
assert.equal(older.edges.length,1);assert.equal(older.edges[0].eventId,10);assert.equal(older.edges[0].products.length,1);
const sales=[
 {id:1,date:'2026-11-01',time:'12:05',eventId:10,loteId:'a',productName:'Producto histórico',qty:2},
 {id:2,date:'2026-11-03',time:'14:10',eventId:20,productNameSnapshot:'Producto cambiado',productId:'p',qty:5,loteAllocations:[{loteId:'h',qty:3},{loteId:'h',qty:2}],lotAllocations:[{loteId:'h',qty:5}]},
 {id:3,date:'2026-11-03',time:'15:00',eventId:20,productName:'Producto histórico',qty:-1,isReturn:true,lotAllocations:[{loteId:'h',qty:1}]},
 {id:4,createdAt:Date.parse('2026-11-05T12:00:00Z'),eventId:30,productName:'Producto histórico',qty:1,loteId:'g',courtesy:true},
 {id:5,eventId:30,productName:'Ajeno',qty:9,loteId:'k'},
 {id:6,eventId:10,productName:'Legacy',qty:1,loteCodigo:'REPETIDO'},
 {id:7,eventId:20,productName:'Carga histórica',qty:1,loteCargaId:'ch'},
 {id:8,eventId:10,productName:'Legacy inequívoco',qty:1,loteCodigo:'001'},
 {id:9,eventId:20,productName:'Anulada',qty:1,loteId:'h',cancelledAt:'2026-11-03'},
];
const data={available:true,sales,events:[{id:10,name:'Feria inicial'},{id:20,name:'Feria siguiente'},{id:30,name:'Tercera feria'}]};
const normalized=ctx.normalizeLoteRecord(h);
assert.equal(normalized.fecha,undefined,'Usó la creación del hijo como fecha de elaboración');
assert.equal(normalized.caducidad,undefined,'Inventó caducidad para una mezcla');
const alias=ctx.buildLoteTraceSalesPOS(graph,[{id:90,qty:2,loteAllocations:[],lotAllocations:[{loteId:'h',qty:2}]}]);
assert.equal(alias.rows[0].qty,2);
const report=ctx.buildLoteTraceReportPOS(h,graph,data);
assert(report.related.has('a') && report.related.has('b') && report.related.has('g'));
assert(!report.related.has('k'),'Incluyó ventas de otra rama');
assert.equal(report.sales.find(row=>row.saleId===2).qty,5,'Duplicó aliases o asignaciones');
assert.equal(report.sales.filter(row=>row.saleId===2).length,1);
assert.equal(report.sales.find(row=>row.saleId===3).qty,-1);
assert.equal(report.sales.find(row=>row.saleId===4).courtesy,true);
assert(!report.sales.some(row=>row.saleId===5 || row.saleId===6 || row.saleId===9));
assert(report.sales.some(row=>row.saleId===7 && row.loteId==='h'));
assert(report.lines.some(line=>line.includes('2026-11-03 14:10') && line.includes('MEZCLA')));
assert.equal(report.visits.filter(row=>row.loteId==='h' && row.eventId===20 && row.type==='Carga al evento').length,1);
assert(report.lines.some(line=>line.includes('no se suman')));
assert.match(ctx.loteTraceSearchPOS(g,graph),/001/);
assert.match(ctx.loteTraceSearchPOS(g,graph),/Feria inicial/);
assert.equal(ctx.buildLoteTraceReportPOS(graph.records.get('d1'),graph,data).warnings.length,1);
console.log('OK cadena multiorigen, archivo, fechas, eventos, ventas directas/vinculadas, devoluciones, cortesías y códigos ambiguos');
const missing=ctx.buildLoteTraceReportPOS(h,graph,{available:false,sales:[],events:[],error:'Lectura bloqueada'});
assert(missing.warnings.includes('Lectura bloqueada'));
assert(!missing.lines.some(line=>line.startsWith('No hay ventas')),'Confundió error con ausencia');
const broken=ctx.buildLoteTraceGraphPOS([{id:'x',codigo:'X',parentLotId:'missing',sourceEventId:1}]);
assert(ctx.buildLoteTraceReportPOS(broken.records.get('x'),broken,data).warnings.some(w=>w.includes('referencias')));
const circular=ctx.buildLoteTraceGraphPOS([{id:'x',parentLotId:'y'},{id:'y',parentLotId:'x'}]);
assert(ctx.buildLoteTraceReportPOS(circular.records.get('x'),circular,data).warnings.some(w=>w.includes('circular')));
assert.equal(JSON.stringify({current,archived}),before);assert.equal(writes,0);
console.log('OK históricos incompletos, errores, vínculos circulares y consulta sin escrituras');
const sheets=ctx.buildLoteTraceExportSheetsPOS(graph,data);
const wb=XLSX.utils.book_new();for(const sheet of sheets)XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet(sheet.rows),sheet.name);
const decoded=XLSX.read(XLSX.write(wb,{type:'buffer',bookType:'xlsx'}),{type:'buffer'});
const rows=XLSX.utils.sheet_to_json(decoded.Sheets['Ventas por lote'],{header:1,defval:''});
assert.equal(rows.filter(row=>row[0]==='2').length,1,'Exportación repite venta bajo cada origen');
assert.equal(rows.find(row=>row[0]==='2')[3],'MEZCLA');assert.equal(rows.find(row=>row[0]==='3')[7],-1);
assert(!rows.some(row=>row[0]==='6'));
const transfers=XLSX.utils.sheet_to_json(decoded.Sheets.Transferencias,{header:1});
assert.equal(transfers.filter(row=>row[0]==='001' && row[1]==='MEZCLA').length,1);
assert.equal(decoded.Sheets.Transferencias.A2.t,'s','Perdió los ceros iniciales');
assert.equal(writes,0);
console.log('OK XLSX real con transferencias, eventos y ventas sin duplicar los orígenes');
const analytics=fs.readFileSync(path.join(__dirname,'../analitica/script.js'),'utf8');
const analyticsContext=vm.createContext({window:{}});
vm.runInContext(analytics.slice(analytics.indexOf('  function analyticsLotDisplay('),analytics.indexOf('  function mergeLotCodesAnalytics(')),analyticsContext);
const codes=analyticsContext.saleLotCodesAnalytics({loteAllocations:[{loteId:'h',loteCodigo:'MEZCLA'},{loteId:'h',loteCodigo:'MEZCLA'}],loteCodigo:'MEZCLA',parentLotIds:['a','b']});
assert.deepEqual(clone(codes),['MEZCLA']);
console.log('OK Analítica conserva el lote vendido sin repetirlo por sus orígenes');
(async()=>{
 let closed=0,mode='',upgrades=0;
 ctx.window.indexedDB={open(name,version){
  assert.equal(name,'a33-pos');assert.equal(version,undefined);
  const request={};setTimeout(()=>{
   const transaction={objectStore(store){return {getAll(){const read={};setTimeout(()=>{read.result=clone(store==='sales'?sales:data.events);read.onsuccess();if(store==='events')transaction.oncomplete();},0);return read;}};}};
   request.result={objectStoreNames:{contains:name=>['sales','events'].includes(name)},transaction(names,kind){mode=kind;return transaction;},close(){closed++;}};request.onsuccess();
  },0);return request;
 }};
 const read=await ctx.readLoteTracePOSData();assert.equal(read.sales.length,sales.length);assert.equal(mode,'readonly');assert.equal(closed,1);assert.equal(writes,0);
 ctx.window.indexedDB={open(){const request={transaction:{abort(){upgrades++;}}};setTimeout(()=>{request.onupgradeneeded();request.onerror();},0);return request;}};
 await assert.rejects(ctx.readLoteTracePOSData(),/historial/);assert.equal(upgrades,1);assert.equal(writes,0);
 console.log('OK lectura POS readonly, conexión cerrada y apertura sin crear ni migrar bases');
 const backupSource=fs.readFileSync(path.join(__dirname,'../configuracion/script.js'),'utf8');
 const instrumented=backupSource.replace(/\}\)\(\);\s*$/,`window.__traceBackup={buildFullBackup};})();`);
 assert.notEqual(instrumented,backupSource);
 const values=new Map([['arcano33_lotes',JSON.stringify(current)],['arcano33_lotes_archived',JSON.stringify(archived)]]);
 const backupStorage={get length(){return values.size;},key:i=>[...values.keys()][i]??null,getItem:key=>values.get(key)??null};
 const backupDocument={addEventListener(){}};
 const backupWindow={localStorage:backupStorage,document:backupDocument,A33Notice:{show(){},finish(){}}};
 const backupContext=vm.createContext({window:backupWindow,document:backupDocument,indexedDB:{databases:async()=>[]},console,Blob,URL,URLSearchParams,setTimeout,clearTimeout});
 vm.runInContext(instrumented,backupContext);
 const backup=await backupWindow.__traceBackup.buildFullBackup();
 for(const key of values.keys())assert.equal(backup.backup.data.localStorage[key],values.get(key));
 console.log('OK respaldo íntegro de vínculos multiorigen activos y archivados, sin cambiar formato');
})().catch(error=>{console.error(error);process.exitCode=1;});
