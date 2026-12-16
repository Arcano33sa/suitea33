'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'pedidos/script.js'), 'utf8');


const document={getElementById(){return null;},querySelectorAll(){return [];},addEventListener(){}};
const context=vm.createContext({window:{document,addEventListener(){},location:{origin:'https://example.test'}},document,navigator:{},console,setTimeout,clearTimeout});
vm.runInContext(source,context);
const expected=['20261218T150000Z','20261223T203000Z','20261225T141500Z'];
const fixture={id:'avisos-e2',codigo:'PR-20261225-001',fechaEntrega:'2026-12-25',customerName:'Cliente prueba',items:[],avisosCalendario:[{diasAntes:7,hora:'09:00'},{diasAntes:2,hora:'14:30'},{diasAntes:0,hora:'08:15'}]};
function run(order,fn){context.fixture=JSON.parse(JSON.stringify(order));return vm.runInContext(fn+'(fixture)',context);}
for(const fn of ['createQuickOrderICSPED','createICSEventFromPedido']){
  const before=JSON.stringify(fixture);
  const content=run(fixture,fn);
  assert.equal((content.match(/BEGIN:VALARM/g)||[]).length,3);
  for(const trigger of expected)assert.ok(content.includes('TRIGGER;VALUE=DATE-TIME:'+trigger));
  assert.ok(content.includes('DTSTART;VALUE=DATE:20261225'));
  assert.ok(content.includes('DTEND;VALUE=DATE:20261226'));
  assert.ok(content.includes('UID:avisos-e2@arcano33'));
  assert.ok(content.endsWith('END:VCALENDAR\r\n'));
  assert.equal(JSON.stringify(context.fixture),before,'Exportar no modifica el pedido');
  for(const avisos of [undefined,[]])assert.ok(!run({...fixture,avisosCalendario:avisos},fn).includes('VALARM'));
  for(const avisos of [null,[{diasAntes:-1,hora:'09:00'}],[{diasAntes:0,hora:'25:00'}],Array(4).fill(fixture.avisosCalendario[0]),[{diasAntes:Number.MAX_SAFE_INTEGER,hora:'09:00'}]])assert.equal(run({...fixture,avisosCalendario:avisos},fn),null);
  assert.equal(run({...fixture,fechaEntrega:'2026-02-31'},fn),null);
  for(const [date,dias,hora,expected] of [
    ['2027-01-01',7,'09:00','20261225T150000Z'],
    ['2028-03-01',1,'00:00','20280229T060000Z'],
    ['2026-03-01',1,'23:59','20260301T055900Z'],
    ['2026-12-31',0,'23:59','20270101T055900Z']
  ])assert.ok(run({...fixture,fechaEntrega:date,avisosCalendario:[{diasAntes:dias,hora}]},fn).includes('TRIGGER;VALUE=DATE-TIME:'+expected));
}
// La conversión debe ser idéntica aunque el proceso use otra zona horaria.
const originalTZ=process.env.TZ;
try{
  for(const zone of ['America/Managua','America/New_York','Asia/Tokyo']){
    process.env.TZ=zone;
    for(const fn of ['createQuickOrderICSPED','createICSEventFromPedido'])for(const trigger of expected)assert.ok(run(fixture,fn).includes('TRIGGER;VALUE=DATE-TIME:'+trigger));
  }
}finally{if(originalTZ===undefined)delete process.env.TZ;else process.env.TZ=originalTZ;}
console.log('PASS avisos E2: ambos ICS, tres alarmas, UTC desde Nicaragua, cambio de mes/año, bisiesto, zona independiente, históricos, valores inválidos y sin mutar pedidos.');
