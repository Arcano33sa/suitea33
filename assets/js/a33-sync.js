/*
  Suite A33 — A33Sync: localStorage compartido a través del servidor (Etapa 6 del refactor SQLite).

  Los módulos siguen leyendo y escribiendo localStorage como siempre (de forma síncrona);
  este script hace que las claves COMPARTIDAS vivan en el servidor (/api/kv):

  0. Primera vez que este navegador abre esta versión: borra los datos de la versión anterior
     (claves de la Suite en localStorage, salvo la apariencia; las bases de IndexedDB las vacía
     a33-sync-db.js). Los datos válidos son los del servidor (seed inicial). Una sola vez.
  1. Al cargar la página (antes que los módulos, con una petición síncrona):
     - reenvía escrituras que quedaron pendientes de una visita anterior;
     - aplica en localStorage lo que cambió en el servidor desde la última sincronización
       (todo, la primera vez). Los datos locales nunca se suben como siembra.
  2. Cada setItem/removeItem de una clave compartida se guarda local al instante y se envía
     al servidor. Si otro dispositivo la cambió antes (409), se combinan los cambios
     (merge3: por id en listas, por propiedad en objetos) y se reintenta.
  3. Cada 30 s y al volver a la pestaña trae los cambios de otros dispositivos y avisa
     "Recarga para verlos".

  Claves propias del dispositivo (nunca se suben): borradores, bloqueos, pendientes, cachés,
  señales entre pestañas, filtros/pestañas de UI, apariencia y el estado de esta sincronización.
  localStorage.clear() y A33Sync.soloLocal(fn) solo afectan a este dispositivo.
*/
(function(g){
  'use strict';

  var doc = g.document;
  var ls;
  try{ ls = g.localStorage; }catch(_){ ls = null; }
  if (!ls || !g.Storage || !g.XMLHttpRequest) return;

  var proto = g.Storage.prototype;
  var origGet = proto.getItem;
  var origSet = proto.setItem;
  var origRemove = proto.removeItem;
  var origKey = proto.key;

  var SUITE_RX = /^(arcano33_|a33_|suite_a33_)[A-Za-z0-9_.:-]{1,190}$/;
  var LOCAL_RX = [
    /__meta$/, /draft/i, /_lock/i, /pending/i, /cache/i, /pulse/i, /queue/i,
    /^suite_a33_(pwa|backup_|appearance|last_url|exec_)/,
    /^a33_(version|build)$/,
    /^a33_pos_customer(ManageFilter|ManageCompact|ManageOpenGroups|Sticky|Last)$/,
    /^a33_catalogos_active_tab/, /^a33_cmd_focus/, /^a33_pos_lastGroupName$/,
    /^a33_pos_consol_/, /^a33_pos_summary_archives_index/, /^a33_pos_remindersIndex/,
    /^a33_production_transactions/, /^a33_product_integrity_log/, /^a33_pos_purchase_edit/,
    /^a33_(dispositivo_|kv_|db_|ids_)/
  ];

  var K_DEVICE = 'a33_dispositivo_id_v1';
  var K_SEQ = 'a33_kv_seq_v1';
  var K_REVS = 'a33_kv_revs_v1';
  var K_PENDING = 'a33_kv_pendientes_v1';
  var K_OPERATIONS = 'a33_kv_operaciones_v1';
  var POLL_MS = 30000;

  function isShared(key){
    var k = String(key == null ? '' : key);
    if (!SUITE_RX.test(k)) return false;
    for (var i = 0; i < LOCAL_RX.length; i++) if (LOCAL_RX[i].test(k)) return false;
    return true;
  }

  // ---------- combinación de cambios (merge de 3 vías) ----------
  function parse(text){
    if (text == null) return { ok: true, value: undefined };
    try{ return { ok: true, value: JSON.parse(text) }; }catch(_){ return { ok: false }; }
  }
  function same(a, b){ return JSON.stringify(a) === JSON.stringify(b); }
  function isObj(x){ return !!x && typeof x === 'object' && !Array.isArray(x); }
  var ID_FIELDS = ['id', 'uid', 'productId', 'codigo', 'key'];
  function idField(arrays){
    for (var f = 0; f < ID_FIELDS.length; f++){
      var field = ID_FIELDS[f];
      var ok = arrays.every(function(arr){
        if (!Array.isArray(arr)) return true;
        var seen = {};
        return arr.every(function(it){
          if (!isObj(it) || it[field] == null || it[field] === '') return false;
          var id = String(it[field]);
          if (seen[id]) return false;
          seen[id] = true;
          return true;
        });
      });
      if (ok && arrays.some(function(a){ return Array.isArray(a) && a.length; })) return field;
    }
    return null;
  }
  function indexBy(arr, field){
    var m = {};
    (arr || []).forEach(function(it){ m[String(it[field])] = it; });
    return m;
  }
  // base puede ser undefined (no se conoce): entonces gana local en lo que choca.
  function mergeValues(base, local, server){
    if (same(local, server)) return local;
    if (base !== undefined){
      if (same(local, base)) return server;
      if (same(server, base)) return local;
    }
    if (Array.isArray(local) && Array.isArray(server) && (base === undefined || Array.isArray(base))){
      var field = idField([base, local, server]);
      if (!field) return local;
      var b = base === undefined ? null : indexBy(base, field);
      var l = indexBy(local, field);
      var s = indexBy(server, field);
      var out = [];
      server.forEach(function(it){
        var id = String(it[field]);
        if (Object.prototype.hasOwnProperty.call(l, id)){
          out.push(mergeValues(b && Object.prototype.hasOwnProperty.call(b, id) ? b[id] : undefined, l[id], it));
        }else if (b && Object.prototype.hasOwnProperty.call(b, id)){
          // borrado en este dispositivo: se respeta salvo que el otro lo haya cambiado
          if (!same(b[id], it)) out.push(it);
        }else{
          out.push(it); // agregado por otro dispositivo
        }
      });
      local.forEach(function(it){
        var id = String(it[field]);
        if (Object.prototype.hasOwnProperty.call(s, id)) return;
        if (b && Object.prototype.hasOwnProperty.call(b, id)){
          // el otro dispositivo lo borró: se respeta salvo que aquí se haya cambiado
          if (!same(b[id], it)) out.push(it);
          return;
        }
        out.push(it); // agregado aquí
      });
      return out;
    }
    if (isObj(local) && isObj(server) && (base === undefined || isObj(base))){
      var result = {};
      var keys = {};
      Object.keys(server).forEach(function(k){ keys[k] = true; });
      Object.keys(local).forEach(function(k){ keys[k] = true; });
      if (base) Object.keys(base).forEach(function(k){ keys[k] = true; });
      Object.keys(keys).forEach(function(k){
        var inL = Object.prototype.hasOwnProperty.call(local, k);
        var inS = Object.prototype.hasOwnProperty.call(server, k);
        var inB = !!base && Object.prototype.hasOwnProperty.call(base, k);
        if (inL && inS){ result[k] = mergeValues(inB ? base[k] : undefined, local[k], server[k]); return; }
        if (inL){ if (!(inB && same(base[k], local[k]))) result[k] = local[k]; return; } // otro lo borró
        if (inS){ if (!(inB && same(base[k], server[k]))) result[k] = server[k]; } // aquí se borró
      });
      return result;
    }
    return local; // valores simples: gana el último en escribir (este dispositivo)
  }
  // Textos de localStorage; devuelve el texto combinado (o null = borrar).
  function merge3(baseText, localText, serverText){
    if (localText === serverText) return localText;
    if (baseText !== undefined){
      if (localText === baseText) return serverText;
      if (serverText === baseText) return localText;
    }
    if (localText == null) return serverText; // aquí se borró, el otro lo cambió: se conserva
    if (serverText == null) return localText; // el otro lo borró, aquí se cambió: se conserva
    var b = baseText === undefined ? { ok: true, value: undefined } : parse(baseText);
    var l = parse(localText);
    var s = parse(serverText);
    if (!l.ok || !s.ok || !b.ok || typeof l.value !== 'object' || l.value === null) return localText;
    return JSON.stringify(mergeValues(b.value === null ? undefined : b.value, l.value, s.value));
  }

  // ---------- estado de este dispositivo ----------
  function readJson(key, fallback){
    try{ var v = JSON.parse(origGet.call(ls, key)); return v == null ? fallback : v; }catch(_){ return fallback; }
  }
  function writeJson(key, value){
    try{ origSet.call(ls, key, JSON.stringify(value)); }catch(_){ }
  }
  function deviceId(){
    var id = origGet.call(ls, K_DEVICE);
    if (!id){
      id = 'disp-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
      try{ origSet.call(ls, K_DEVICE, id); }catch(_){ }
    }
    return id;
  }

  var TAB_ID = 'tab-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
  var K_DEVICE_NAME = 'a33_dispositivo_nombre_v1';
  function deviceName(){ return origGet.call(ls, K_DEVICE_NAME) || ''; }
  function setDeviceName(value){
    var name = String(value || '').trim();
    if (!name || name.length > 80) throw new Error('Escribe un nombre de entre 1 y 80 caracteres.');
    origSet.call(ls, K_DEVICE_NAME, name);
    return name;
  }
  function fromOtherTab(origin){
    return !!(origin && origin.deviceId === deviceId() && origin.tabId && origin.tabId !== TAB_ID);
  }
  var activeOperation = null;
  function newOperation(kind){ return (kind ? kind + ':' : '') + TAB_ID + ':' + Date.now().toString(36) + ':' + Math.random().toString(36).slice(2, 10); }
  // Solo ámbito síncrono: no se mantiene una variable global durante esperas asíncronas.
  function inOperation(operation, fn){
    var previous = activeOperation;
    activeOperation = operation || null;
    try{ return fn(); } finally { activeOperation = previous; }
  }
  function originHeader(operation){
    return encodeURIComponent(JSON.stringify({ deviceId: deviceId(), deviceName: deviceName(), tabId: TAB_ID, operationId: operation || null }));
  }

  // ---------- limpieza única del dispositivo ----------
  // Se usan los métodos originales: nada de esto se envía al servidor.
  var K_CLEAN = 'a33_dispositivo_limpieza_v1';
  var CLEAN_PREFIX_RX = /^(arcano33_|a33_|suite_a33_)/;
  var KEEP_KEYS = { suite_a33_appearance_preference: true };
  var CLEAN_DBS = ['a33-pos', 'finanzasDB'];   // las vacía a33-sync-db.js al abrirlas
  var DROP_DBS = ['a33_venta_temporal'];        // solo local: se elimina
  function cleanDeviceOnce(){
    if (origGet.call(ls, K_CLEAN) != null) return;
    var keys = [];
    for (var i = 0; i < ls.length; i++){
      var k = origKey.call(ls, i);
      if (k && CLEAN_PREFIX_RX.test(k) && !KEEP_KEYS[k]) keys.push(k);
    }
    keys.forEach(function(k){ try{ origRemove.call(ls, k); }catch(_){ } });
    // IndexedDB atiende las peticiones en orden: el borrado ocurre antes de cualquier apertura.
    DROP_DBS.forEach(function(name){ try{ g.indexedDB && g.indexedDB.deleteDatabase(name); }catch(_){ } });
    try{ origSet.call(ls, K_CLEAN, JSON.stringify({ at: new Date().toISOString(), removedKeys: keys.length, idb: CLEAN_DBS.slice() })); }catch(_){ }
  }
  cleanDeviceOnce();

  var state = {
    active: false,        // solo se envían escrituras si la sincronización inicial funcionó
    localOnly: 0,
    revs: readJson(K_REVS, {}),
    pending: readJson(K_PENDING, {}),   // { clave: baseRev }
    base: {},                            // texto conocido del servidor antes de cambiar (por clave)
    seq: Number(origGet.call(ls, K_SEQ)) || 0,
    firstSync: origGet.call(ls, K_SEQ) == null,
    flushing: false,
    retryMs: 0,
    operations: readJson(K_OPERATIONS, {}),
    remoteChanged: [],
    lastError: null
  };
  if (!isObj(state.revs)) state.revs = {};
  if (!isObj(state.pending)) state.pending = {};
  if (!isObj(state.operations)) state.operations = {};

  function saveRevs(){ writeJson(K_REVS, state.revs); }
  function savePending(){ writeJson(K_PENDING, state.pending); writeJson(K_OPERATIONS, state.operations); }
  function saveSeq(seq){
    state.seq = seq;
    try{ origSet.call(ls, K_SEQ, String(seq)); }catch(_){ }
  }

  function applyRemote(changes, opts){
    var applied = [];
    (changes || []).forEach(function(c){
      if (!c || !isShared(c.key)) return;
      if (Number(c.rev) < (Number(state.revs[c.key]) || 0)) return;
      if (opts && opts.skipPending && Object.prototype.hasOwnProperty.call(state.pending, c.key)) return;
      var current = origGet.call(ls, c.key);
      if (c.deleted){
        if (current != null){ origRemove.call(ls, c.key); applied.push(c.key); }
      }else if (current !== c.value){
        try{ origSet.call(ls, c.key, c.value); applied.push(c.key); }catch(error){ state.lastError = error; }
      }
      if (opts && opts.skipPending && fromOtherTab(c.origin) && applied.indexOf(c.key) < 0) applied.push(c.key);
      state.revs[c.key] = Number(c.rev) || 0;
    });
    saveRevs();
    return applied;
  }

  // ---------- red ----------
  function xhrSync(method, url, body, operation){
    try{
      var x = new g.XMLHttpRequest();
      x.open(method, url, false);
      x.setRequestHeader('Accept', 'application/json');
      if (method === 'PUT') x.setRequestHeader('X-A33-Origin', originHeader(operation));
      if (body !== undefined) x.setRequestHeader('Content-Type', 'application/json');
      x.send(body === undefined ? null : JSON.stringify(body));
      var data = {};
      try{ data = x.responseText ? JSON.parse(x.responseText) : {}; }catch(_){ data = {}; }
      return { status: x.status, data: data || {} };
    }catch(_){
      return { status: 0, data: {} };
    }
  }
  function fetchJson(method, url, body, operation){
    var opts = { method: method, credentials: 'same-origin', cache: 'no-store', headers: { 'Accept': 'application/json' } };
    if (method === 'PUT') opts.headers['X-A33-Origin'] = originHeader(operation);
    if (body !== undefined){ opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    return g.fetch(url, opts).then(function(res){
      return res.text().then(function(t){
        var data = {};
        try{ data = t ? JSON.parse(t) : {}; }catch(_){ data = {}; }
        return { status: res.status, data: data || {} };
      });
    }, function(){ return { status: 0, data: {} }; });
  }
  function kvUrl(key){ return '/api/kv/' + encodeURIComponent(key); }

  // ---------- arranque (síncrono) ----------
  function flushPendingSync(){
    var keys = Object.keys(state.pending);
    for (var i = 0; i < keys.length; i++){
      var key = keys[i];
      var attempts = 0;
      while (attempts++ < 3){
        var value = origGet.call(ls, key);
        var body = value == null ? { deleted: true, baseRev: Number(state.pending[key]) || 0 } : { value: value, baseRev: Number(state.pending[key]) || 0 };
        var r = xhrSync('PUT', kvUrl(key), body, state.operations[key]);
        if (r.status === 200){
          state.revs[key] = Number(r.data.rev) || 0;
          delete state.pending[key]; delete state.operations[key];
          break;
        }
        if (r.status === 409 && r.data.current){
          var cur = r.data.current;
          var merged = merge3(undefined, value, cur.deleted ? null : cur.value);
          if (merged == null) origRemove.call(ls, key); else origSet.call(ls, key, merged);
          state.pending[key] = Number(cur.rev) || 0;
          continue;
        }
        if (r.status === 400 || r.status === 413){ delete state.pending[key]; delete state.operations[key]; break; } // no se puede guardar: queda solo local
        return r; // 401 / red / servidor: se reintenta en la próxima carga
      }
    }
    saveRevs();
    savePending();
    return { status: 200 };
  }

  function startupSync(){
    var r = flushPendingSync();
    if (r.status !== 200) return r;
    var dev = deviceId();
    r = xhrSync('POST', '/api/kv/sync', { since: state.firstSync ? 0 : state.seq, deviceId: dev });
    if (r.status !== 200) return r;
    applyRemote(r.data.changes);
    saveSeq(Number(r.data.seq) || 0);
    state.firstSync = false;
    return r;
  }

  // ---------- escrituras ----------
  function track(key, before){
    state.operations[key] = activeOperation || newOperation();
    if (!Object.prototype.hasOwnProperty.call(state.pending, key)){
      state.base[key] = before;
      state.pending[key] = Number(state.revs[key]) || 0;
    }
    savePending();
    scheduleFlush(0);
  }

  var flushTimer = null;
  function scheduleFlush(ms){
    if (flushTimer) return;
    flushTimer = g.setTimeout(function(){ flushTimer = null; flush(); }, ms);
  }

  function flush(){
    if (!state.active || state.flushing) return Promise.resolve();
    var keys = Object.keys(state.pending);
    if (!keys.length) return Promise.resolve();
    state.flushing = true;
    var chain = Promise.resolve();
    var failed = null;
    keys.forEach(function(key){
      chain = chain.then(function(){ if (!failed) return sendKey(key, 0).then(function(r){ if (r) failed = r; }); });
    });
    return chain.then(function(){
      state.flushing = false;
      saveRevs();
      savePending();
      if (failed){
        if (failed.status === 401){
          if (g.A33Cuenta && typeof g.A33Cuenta.irAEntrar === 'function') g.A33Cuenta.irAEntrar();
          return;
        }
        state.retryMs = Math.min(state.retryMs ? state.retryMs * 2 : 2000, 60000);
        showBanner('pendiente');
        scheduleFlush(state.retryMs);
      }else{
        state.retryMs = 0;
        hideBanner('pendiente');
        if (Object.keys(state.pending).length) scheduleFlush(0);
      }
    });
  }

  // Devuelve null si quedó guardada, o la respuesta fallida.
  function sendKey(key, depth){
    if (!Object.prototype.hasOwnProperty.call(state.pending, key)) return Promise.resolve(null);
    var value = origGet.call(ls, key);
    var baseRev = Number(state.pending[key]) || 0;
    var body = value == null ? { deleted: true, baseRev: baseRev } : { value: value, baseRev: baseRev };
    return fetchJson('PUT', kvUrl(key), body, state.operations[key]).then(function(r){
      if (r.status === 200){
        state.revs[key] = Number(r.data.rev) || 0;
        var now = origGet.call(ls, key);
        if (now === value){ delete state.pending[key]; delete state.operations[key]; delete state.base[key]; }
        else { state.pending[key] = state.revs[key]; state.base[key] = value; } // cambió mientras se enviaba
        return null;
      }
      if (r.status === 409 && r.data.current && depth < 3){
        var cur = r.data.current;
        var serverText = cur.deleted ? null : cur.value;
        var base = Object.prototype.hasOwnProperty.call(state.base, key) ? state.base[key] : undefined;
        var localText = origGet.call(ls, key);
        var merged = merge3(base, localText, serverText);
        try{
          if (merged == null) origRemove.call(ls, key); else origSet.call(ls, key, merged);
        }catch(_){ }
        state.base[key] = serverText;
        state.pending[key] = Number(cur.rev) || 0;
        state.revs[key] = Number(cur.rev) || 0;
        if (merged !== origGet.call(ls, key)) return null;
        if (merged !== localText) noteRemote([key], [{ key: key, rev: cur.rev, origin: cur.origin }]);
        if (merged === serverText){ delete state.pending[key]; delete state.operations[key]; delete state.base[key]; return null; }
        return sendKey(key, depth + 1);
      }
      if (r.status === 400 || r.status === 413){
        if (g.console) g.console.warn('[A33Sync] El servidor no aceptó la clave; queda solo en este dispositivo:', key, r.data && r.data.message);
        delete state.pending[key]; delete state.operations[key]; delete state.base[key];
        return null;
      }
      return r;
    });
  }

  proto.setItem = function(key, value){
    if (this !== ls || !state.active || state.localOnly || !isShared(key)) return origSet.call(this, key, value);
    var k = String(key);
    var before = origGet.call(ls, k);
    origSet.call(ls, k, value);
    if (before !== String(value)) track(k, before);
  };
  proto.removeItem = function(key){
    if (this !== ls || !state.active || state.localOnly || !isShared(key)) return origRemove.call(this, key);
    var k = String(key);
    var before = origGet.call(ls, k);
    origRemove.call(ls, k);
    if (before != null) track(k, before);
  };
  // clear() no se intercepta: borra solo este dispositivo; la próxima carga vuelve a traer
  // del servidor (también se borra el estado de sincronización).

  // ---------- cambios de otros dispositivos ----------
  var polling = null;
  function poll(){
    if (polling) return polling;
    if (!state.active || doc.hidden) return Promise.resolve();
    polling = fetchJson('POST', '/api/kv/sync', { since: state.seq, deviceId: deviceId() }).then(function(r){
      if (r.status === 401){
        if (g.A33Cuenta && typeof g.A33Cuenta.irAEntrar === 'function') g.A33Cuenta.irAEntrar();
        return;
      }
      if (r.status !== 200) return;
      var applied = applyRemote(r.data.changes, { skipPending: true });
      saveSeq(Number(r.data.seq) || state.seq);
      if (applied.length) noteRemote(applied, (r.data.changes || []).filter(function(c){ return applied.indexOf(c.key) >= 0; }));
    }).then(function(){ polling = null; }, function(error){ polling = null; throw error; });
    return polling;
  }

  function noteRemote(keys, changes){
    keys.forEach(function(k){ if (state.remoteChanged.indexOf(k) < 0) state.remoteChanged.push(k); });
    try{ g.dispatchEvent(new CustomEvent('a33:sync-remoto', { detail: { keys: keys.slice() } })); }catch(_){ }
    notifyChanges(changes || keys.map(function(key){ return { key: key }; }));
  }

  // ---------- avisos ----------
  // Una operación puede llegar por kv y records y en consultas distintas.
  // Se deduplica con el identificador explícito, nunca por cercanía de hora o usuario.
  var remoteNotices = Object.create(null);
  var noticeOrder = 0;
  function notifyChanges(changes){
    (changes || []).forEach(function(c){
      var origin = c.origin || {};
      var id = origin.operationId
        ? [origin.userId, origin.deviceId, origin.tabId, origin.operationId].join('|')
        : [c.store || 'kv', c.key || c.id, c.rev || 0].join('|');
      var existing = remoteNotices[id];
      var change = origin.change || {};
      var at = Date.parse(origin.at) || 0;
      if (!existing){
        remoteNotices[id] = { origin: origin, summary: change.summary || 'actualizó datos compartidos de la Suite',
          priority: Number(change.priority) || 0, at: at, order: ++noticeOrder };
      }else{
        if ((Number(change.priority) || 0) > existing.priority){
          existing.summary = change.summary; existing.priority = Number(change.priority) || 0;
        }
        if (at > existing.at){ existing.at = at; existing.origin = origin; }
      }
    });
    showBanner('remoto');
  }
  function remoteText(){
    var entries = Object.keys(remoteNotices).map(function(k){ return remoteNotices[k]; });
    if (!entries.length) return 'Se recibieron cambios de la Suite. Recarga para verlos.';
    entries.sort(function(a, b){ return b.at - a.at || b.order - a.order; });
    var last = entries[0], origin = last.origin;
    var user = origin.userName || 'Usuario no registrado';
    var device = origin.deviceName || 'Dispositivo no registrado';
    var sameDevice = origin.deviceId && origin.deviceId === deviceId() ? ' (otra pestaña de este dispositivo)' : '';
    var when = last.at ? new Date(last.at).toLocaleString('es', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : 'Fecha no registrada';
    var more = entries.length > 1 ? ' Hay ' + (entries.length - 1) + ' cambio' + (entries.length === 2 ? '' : 's') + ' adicional' + (entries.length === 2 ? '' : 'es') + '.' : '';
    return user + ', desde ' + device + sameDevice + ', ' + last.summary + '. ' + when + '.' + more + ' Recarga para ver los cambios.';
  }

  var banners = {};
  function injectStyles(){
    if (doc.getElementById('a33-sync-styles')) return;
    var st = doc.createElement('style');
    st.id = 'a33-sync-styles';
    st.textContent = [
      '.a33-sync-banner{position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:99998;display:flex;gap:.75rem;align-items:center;',
      'width:max-content;box-sizing:border-box;max-width:min(760px,calc(100vw - 32px));padding:.6rem .9rem;border-radius:14px;font:500 .85rem/1.3 system-ui,-apple-system,sans-serif;',
      'background:var(--a33-surface,#111);color:var(--a33-text,#f6f2e8);border:1px solid var(--a33-border,rgba(221,191,100,.4));box-shadow:0 10px 24px rgba(0,0,0,.45);}',
      '.a33-sync-banner span{min-width:0;overflow-wrap:anywhere;}',
      '@media(max-width:480px){.a33-sync-banner{flex-wrap:wrap;}.a33-sync-banner button{margin-left:auto;}}',
      '.a33-sync-banner button{appearance:none;border:0;border-radius:999px;padding:.35rem .85rem;font:inherit;font-weight:600;cursor:pointer;',
      'background:var(--a33-gold,#ddbf64);color:#1a1206;min-height:32px;}'
    ].join('');
    (doc.head || doc.documentElement).appendChild(st);
  }
  function showBanner(kind){
    if (!doc.body){ doc.addEventListener('DOMContentLoaded', function(){ showBanner(kind); }, { once: true }); return; }
    if (banners[kind]){
      if (kind === 'remoto') banners[kind].querySelector('span').textContent = remoteText();
      return;
    }
    injectStyles();
    var box = doc.createElement('div');
    box.className = 'a33-sync-banner';
    box.id = 'a33-sync-' + kind;
    box.setAttribute('role', 'status');
    var text = doc.createElement('span');
    text.textContent = kind === 'remoto'
      ? remoteText()
      : 'Hay cambios sin guardar en el servidor; se reintentará automáticamente.';
    box.appendChild(text);
    if (kind === 'remoto'){
      var btn = doc.createElement('button');
      btn.type = 'button';
      btn.textContent = 'Recargar';
      btn.addEventListener('click', function(){ g.location.reload(); });
      box.appendChild(btn);
    }
    doc.body.appendChild(box);
    banners[kind] = box;
  }
  function hideBanner(kind){
    if (banners[kind]){ banners[kind].remove(); delete banners[kind]; }
    if (kind === 'remoto') remoteNotices = Object.create(null);
  }

  function blockPage(message){
    function render(){
      if (doc.getElementById('a33-cuenta-aviso')) return;
      var box = doc.createElement('div');
      box.id = 'a33-cuenta-aviso';
      box.className = 'a33-cuenta-aviso';
      box.setAttribute('role', 'alertdialog');
      var inner = doc.createElement('div');
      var h = doc.createElement('h2');
      h.textContent = 'No se pudieron cargar los datos';
      var p = doc.createElement('p');
      p.textContent = message;
      var btn = doc.createElement('button');
      btn.type = 'button';
      btn.textContent = 'Recargar';
      btn.addEventListener('click', function(){ g.location.reload(); });
      inner.appendChild(h); inner.appendChild(p); inner.appendChild(btn);
      box.appendChild(inner);
      doc.body.appendChild(box);
    }
    if (doc.body) render(); else doc.addEventListener('DOMContentLoaded', render, { once: true });
  }

  // ---------- API pública ----------
  g.A33Sync = {
    isShared: isShared,
    merge3: merge3,
    soloLocal: function(fn){
      state.localOnly++;
      try{ return fn(); } finally { state.localOnly--; }
    },
    flush: flush,
    poll: poll,
    deviceId: deviceId,
    deviceName: deviceName,
    setDeviceName: setDeviceName,
    originHeader: originHeader,
    newOperation: newOperation,
    inOperation: inOperation,
    currentOperation: function(){ return activeOperation; },
    notifyChanges: notifyChanges,
    fromOtherTab: fromOtherTab,
    bloquear: blockPage,
    aviso: function(kind, show){ if (show) showBanner(kind); else hideBanner(kind); },
    status: function(){
      return { active: state.active, seq: state.seq, pending: Object.keys(state.pending), remoteChanged: state.remoteChanged.slice(), lastError: state.lastError ? String(state.lastError) : null };
    }
  };

  // ---------- arranque ----------
  var result = startupSync();
  if (result.status === 200){
    state.active = true;
    if (Object.keys(state.pending).length) scheduleFlush(0);
    g.setInterval(poll, POLL_MS);
    doc.addEventListener('visibilitychange', function(){ if (!doc.hidden){ poll(); flush(); } });
    g.addEventListener('focus', function(){ poll(); });
  }else if (result.status !== 401){
    // 401: a33-cuenta.js lleva a /entrar/. Otro error: sin datos del servidor no se trabaja.
    blockPage(result.status === 0
      ? 'La Suite necesita conexión con el servidor para cargar los datos. Revisa la conexión y recarga.'
      : 'El servidor respondió con un error (' + result.status + ') al cargar los datos. Recarga en unos segundos.');
  }
})(typeof window !== 'undefined' ? window : this);
