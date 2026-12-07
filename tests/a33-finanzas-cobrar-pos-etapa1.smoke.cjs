'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../finanzas/script.js'), 'utf8');
const section = source.slice(source.indexOf('const COBRAR_CUSTOMERS_KEY'), source.indexOf('function cobrarLineRow'));
const nodes = Object.fromEntries(['cobrar-tbody','cobrar-count','cobrar-history-tbody','cobrar-history-count','cobrar-pos-status'].map(id => [id, {}]));
const sales = [
  {id:1, seqId:15, payment:'credito', customer:'Ana', total:100, eventId:9, date:'2025-01-02', creditPaidAmount:20,
    creditPayments:[{id:'p',amount:20},{id:'p',amount:20},{id:'reversed',amount:50,isReversed:true}]},
  {id:2,payment:'Crédito cliente',customer:'Ana',total:30,eventId:9},
  {id:3,payment:'credito',customer:'Beto',total:50,creditPaidAmount:50},
  ...['ANULADA','REVERSED','DELETED'].map((status,i)=>({id:4+i,payment:'credito',total:90,status})),
  {id:8,payment:'efectivo',total:99}, {id:9,payment:'credito',total:90,courtesy:true}
];
const cash = [{movements:[{id:'cash',creditSaleId:1,amount:20},{id:'cash',creditSaleId:1,amount:20},{id:'rev',creditSaleId:1,amount:50,reversed:true}]}];
const manual = [{id:'m1',groupKey:'manual:ana',customerName:'Ana',amount:10,status:'PENDING',dueDate:'2026-11-19'},
  {id:'m2',customerName:'Beto',amount:12,status:'PAID'}];
const before = JSON.stringify({sales,cash,manual});
let closed = 0;
let fail = false;
const ctx = {console:{warn(){}}, Intl, Date, Map, Set, Number, String, Promise,
  document:{getElementById:id=>nodes[id]},
  localStorage:{getItem:()=> '[]'}, window:{},
  finGetAll:async name=>{assert.equal(name,'receivableItems');return manual;},
  finOpenPosDashboardReadonly:async()=>({objectStoreNames:{contains:()=>true},close(){closed++;}}),
  finReadDashboardRows:async(_,name)=>{if(fail) throw Error('unavailable');return {sales,cashV2:cash,events:[{id:9,name:'Evento cerrado',closedAt:'2025-02-01'}]}[name];}
};
vm.createContext(ctx);vm.runInContext(section,ctx);
(async()=>{
  await ctx.cobrarLoad();
  const groups=ctx.cobrarDisplayGroups();
  assert.equal(groups.length,1);assert.equal(groups[0].total,120);assert.equal(groups[0].count,3);
  assert.equal(groups[0].pos[0].paid,20);assert.equal(groups[0].pos[0].balance,80);
  assert.match(nodes['cobrar-tbody'].innerHTML,/Evento cerrado/);
  assert.match(nodes['cobrar-tbody'].innerHTML,/Cobrar en POS/);
  assert.match(nodes['cobrar-tbody'].innerHTML,/cobrar-edit/);
  assert.match(nodes['cobrar-history-tbody'].innerHTML,/Beto/);
  await ctx.cobrarLoad();assert.equal(ctx.cobrarDisplayGroups()[0].total,120);
  nodes['cobrar-search']={value:'nobody'};ctx.cobrarRender();assert.match(nodes['cobrar-tbody'].innerHTML,/No hay coincidencias/);
  nodes['cobrar-search'].value='';
  sales[0].creditPaidAmount=100;await ctx.cobrarLoad();assert.equal(ctx.cobrarDisplayGroups()[0].total,40);
  sales[0].creditPaidAmount=20;
  assert.equal(JSON.stringify({sales,cash,manual}),before,'reading must not mutate operational data');
  fail=true;await ctx.cobrarLoad();assert.match(nodes['cobrar-pos-status'].textContent,/listado está incompleto/);
  assert.equal(ctx.cobrarDisplayGroups()[0].total,10);assert.equal(closed,4);
  assert.equal(ctx.cobrarEscape('<img onerror="x">'),'&lt;img onerror=&quot;x&quot;&gt;');
  console.log('PASS: closed events, balances, deduplication, reversals, grouping, manual history/actions, search, refresh, read-only data and failure notice.');
})().catch(error=>{console.error(error);process.exitCode=1;});
