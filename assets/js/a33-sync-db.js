/*
  Suite A33 — A33SyncDb: almacenes de IndexedDB compartidos a través del servidor
  (Etapa 7 del refactor SQLite: catálogos de a33-pos).

  Los módulos siguen usando IndexedDB igual que siempre; IndexedDB queda como copia local:

  1. Al abrir la base (antes de que el módulo lea): se crea una transacción de escritura que
     reenvía lo pendiente y aplica lo que cambió en el servidor (todo, la primera vez). Los
     registros locales nunca se suben como siembra. IndexedDB ejecuta las transacciones en
     orden de creación, así que las lecturas del módulo ven los datos del servidor.
     Primera vez que el navegador abre esta versión (limpieza de a33-sync.js): en esa misma
     transacción se vacían todos los almacenes de la base, también los locales (meta,
     posRemindersIndex), porque los datos de la versión anterior ya no son válidos.
  2. put/add/delete/clear (y cursor.update/delete) en los almacenes compartidos se envían al
     servidor cuando la transacción del módulo termina bien (si aborta, no se envía nada).
     Por registro, gana el último en escribir; la bitácora del servidor guarda antes/después.
  3. Registros nuevos de almacenes autoincrementales: el id sale de un bloque reservado en el
     servidor para esta pestaña (nunca choca con otro dispositivo ni con otra pestaña).
  4. Cada 30 s y al volver a la pestaña trae cambios de otros dispositivos y avisa.

  Requiere a33-sync.js (dispositivo, avisos y bloqueo de página).
*/
(function(g){
  'use strict';

  if (!g.indexedDB || !g.IDBFactory || !g.IDBObjectStore || !g.XMLHttpRequest || !g.A33Sync) return;
  var sync = g.A33Sync;
  var doc = g.document;
  var ls = g.localStorage;
  var origGet = g.Storage.prototype.getItem;
  var origSet = g.Storage.prototype.setItem;

  // Base local → prefijo en el servidor y almacenes compartidos.
  var SHARED = {
    // Etapa 7: catálogos. Etapa 8: eventos, ventas, inventario, reempaques y archivos de período
    // (cerrar período archiva y vacía ventas/inventario: el archivo debe viajar con ellas).
    // Etapa 9: caja (cashV2 + historial + fotos) y cierres (bloqueos y cierres diarios).
    'a33-pos': { prefix: 'pos', stores: ['products', 'extras', 'banks', 'rawMaterials',
      'events', 'sales', 'inventory', 'reempaques', 'summaryArchives',
      'cashV2', 'cashv2hist', 'cashv2snap', 'dayLocks', 'dailyClosures'] },
    // Etapa 10: Finanzas completa.
    'finanzasDB': { prefix: 'fin', stores: ['accounts', 'financialAccounts', 'internalTransfers', 'journalEntries',
      'journalLines', 'payableItems', 'posDailyCloseImports', 'receipts', 'receivableItems', 'settings', 'suppliers'] }
  };

  var K_SEQ = 'a33_db_seq_v1';
  // Pendientes por pestaña (varias pestañas del mismo dispositivo no se pisan la lista).
  var K_PENDING = 'a33_db_pendientes_v1';
  var TAB_ID = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  var K_PENDING_TAB = K_PENDING + ':' + TAB_ID;
  var POLL_MS = 30000;
  // Bloque de ids por pestaña, solo en memoria: localStorage se propaga con retraso entre
  // pestañas de procesos distintos, así que compartirlo podría repetir ids. Al cerrar la
  // pestaña se pierde el resto del bloque (huecos en la numeración, nunca choques).
  var LEASE_SIZE = 20;
  var CHUNK_BYTES = 2.5 * 1024 * 1024; // por petición (tope de Vercel: 4,5 MB)
  var CHUNK_OPS = 1500;
  var K_CLEAN = 'a33_dispositivo_limpieza_v1'; // la escribe a33-sync.js: { idb: [bases por vaciar] }

  var F = g.IDBFactory.prototype;
  var OS = g.IDBObjectStore.prototype;
  var CUR = g.IDBCursor ? g.IDBCursor.prototype : null;
  var orig = {
    open: F.open,
    get: OS.get,
    put: OS.put,
    add: OS.add,
    del: OS['delete'],
    clear: OS.clear,
    curUpdate: CUR ? CUR.update : null,
    curDelete: CUR ? CUR['delete'] : null
  };

  function readJson(key, fallback){
    try{ var v = JSON.parse(origGet.call(ls, key)); return v == null ? fallback : v; }catch(_){ return fallback; }
  }
  function writeJson(key, value){ try{ origSet.call(ls, key, JSON.stringify(value)); }catch(_){ } }

  var state = {
    seq: readJson(K_SEQ, {}),            // { base: seq }
    pending: [],                         // [ [ops de una transacción], ... ] de esta pestaña
    ids: {},                             // { 'pos.products': { next, end } } de esta pestaña
    localMax: {},                        // { 'pos.products': id numérico más alto visto }
    hydrated: {},                        // { base: true } por página
    applying: 0,                         // escrituras propias (no se capturan)
    active: {},                          // { base: true } si la sincronización inicial funcionó
    flushing: false,
    retryMs: 0,
    conflicts: []                        // cambios del servidor que no se pudieron aplicar aquí
  };
  if (!Array.isArray(state.pending)) state.pending = [];
  function saveSeq(){ writeJson(K_SEQ, state.seq); }
  function savePending(){
    if (state.pending.length) writeJson(K_PENDING_TAB, state.pending);
    else { try{ g.Storage.prototype.removeItem.call(ls, K_PENDING_TAB); }catch(_){ } }
  }
  // Al abrir: se adoptan los pendientes que dejaron pestañas ya cerradas (o en curso: reenviar
  // es inocuo porque las escrituras son idempotentes y las ediciones llevan base).
  function adoptPending(){
    var keys = [];
    for (var i = 0; i < ls.length; i++){
      var k = ls.key(i);
      if (k === K_PENDING || (k && k.indexOf(K_PENDING + ':') === 0 && k !== K_PENDING_TAB)) keys.push(k);
    }
    keys.forEach(function(k){
      var list = readJson(k, []);
      if (Array.isArray(list)) list.forEach(function(ops){ if (Array.isArray(ops) && ops.length) state.pending.push(ops); });
      try{ g.Storage.prototype.removeItem.call(ls, k); }catch(_){ }
    });
    savePending();
  }

  function sharedInfo(dbName, storeName){
    var cfg = SHARED[dbName];
    if (!cfg || cfg.stores.indexOf(storeName) < 0) return null;
    return { base: dbName, store: cfg.prefix + '.' + storeName };
  }
  function serverStores(dbName){ return SHARED[dbName].stores.map(function(s){ return SHARED[dbName].prefix + '.' + s; }); }
  // La posición de sincronización depende de la lista de almacenes: si una etapa agrega
  // almacenes, el dispositivo repite la primera sincronización (recibe todo).
  function seqKey(base){ return base + '|' + serverStores(base).join(','); }
  function localStoreName(serverStore){ return serverStore.slice(serverStore.indexOf('.') + 1); }

  function snapshot(value){
    try{ return JSON.parse(JSON.stringify(value)); }catch(_){ return null; }
  }
  function noteId(store, id){
    if (typeof id === 'number' && isFinite(id) && id > (state.localMax[store] || 0)) state.localMax[store] = id;
  }

  // ---------- red ----------
  function xhrSync(url, body, operation){
    try{
      var x = new g.XMLHttpRequest();
      x.open('POST', url, false);
      x.setRequestHeader('Accept', 'application/json');
      x.setRequestHeader('Content-Type', 'application/json');
      if (url === '/api/records/write') x.setRequestHeader('X-A33-Origin', sync.originHeader(operation));
      x.send(JSON.stringify(body));
      var data = {};
      try{ data = x.responseText ? JSON.parse(x.responseText) : {}; }catch(_){ data = {}; }
      return { status: x.status, data: data || {} };
    }catch(_){ return { status: 0, data: {} }; }
  }
  function post(url, body, operation){
    return g.fetch(url, { method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Accept': 'application/json', 'Content-Type': 'application/json', 'X-A33-Origin': sync.originHeader(operation) }, body: JSON.stringify(body) })
      .then(function(res){ return res.text().then(function(t){ var d = {}; try{ d = t ? JSON.parse(t) : {}; }catch(_){ } return { status: res.status, data: d || {} }; }); },
        function(){ return { status: 0, data: {} }; });
  }

  // ---------- ids nuevos ----------
  function nextId(store){
    var lease = state.ids[store];
    // Bloque nuevo si se agotó o si su siguiente id ya existe en este dispositivo.
    if (!lease || !(lease.next <= lease.end) || lease.next <= (state.localMax[store] || 0)){
      var r = xhrSync('/api/records/ids', { store: store, count: LEASE_SIZE, minimum: state.localMax[store] || 0 });
      if (r.status !== 200 || !(Number(r.data.start) >= 1)){
        throw new (g.DOMException || Error)('No se pudo reservar un id en el servidor. Revisa la conexión e intenta de nuevo.', 'DataError');
      }
      lease = { next: Number(r.data.start), end: Number(r.data.end) };
    }
    var id = lease.next;
    lease.next = id + 1;
    state.ids[store] = lease;
    noteId(store, id);
    return id;
  }

  // Contador del servidor (p. ej. consecutivo de ventas por evento). minimum = último valor
  // conocido localmente. Devuelve el siguiente número, único entre dispositivos.
  function reservar(counter, minimum){
    var r = xhrSync('/api/records/ids', { store: counter, count: 1, minimum: Number(minimum) || 0 });
    if (r.status === 401 && g.A33Cuenta) g.A33Cuenta.irAEntrar();
    if (r.status !== 200 || !(Number(r.data.start) >= 1)) throw new Error('No se pudo reservar el consecutivo en el servidor. Revisa la conexión e intenta de nuevo.');
    return Number(r.data.start);
  }

  // Parte una lista de operaciones en tandas que caben en una petición.
  function chunkOps(ops){
    var out = [];
    var cur = [];
    var bytes = 0;
    ops.forEach(function(op){
      var size = JSON.stringify(op).length * 2;
      if (cur.length && (bytes + size > CHUNK_BYTES || cur.length >= CHUNK_OPS)){ out.push(cur); cur = []; bytes = 0; }
      cur.push(op); bytes += size;
    });
    if (cur.length) out.push(cur);
    return out;
  }

  // ---------- captura de escrituras ----------
  var txOps = new g.WeakMap();
  var txOperations = new g.WeakMap();
  function setOperation(tx, operation){ if (operation) txOperations.set(tx, operation); }

  function opsFor(tx){
    var list = txOps.get(tx);
    if (list) return list;
    list = [];
    if (!txOperations.has(tx)) txOperations.set(tx, sync.currentOperation() || sync.newOperation());
    txOps.set(tx, list);
    tx.addEventListener('complete', function(){
      var ops = list.filter(Boolean); // sin las operaciones que fallaron
      if (!ops.length) return;
      ops.forEach(function(op){ op._a33Operation = txOperations.get(tx); });
      // Transacciones muy grandes (p. ej. importar un respaldo) se envían en varias tandas.
      chunkOps(ops).forEach(function(c){ state.pending.push(c); });
      savePending();
      scheduleFlush(0);
    });
    return list;
  }
  function infoOfStore(store){
    try{ return sharedInfo(store.transaction.db.name, store.name); }catch(_){ return null; }
  }
  function capture(store, request, makeOp){
    var info = infoOfStore(store);
    if (!info || state.applying) return request;
    var list = opsFor(store.transaction);
    var slot = list.length;
    list.push(null); // conserva el orden aunque los éxitos lleguen en otro orden
    request.addEventListener('success', function(){
      var op = makeOp(info, request);
      if (op) list[slot] = op;
    });
    return request;
  }

  function wrapPut(method){
    return function(value, key){
      var info = infoOfStore(this);
      if (!info || state.applying) return method.apply(this, arguments);
      var v = value;
      if (this.autoIncrement && typeof this.keyPath === 'string' && this.keyPath && key === undefined &&
          v && typeof v === 'object' && (v[this.keyPath] === undefined || v[this.keyPath] === null)){
        v = (typeof g.structuredClone === 'function') ? g.structuredClone(value) : snapshot(value);
        v[this.keyPath] = nextId(info.store);
      }
      var data = snapshot(v);
      var keyPath = this.keyPath;
      // Cómo estaba el registro antes (misma transacción, se lee antes de escribir): permite al
      // servidor combinar si otro dispositivo lo cambió mientras tanto.
      var knownKey = arguments.length > 1 ? key : (typeof keyPath === 'string' && keyPath && v && typeof v === 'object' ? v[keyPath] : undefined);
      var beforeReq = null;
      if (knownKey !== undefined && knownKey !== null){ try{ beforeReq = orig.get.call(this, knownKey); }catch(_){ beforeReq = null; } }
      var req = arguments.length > 1 ? method.call(this, v, key) : method.call(this, v);
      return capture(this, req, function(inf, r){
        var id = r.result;
        noteId(inf.store, id);
        if (data && typeof keyPath === 'string' && keyPath) data[keyPath] = id;
        if (!data) return null;
        var op = { op: 'put', store: inf.store, id: id, data: data };
        var before = beforeReq && beforeReq.readyState === 'done' ? beforeReq.result : undefined;
        if (before != null){ var b = snapshot(before); if (b) op.base = b; }
        return op;
      });
    };
  }
  OS.put = wrapPut(orig.put);
  OS.add = wrapPut(orig.add);
  OS['delete'] = function(key){
    var info = infoOfStore(this);
    if (!info || state.applying) return orig.del.apply(this, arguments);
    var isRange = g.IDBKeyRange && key instanceof g.IDBKeyRange;
    var req = orig.del.apply(this, arguments);
    if (isRange){
      if (g.console) g.console.warn('[A33SyncDb] Borrado por rango no se sincroniza:', info.store);
      return req;
    }
    return capture(this, req, function(inf){ return { op: 'delete', store: inf.store, id: key }; });
  };
  OS.clear = function(){
    var info = infoOfStore(this);
    var req = orig.clear.apply(this, arguments);
    if (!info || state.applying) return req;
    return capture(this, req, function(inf){ return { op: 'clear', store: inf.store }; });
  };
  if (CUR && orig.curUpdate){
    var cursorStore = function(cursor){
      var src = cursor.source;
      return (g.IDBIndex && src instanceof g.IDBIndex) ? src.objectStore : src;
    };
    CUR.update = function(value){
      var store = cursorStore(this);
      var info = store && infoOfStore(store);
      if (!info || state.applying) return orig.curUpdate.apply(this, arguments);
      var data = snapshot(value);
      var base = snapshot(this.value);
      var id = this.primaryKey;
      var req = orig.curUpdate.apply(this, arguments);
      return capture(store, req, function(inf){
        if (!data) return null;
        var op = { op: 'put', store: inf.store, id: id, data: data };
        if (base) op.base = base;
        return op;
      });
    };
    CUR['delete'] = function(){
      var store = cursorStore(this);
      var info = store && infoOfStore(store);
      if (!info || state.applying) return orig.curDelete.apply(this, arguments);
      var id = this.primaryKey;
      var req = orig.curDelete.apply(this, arguments);
      return capture(store, req, function(inf){ return { op: 'delete', store: inf.store, id: id }; });
    };
  }

  // Revisiones confirmadas de esta página: una consulta iniciada antes de guardar no
  // debe reemplazar el dato local con su respuesta atrasada. No se avanza seq al escribir:
  // eso omitiría cambios intercalados de otros dispositivos.
  var acknowledged = {};
  function acknowledge(results){
    (results || []).forEach(function(r){
      if (r.id == null || !r.rev || r.merged) return;
      var key = r.store + '\u0000' + String(r.id);
      acknowledged[key] = Math.max(acknowledged[key] || 0, Number(r.rev));
    });
  }

  // ---------- envío ----------
  var flushTimer = null;
  function scheduleFlush(ms){
    if (flushTimer) return;
    flushTimer = g.setTimeout(function(){ flushTimer = null; flush(); }, ms);
  }
  function flush(){
    if (state.flushing || !state.pending.length) return Promise.resolve();
    state.flushing = true;
    var batch = state.pending[0];
    return post('/api/records/write', { ops: batch }, batch[0] && batch[0]._a33Operation).then(function(r){
      state.flushing = false;
      if (r.status === 200) acknowledge(r.data.results);
      if (r.status === 200 || r.status === 400 || r.status === 413){
        if (r.status !== 200 && g.console) g.console.warn('[A33SyncDb] El servidor no aceptó cambios; quedan solo en este dispositivo:', r.data && r.data.message);
        state.pending.shift();
        savePending();
        state.retryMs = 0;
        if (!state.pending.length) sync.aviso('pendiente', false);
        if (state.pending.length) scheduleFlush(0);
        return;
      }
      if (r.status === 401){
        if (g.A33Cuenta && typeof g.A33Cuenta.irAEntrar === 'function') g.A33Cuenta.irAEntrar();
        return;
      }
      state.retryMs = Math.min(state.retryMs ? state.retryMs * 2 : 2000, 60000);
      sync.aviso('pendiente', true);
      scheduleFlush(state.retryMs);
    });
  }
  function flushPendingSync(){
    adoptPending();
    while (state.pending.length){
      var r = xhrSync('/api/records/write', { ops: state.pending[0] }, state.pending[0][0] && state.pending[0][0]._a33Operation);
      if (r.status !== 200 && r.status !== 400 && r.status !== 413) return r;
      if (r.status === 200) acknowledge(r.data.results);
      state.pending.shift();
      savePending();
    }
    return { status: 200 };
  }
  function pendingIds(){
    var set = {};
    state.pending.forEach(function(list){ list.forEach(function(op){ if (op) set[op.store + '\u0000' + (op.op === 'clear' ? '*' : String(op.id))] = true; }); });
    return set;
  }

  // ---------- aplicar cambios del servidor ----------
  // Compara contenido, no solo presencia en la respuesta: el servidor devuelve también
  // nuestras escrituras. No se excluye por dispositivo: otra pestaña puede necesitar datos.
  function sameData(a, b){
    if (a === b) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    var ak = Object.keys(a), bk = Object.keys(b);
    return ak.length === bk.length && ak.every(function(k){
      return Object.prototype.hasOwnProperty.call(b, k) && sameData(a[k], b[k]);
    });
  }
  function applyChanges(tx, changes, skipPending){
    var skip = skipPending ? pendingIds() : {};
    var applied = { count: 0, changes: [] };
    (changes || []).forEach(function(c){
      if (skipPending && Number(c.rev) <= (acknowledged[c.store + '\u0000' + String(c.id)] || 0)) return;
      if (skip[c.store + '\u0000' + String(c.id)] || skip[c.store + '\u0000*']) return;
      var os;
      try{ os = tx.objectStore(localStoreName(c.store)); }catch(_){ return; }
      var read = orig.get.call(os, c.id);
      read.onsuccess = function(){
        var data = c.data;
        if (!c.deleted && typeof os.keyPath === 'string' && os.keyPath) data[os.keyPath] = c.id;
        if (c.deleted ? read.result === undefined : sameData(read.result, data)){
          // IndexedDB se comparte entre pestañas, pero la pantalla de cada una no.
          if (skipPending && sync.fromOtherTab(c.origin)){ applied.count++; applied.changes.push(c); }
          return;
        }
        var req;
        try{
          req = c.deleted ? orig.del.call(os, c.id)
            : (os.keyPath ? orig.put.call(os, data) : orig.put.call(os, data, c.id));
        }catch(error){ noteConflict(c, error); return; }
        req.onsuccess = function(){ applied.count++; applied.changes.push(c); };
        req.onerror = function(ev){
          noteConflict(c, req.error);
          if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
          if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
        };
        noteId(c.store, c.id);
      };
    });
    return applied;
  }

  function noteConflict(change, error){
    var item = { store: change.store, id: change.id, error: String(error && (error.name || error.message) || error) };
    state.conflicts.push(item);
    if (state.conflicts.length > 100) state.conflicts.shift();
    if (g.console) g.console.warn('[A33SyncDb] No se pudo aplicar un cambio del servidor:', item);
    try{ g.dispatchEvent(new CustomEvent('a33:sync-conflicto', { detail: item })); }catch(_){ }
  }

  function cleanupPending(base){
    var m = readJson(K_CLEAN, null);
    return !!(m && Array.isArray(m.idb) && m.idb.indexOf(base) >= 0);
  }
  function cleanupDone(base){
    var m = readJson(K_CLEAN, null);
    if (!m || !Array.isArray(m.idb)) return;
    m.idb = m.idb.filter(function(b){ return b !== base; });
    writeJson(K_CLEAN, m);
  }

  function hydrate(db){
    var base = db.name;
    if (state.hydrated[base]) return;
    state.hydrated[base] = true;
    var cfg = SHARED[base];
    var names = cfg.stores.filter(function(s){ return db.objectStoreNames.contains(s); });
    var clean = cleanupPending(base);
    var scope = clean ? Array.prototype.slice.call(db.objectStoreNames) : names;
    if (!scope.length){ if (clean) cleanupDone(base); return; }
    var stores = names.map(function(s){ return cfg.prefix + '.' + s; });
    var first = clean || !Object.prototype.hasOwnProperty.call(state.seq, seqKey(base));
    var tx;
    try{ tx = db.transaction(scope, 'readwrite'); }catch(error){ fail(0); return; }

    if (clean){
      // Datos de la versión anterior: se vacía todo antes de cargar lo del servidor.
      scope.forEach(function(name){ orig.clear.call(tx.objectStore(name)); });
      tx.addEventListener('complete', function(){ cleanupDone(base); });
    }
    if (!names.length) return; // solo almacenes locales: no hay nada que traer

    if (clean){ syncNow(); return; } // recién vaciada: no hay ids locales que considerar
    var remaining = names.length;
    names.forEach(function(name){
      // Solo el id numérico más alto (para reservar ids sin chocar con lo local).
      var cur = tx.objectStore(name).openCursor(g.IDBKeyRange.upperBound(Infinity), 'prev');
      cur.onsuccess = function(){
        if (cur.result) noteId(cfg.prefix + '.' + name, cur.result.primaryKey);
        if (--remaining === 0) syncNow();
      };
    });

    function syncNow(){
      var r = flushPendingSync();
      var dev = sync.deviceId();
      // Cambios del servidor, por páginas.
      var seq = first ? 0 : (Number(state.seq[seqKey(base)]) || 0);
      while (r.status === 200){
        r = xhrSync('/api/records/sync', { since: seq, deviceId: dev, stores: stores });
        if (r.status !== 200) break;
        applyChanges(tx, r.data.changes, false);
        seq = Number(r.data.seq) || seq;
        if (!r.data.more) break;
      }
      if (r.status !== 200){ try{ tx.abort(); }catch(_){ } fail(r.status); return; }
      tx.addEventListener('complete', function(){
        state.seq[seqKey(base)] = seq;
        saveSeq();
        state.active[base] = true;
        if (state.pending.length) scheduleFlush(0);
      });
    }
  }

  // Trae todas las páginas de cambios desde "since" (asíncrono).
  function fetchChanges(base, since, acc){
    return post('/api/records/sync', { since: since, deviceId: sync.deviceId(), stores: serverStores(base) }).then(function(r){
      if (r.status !== 200) return { status: r.status };
      var all = (acc || []).concat(r.data.changes || []);
      var seq = Number(r.data.seq) || since;
      if (r.data.more) return fetchChanges(base, seq, all);
      return { status: 200, changes: all, seq: seq };
    });
  }

  function fail(status){
    if (status === 401) return; // a33-cuenta.js lleva a /entrar/
    sync.bloquear(status === 0
      ? 'La Suite necesita conexión con el servidor para cargar los catálogos. Revisa la conexión y recarga.'
      : 'El servidor respondió con un error (' + status + ') al cargar los catálogos. Recarga en unos segundos.');
  }

  F.open = function(name){
    var req = orig.open.apply(this, arguments);
    if (SHARED[name] && !state.hydrated[name]){
      req.addEventListener('success', function(){ hydrate(req.result); });
    }
    return req;
  };

  // ---------- cambios de otros dispositivos ----------
  var polling = null;
  function poll(){
    if (polling) return polling;
    if (doc.hidden) return Promise.resolve();
    var bases = Object.keys(state.active);
    var chain = Promise.resolve();
    bases.forEach(function(base){
      chain = chain.then(function(){
        return fetchChanges(base, Number(state.seq[seqKey(base)]) || 0).then(function(r){
          if (r.status === 401){ if (g.A33Cuenta) g.A33Cuenta.irAEntrar(); return; }
          if (r.status !== 200) return;
          var changes = r.changes || [];
          var seq = Number(r.seq) || 0;
          if (!changes.length){ state.seq[seqKey(base)] = Math.max(Number(state.seq[seqKey(base)]) || 0, seq); saveSeq(); return; }
          return new Promise(function(resolve){
            var openReq = orig.open.call(g.indexedDB, base);
            openReq.onerror = function(){ resolve(); };
            openReq.onsuccess = function(){
              var db = openReq.result;
              db.onversionchange = function(){ try{ db.close(); }catch(_){ } };
              var names = SHARED[base].stores.filter(function(s){ return db.objectStoreNames.contains(s); });
              if (!names.length){ db.close(); resolve(); return; }
              var tx = db.transaction(names, 'readwrite');
              var applied = applyChanges(tx, changes, true);
              tx.oncomplete = function(){
                db.close();
                state.seq[seqKey(base)] = seq;
                saveSeq();
                if (applied.count){
                  try{ g.dispatchEvent(new CustomEvent('a33:sync-remoto', { detail: { base: base, records: applied.count } })); }catch(_){ }
                  sync.notifyChanges(applied.changes);
                }
                resolve();
              };
              tx.onabort = tx.onerror = function(){ try{ db.close(); }catch(_){ } resolve(); };
            };
          });
        });
      });
    });
    polling = chain.then(function(){ polling = null; }, function(error){ polling = null; throw error; });
    return polling;
  }

  g.A33SyncDb = {
    shared: SHARED,
    setOperation: setOperation,
    poll: poll,
    flush: flush,
    reservar: reservar,
    status: function(){ return { active: Object.keys(state.active), seq: Object.assign({}, state.seq), pending: state.pending.length, ids: JSON.parse(JSON.stringify(state.ids)), conflicts: state.conflicts.slice() }; }
  };

  g.setInterval(poll, POLL_MS);
  doc.addEventListener('visibilitychange', function(){ if (!doc.hidden){ poll(); flush(); } });
})(typeof window !== 'undefined' ? window : this);
