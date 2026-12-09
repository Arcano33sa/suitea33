/* Base de asignaciones POS. Cálculo puro: no lee ni escribe almacenamiento.
 * E1: todavía no se carga en los módulos; integración en etapas posteriores.
 * producedItems debe contener la producción ORIGINAL con productId estable y qty.
 * No pasar disponibilidadPOS ni saldos de eventos como producción.
 */
(function(root){
  'use strict';
  const copy = value => JSON.parse(JSON.stringify(value));
  const id = value => String(value ?? '').trim();
  function qty(value){
    if (value === null || value === '' || typeof value === 'boolean') throw new Error('Cantidad inválida.');
    const n = Number(value);
    if (!Number.isSafeInteger(n) || n < 0) throw new Error('Cantidad inválida.');
    return n;
  }
  function quantities(items){
    if (!Array.isArray(items)) throw new Error('Detalle de productos inválido.');
    const result = Object.create(null);
    for (const item of items){
      const key = id(item.productId);
      if (!key || Object.hasOwn(result, key)) throw new Error('Producto ausente o duplicado.');
      Object.defineProperty(result, key, {value:qty(item.qty), enumerable:true, writable:true});
    }
    return result;
  }
  function entries(lote, produced){
    if (lote.posAssignments != null){
      if (lote.posAssignments.schema !== 1 || !Array.isArray(lote.posAssignments.entries)) throw new Error('Contrato de asignaciones desconocido.');
      return copy(lote.posAssignments.entries);
    }
    // Un lote histórico asignado reservó TODO el lote, aun sin snapshot.
    // Nunca interpretar su remanente sin vender como disponible para otra carga.
    if (!id(lote.assignedEventId)){
      if (id(lote.assignedEventName) || ['EN_EVENTO','EN EVENTO','CERRADO'].includes(id(lote.status).toUpperCase())) throw new Error('Lote histórico sin evento identificable.');
      return [];
    }
    return [{id:id(lote.assignedCargaId) || 'legacy', eventId:id(lote.assignedEventId), eventName:id(lote.assignedEventName), items:Object.entries(produced).map(([productId, value]) => ({productId, qty:value})), legacy:true}];
  }
  function balance(lote, producedItems){
    const produced = quantities(producedItems);
    const ledger = entries(lote, produced);
    const reserved = Object.assign(Object.create(null), Object.fromEntries(Object.keys(produced).map(key => [key, 0])));
    const events = new Map();
    const seen = new Set();
    for (const entry of ledger){
      const entryId = id(entry.id), eventId = id(entry.eventId);
      if (!entryId || !eventId || seen.has(entryId)) throw new Error('Asignación inválida o duplicada.');
      seen.add(entryId);
      if (entry.reversed === true) continue;
      const assigned = quantities(entry.items);
      if (!events.has(eventId)) events.set(eventId, {eventId, eventName:id(entry.eventName), assigned:Object.create(null), remaining:Object.create(null), snapshotPending:false});
      const event = events.get(eventId);
      for (const [key, value] of Object.entries(assigned)){
        if (!Object.hasOwn(produced, key)) throw new Error('Producto ajeno a la producción.');
        reserved[key] += value;
        if (!Number.isSafeInteger(reserved[key]) || reserved[key] > produced[key]) throw new Error('Asignación superior a la producción.');
        Object.defineProperty(event.assigned, key, {value:(event.assigned[key] || 0) + value, enumerable:true, configurable:true});
      }
    }
    for (const event of events.values()){
      const snapshot = lote.eventUsage?.[event.eventId];
      // Los snapshots son por evento, NO por carga: sumar las cargas antes de
      // leerlos evita duplicar restantes cuando se abastece X varias veces.
      if (snapshot && snapshot.remainingByProductId && typeof snapshot.remainingByProductId === 'object' && !Array.isArray(snapshot.remainingByProductId)){
        for (const [key, value] of Object.entries(snapshot.remainingByProductId)){
          Object.defineProperty(event.remaining, key, {value:qty(value), enumerable:true, writable:true, configurable:true});
        }
      } else {
        event.remaining = Object.assign(Object.create(null), event.assigned);
        event.snapshotPending = true;
      }
      // Los snapshots modernos ya descuentan lo transferido a hijos.
      if (!snapshot?.transferenciaHijoAplicada){
        for (const transfer of (lote.transferenciasHijos || [])){
          if (id(transfer.sourceEventId) !== event.eventId) continue;
          for (const item of (transfer.productos || [])){
            const key = id(item.productId);
            if (!Object.hasOwn(event.remaining, key)) throw new Error('Transferencia sin saldo identificable.');
            event.remaining[key] = Math.max(0, event.remaining[key] - qty(item.cantidad ?? item.unidades));
          }
        }
      }
    }
    const eventRows = Array.from(events.values());
    const keys = new Set([...Object.keys(produced), ...eventRows.flatMap(event => Object.keys(event.remaining))]);
    const products = Array.from(keys, productId => {
      const unassigned = (produced[productId] || 0) - (reserved[productId] || 0);
      const inEvents = eventRows.reduce((sum, event) => sum + (event.remaining[productId] || 0), 0);
      return {productId, produced:produced[productId] || 0, unassigned, inEvents, remaining:unassigned + inEvents};
    });
    return {products, events:eventRows, remainingTotal:products.reduce((sum, row) => sum + row.remaining, 0), snapshotPending:eventRows.some(event => event.snapshotPending)};
  }
  function prepareAssignment(lote, producedItems, request){
    if (id(lote.status).toUpperCase() === 'CERRADO') throw new Error('Lote cerrado.');
    const before = balance(lote, producedItems);
    // No habilitar una nueva carga sobre un saldo de consumo incompleto.
    if (before.snapshotPending) throw new Error('Primero sincroniza el consumo de los eventos.');
    const requested = quantities(request.items);
    if (!Object.values(requested).some(value => value > 0)) throw new Error('Selecciona al menos una unidad.');
    for (const [key, value] of Object.entries(requested)){
      const row = before.products.find(product => product.productId === key);
      if (!row || value > row.unassigned) throw new Error('Cantidad superior al saldo sin asignar.');
    }
    const ledger = entries(lote, quantities(producedItems));
    const entry = {id:id(request.id), eventId:id(request.eventId), eventName:id(request.eventName), items:copy(request.items)};
    if (!entry.id || !entry.eventId || ledger.some(previous => previous.id === entry.id)) throw new Error('Identidad de carga o evento inválida.');
    ledger.push(entry);
    // Devuelve una propuesta; el llamador deberá guardar junto a las entradas
    // de inventario, con control de concurrencia y recuperación ante fallos.
    return {schema:1, entries:ledger};
  }
  const api = Object.freeze({balance, prepareAssignment});
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.A33LotAssignments = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
