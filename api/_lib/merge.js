'use strict';
/*
  Suite A33 — combinación de 3 vías (base, local, servidor) para registros. Etapa 8.
  Mismo algoritmo que mergeValues de assets/js/a33-sync.js (las pruebas verifican que ambos
  den lo mismo):
  - listas de objetos con id único → se combinan por id (agregados, ediciones y borrados de
    ambos lados; si un lado borró y el otro editó, se conserva la edición);
  - objetos → propiedad por propiedad;
  - valores simples que cambiaron en ambos lados → gana "local" (el último en escribir).
*/
const ID_FIELDS = ['id', 'uid', 'productId', 'codigo', 'key'];

function same(a, b){ return JSON.stringify(a) === JSON.stringify(b); }
function isObj(x){ return !!x && typeof x === 'object' && !Array.isArray(x); }
function has(o, k){ return Object.prototype.hasOwnProperty.call(o, k); }

function idField(arrays){
  for (const field of ID_FIELDS){
    const ok = arrays.every(arr => {
      if (!Array.isArray(arr)) return true;
      const seen = new Set();
      return arr.every(it => {
        if (!isObj(it) || it[field] == null || it[field] === '') return false;
        const id = String(it[field]);
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      });
    });
    if (ok && arrays.some(a => Array.isArray(a) && a.length)) return field;
  }
  return null;
}

function indexBy(arr, field){
  const m = {};
  (arr || []).forEach(it => { m[String(it[field])] = it; });
  return m;
}

function mergeValues(base, local, server){
  if (same(local, server)) return local;
  if (base !== undefined){
    if (same(local, base)) return server;
    if (same(server, base)) return local;
  }
  if (Array.isArray(local) && Array.isArray(server) && (base === undefined || Array.isArray(base))){
    const field = idField([base, local, server]);
    if (!field) return local;
    const b = base === undefined ? null : indexBy(base, field);
    const l = indexBy(local, field);
    const s = indexBy(server, field);
    const out = [];
    server.forEach(it => {
      const id = String(it[field]);
      if (has(l, id)) out.push(mergeValues(b && has(b, id) ? b[id] : undefined, l[id], it));
      else if (b && has(b, id)){ if (!same(b[id], it)) out.push(it); }
      else out.push(it);
    });
    local.forEach(it => {
      const id = String(it[field]);
      if (has(s, id)) return;
      if (b && has(b, id)){ if (!same(b[id], it)) out.push(it); return; }
      out.push(it);
    });
    return out;
  }
  if (isObj(local) && isObj(server) && (base === undefined || isObj(base))){
    const result = {};
    const keys = new Set([...Object.keys(server), ...Object.keys(local), ...(base ? Object.keys(base) : [])]);
    for (const k of keys){
      const inL = has(local, k);
      const inS = has(server, k);
      const inB = !!base && has(base, k);
      if (inL && inS){ result[k] = mergeValues(inB ? base[k] : undefined, local[k], server[k]); continue; }
      if (inL){ if (!(inB && same(base[k], local[k]))) result[k] = local[k]; continue; }
      if (inS){ if (!(inB && same(base[k], server[k]))) result[k] = server[k]; }
    }
    return result;
  }
  return local;
}

module.exports = { mergeValues };
