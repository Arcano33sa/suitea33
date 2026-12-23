'use strict';
// El dispositivo es una etiqueta declarada por el cliente, no una credencial.
// Usuario y momento siempre se obtienen en el servidor.
const { randomUUID } = require('node:crypto');
async function changeOrigin(tx, req, actorId, at, change){
  let client = {};
  try{ client = JSON.parse(decodeURIComponent(req && req.headers && req.headers['x-a33-origin'] || '{}')) || {}; }catch(_){ }
  const text = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : null;
  const deviceId = text(client.deviceId, 100);
  const tabId = text(client.tabId, 100);
  const operationId = text(client.operationId, 120);
  // Solo etiquetas funcionales conocidas; nunca se acepta texto libre como descripción.
  if (operationId && operationId.indexOf('sale.create:') === 0) change = { summary: 'registró una venta en POS', priority: 110 };
  if (operationId && operationId.indexOf('purchase.create:') === 0) change = { summary: 'registró una venta de varios productos en POS', priority: 110 };
  const user = (await tx.execute({ sql: 'SELECT name FROM users WHERE id = ?', args: [actorId] })).rows[0];
  return {
    deviceId: deviceId && /^[A-Za-z0-9_.:-]+$/.test(deviceId) ? deviceId : null,
    deviceName: text(client.deviceName, 80) || null,
    tabId: tabId && /^[A-Za-z0-9_.:-]+$/.test(tabId) ? tabId : null,
    userId: actorId, userName: user ? String(user.name) : null, at,
    operationId: operationId && /^[A-Za-z0-9_.:-]+$/.test(operationId) ? operationId : randomUUID(),
    change: change || null
  };
}
module.exports = { changeOrigin };
