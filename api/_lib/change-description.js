'use strict';
// Resúmenes funcionales generados por el servidor, sin mostrar claves técnicas ni datos privados.
const STORES = {
  'pos.sales': ['POS', 'venta', 100], 'pos.dailyClosures': ['POS', 'cierre diario', 90],
  'pos.summaryArchives': ['POS', 'archivo de período', 85], 'pos.events': ['POS', 'evento', 60],
  'pos.inventory': ['POS', 'movimiento de inventario', 50], 'pos.reempaques': ['POS', 'reempaque', 65],
  'pos.cashV2': ['POS', 'registro de caja', 70], 'pos.cashv2hist': ['POS', 'historial de caja', 50],
  'pos.cashv2snap': ['POS', 'resumen de caja', 50], 'pos.dayLocks': ['POS', 'bloqueo de día', 50],
  'pos.products': ['Catálogos', 'producto', 60], 'pos.extras': ['Catálogos', 'extra', 60],
  'pos.banks': ['Catálogos', 'banco', 60], 'pos.rawMaterials': ['Catálogos', 'materia prima', 60],
  'fin.accounts': ['Finanzas', 'cuenta contable', 60], 'fin.financialAccounts': ['Finanzas', 'cuenta financiera', 60],
  'fin.internalTransfers': ['Finanzas', 'transferencia', 70], 'fin.journalEntries': ['Finanzas', 'asiento contable', 60],
  'fin.journalLines': ['Finanzas', 'detalle contable', 40], 'fin.payableItems': ['Finanzas', 'cuenta por pagar', 60],
  'fin.receivableItems': ['Finanzas', 'cuenta por cobrar', 60], 'fin.receipts': ['Finanzas', 'recibo', 60],
  'fin.posDailyCloseImports': ['Finanzas', 'cierre POS importado', 80], 'fin.settings': ['Finanzas', 'ajuste', 50],
  'fin.suppliers': ['Finanzas', 'proveedor', 60]
};
async function describeRecords(tx, ops){
  const sorted = ops.slice().sort((a, b) => (STORES[b.store]?.[2] || 0) - (STORES[a.store]?.[2] || 0));
  const p = sorted[0];
  const [module, noun, priority] = STORES[p.store] || ['Suite', 'registro compartido', 0];
  let verb = p.op === 'delete' ? 'eliminó' : p.op === 'clear' ? 'vació' : 'actualizó';
  if (p.op === 'put'){
    const row = (await tx.execute({ sql: 'SELECT deleted FROM records WHERE store = ? AND id = ?', args: [p.store, p.id] })).rows[0];
    if (!row || Number(row.deleted)) verb = 'registró';
  }
  const count = ops.filter(o => o.store === p.store && o.op === p.op).length;
  const summary = p.op === 'clear' ? 'vació los registros de ' + noun + ' en ' + module
    : count > 1 ? verb + ' ' + count + ' registros de ' + noun + ' en ' + module
    : verb + ' ' + (['venta', 'transferencia', 'cuenta contable', 'cuenta financiera', 'cuenta por pagar', 'cuenta por cobrar', 'materia prima'].includes(noun) ? 'una ' : 'un ') + noun + ' en ' + module;
  return { summary, priority: priority + (verb === 'registró' ? 1 : 0) };
}
function describeKey(key, deleted){
  let module = 'Suite';
  if (/inventario/i.test(key)) module = 'Inventario';
  else if (/lotes/i.test(key)) module = 'Lotes';
  else if (/pedidos/i.test(key)) module = 'Pedidos';
  else if (/agenda/i.test(key)) module = 'Agenda';
  else if (/(finanzas|finance)/i.test(key)) module = 'Finanzas';
  else if (/(identity|appearance|currency|report|config)/i.test(key)) module = 'Configuración';
  else if (/(pos|customer|cliente)/i.test(key)) module = 'POS';
  return { summary: (deleted ? 'eliminó datos compartidos de ' : 'actualizó datos compartidos de ') + module, priority: 10 };
}
module.exports = { describeRecords, describeKey };
