/*
  Suite A33 — Configuración > Historial (Etapa 11 del refactor SQLite).
  Muestra la bitácora del servidor (/api/audit): quién hizo qué, cuándo y qué cambió.
  Solo lectura.
*/
(function(){
  'use strict';

  var cuenta = window.A33Cuenta;
  if (!cuenta) return;

  var el = {
    tab: document.getElementById('cfg-tab-audit'),
    user: document.getElementById('cfg-audit-user'),
    entity: document.getElementById('cfg-audit-entity'),
    internos: document.getElementById('cfg-audit-internos'),
    refresh: document.getElementById('cfg-audit-refresh'),
    status: document.getElementById('cfg-audit-status'),
    list: document.getElementById('cfg-audit-list'),
    more: document.getElementById('cfg-audit-more'),
    count: document.getElementById('cfg-audit-count')
  };
  if (!el.list || !el.refresh) return;

  var STORES = {
    'pos.products': 'Productos', 'pos.extras': 'Extras', 'pos.banks': 'Bancos', 'pos.rawMaterials': 'Materias primas',
    'pos.events': 'Eventos', 'pos.sales': 'Ventas', 'pos.inventory': 'Inventario', 'pos.reempaques': 'Reempaques',
    'pos.summaryArchives': 'Archivos de período', 'pos.cashV2': 'Caja del día', 'pos.cashv2hist': 'Historial de caja',
    'pos.cashv2snap': 'Fotos de caja', 'pos.dayLocks': 'Bloqueos de día', 'pos.dailyClosures': 'Cierres diarios',
    'fin.journalEntries': 'Asientos', 'fin.journalLines': 'Líneas de asiento', 'fin.accounts': 'Cuentas contables',
    'fin.financialAccounts': 'Cuentas financieras', 'fin.internalTransfers': 'Transferencias', 'fin.payableItems': 'Cuentas por pagar',
    'fin.receivableItems': 'Cuentas por cobrar', 'fin.receipts': 'Recibos', 'fin.posDailyCloseImports': 'Cierres POS importados',
    'fin.settings': 'Ajustes de Finanzas', 'fin.suppliers': 'Proveedores'
  };

  var state = { nextBefore: null, loading: false, loaded: 0, users: false, turn: 0 };

  (function injectStyles(){
    var style = document.createElement('style');
    style.textContent = [
      '.cfg-audit-list{list-style:none;margin:1rem 0 0;padding:0;display:grid;gap:.5rem;}',
      '.cfg-audit-item{padding:.65rem .85rem;border-radius:14px;border:1px solid var(--a33-border-soft,rgba(255,255,255,.1));background:var(--a33-surface-2,#161616);}',
      '.cfg-audit-row{display:flex;flex-wrap:wrap;gap:.25rem .9rem;align-items:baseline;}',
      '.cfg-audit-row strong{flex:1 1 16rem;min-width:0;}',
      '.cfg-audit-row small{color:var(--a33-muted,#bbb);}',
      '.cfg-audit-item button{appearance:none;border:0;background:transparent;color:var(--a33-gold,#ddbf64);cursor:pointer;font:inherit;font-size:.85rem;padding:.2rem 0;}',
      '.cfg-audit-detail{margin-top:.5rem;overflow-x:auto;}',
      '.cfg-audit-detail table{border-collapse:collapse;width:100%;font-size:.8rem;}',
      '.cfg-audit-detail th,.cfg-audit-detail td{border-bottom:1px solid var(--a33-border-soft,rgba(255,255,255,.1));padding:.3rem .4rem;text-align:left;vertical-align:top;word-break:break-word;}',
      '.cfg-audit-detail pre{white-space:pre-wrap;word-break:break-word;font-size:.75rem;margin:0;}',
      '.cfg-check{display:flex;gap:.5rem;align-items:center;font-size:.85rem;margin:.25rem 0 .5rem;}'
    ].join('');
    document.head.appendChild(style);
  })();

  function setStatus(t){ el.status.textContent = t || ''; }
  function fmtDate(iso){
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso || '');
    var p = function(n){ return String(n).padStart(2, '0'); };
    return p(d.getDate()) + '/' + p(d.getMonth() + 1) + '/' + d.getFullYear() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }
  function storeLabel(s){ return STORES[s] || s || ''; }
  function target(e){
    var parts = [];
    if (e.store) parts.push(storeLabel(e.store));
    if (e.recordId) parts.push('#' + e.recordId);
    return parts.join(' ');
  }

  function describe(e){
    var t = target(e);
    switch (e.action){
      case 'auth.login': return 'Inició sesión';
      case 'auth.logout': return 'Cerró sesión';
      case 'auth.login_failed': return 'Intento fallido de inicio de sesión';
      case 'auth.login_blocked': return 'Inicio de sesión bloqueado por demasiados intentos';
      case 'user.create': return 'Creó el usuario #' + (e.recordId || '');
      case 'user.update': return 'Modificó el usuario #' + (e.recordId || '');
      case 'db.download': return 'Descargó una copia SQLite de la base';
      case 'seed.apply': return 'Cargó los datos iniciales (seed) en la base limpia';
      case 'kv.set': return 'Guardó ' + (e.recordId || 'un dato compartido');
      case 'kv.delete': return 'Borró ' + (e.recordId || 'un dato compartido');
      case 'kv.first_sync': return 'Primera sincronización de un dispositivo (datos compartidos)';
      case 'record.create': return 'Creó ' + t;
      case 'record.update': return 'Modificó ' + t;
      case 'record.merge': return 'Combinó cambios simultáneos en ' + t;
      case 'record.delete': return 'Borró ' + t;
      case 'record.clear': return 'Vació ' + storeLabel(e.store);
      case 'record.first_sync': return 'Primera sincronización de un dispositivo (registros)';
      case 'record.ids': return 'Reservó números en ' + storeLabel(e.store);
      case 'upload.create': return 'Empezó a subir datos de un dispositivo (subida #' + (e.recordId || '') + ')';
      case 'upload.complete': return 'Completó la subida #' + (e.recordId || '');
      case 'upload.reject': return 'Subida #' + (e.recordId || '') + ' rechazada';
      case 'upload.download': return 'Descargó el JSON de la subida #' + (e.recordId || '');
      default: return e.action + (t ? ' — ' + t : '');
    }
  }

  function short(v){
    if (v === undefined) return '—';
    var s = typeof v === 'string' ? v : JSON.stringify(v);
    return s.length > 300 ? s.slice(0, 300) + '…' : s;
  }
  function isObj(x){ return !!x && typeof x === 'object' && !Array.isArray(x); }

  function renderDetail(box, entry){
    box.textContent = '';
    var b = entry.before;
    var a = entry.after;
    if (isObj(b) || isObj(a)){
      var keys = {};
      Object.keys(b || {}).forEach(function(k){ keys[k] = true; });
      Object.keys(a || {}).forEach(function(k){ keys[k] = true; });
      var rows = Object.keys(keys).filter(function(k){ return JSON.stringify((b || {})[k]) !== JSON.stringify((a || {})[k]); });
      if (!rows.length){ box.textContent = 'Sin cambios de campos.'; }
      else {
        var table = document.createElement('table');
        var head = document.createElement('tr');
        ['Campo', 'Antes', 'Después'].forEach(function(h){ var th = document.createElement('th'); th.textContent = h; head.appendChild(th); });
        table.appendChild(head);
        rows.forEach(function(k){
          var tr = document.createElement('tr');
          [k, short(b ? b[k] : undefined), short(a ? a[k] : undefined)].forEach(function(v){ var td = document.createElement('td'); td.textContent = v; tr.appendChild(td); });
          table.appendChild(tr);
        });
        box.appendChild(table);
      }
    } else if (a != null || b != null){
      var pre = document.createElement('pre');
      pre.textContent = JSON.stringify({ antes: b, despues: a }, null, 2);
      box.appendChild(pre);
    } else {
      box.textContent = 'Este registro no guarda detalle.';
    }
    var meta = document.createElement('small');
    meta.textContent = (entry.ip ? 'IP ' + entry.ip + ' · ' : '') + (entry.userAgent || '');
    box.appendChild(meta);
  }

  function renderItem(e){
    var li = document.createElement('li');
    li.className = 'cfg-audit-item';
    li.setAttribute('data-audit-id', String(e.id));
    var row = document.createElement('div');
    row.className = 'cfg-audit-row';
    var what = document.createElement('strong');
    what.textContent = describe(e);
    var who = document.createElement('small');
    who.textContent = (e.userName || 'Sin usuario') + ' · ' + fmtDate(e.at);
    row.appendChild(what);
    row.appendChild(who);
    li.appendChild(row);
    if (e.hasBefore || e.hasAfter){
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = 'Ver detalle';
      var box = document.createElement('div');
      box.className = 'cfg-audit-detail';
      box.hidden = true;
      btn.addEventListener('click', function(){
        if (!box.hidden){ box.hidden = true; btn.textContent = 'Ver detalle'; return; }
        btn.textContent = 'Cargando…';
        cuenta.api('GET', '/api/audit/' + e.id).then(function(res){
          if (res.status === 401){ cuenta.irAEntrar(); return; }
          if (!res.ok){ box.textContent = res.data.message || 'No se pudo cargar el detalle.'; }
          else renderDetail(box, res.data.entry);
          box.hidden = false;
          btn.textContent = 'Ocultar detalle';
        });
      });
      li.appendChild(btn);
      li.appendChild(box);
    }
    return li;
  }

  function query(){
    var params = ['limit=50'];
    if (el.user.value) params.push('userId=' + encodeURIComponent(el.user.value));
    if (el.entity.value) params.push('entity=' + encodeURIComponent(el.entity.value));
    if (el.internos.checked) params.push('internos=1');
    if (state.nextBefore) params.push('before=' + state.nextBefore);
    return '/api/audit?' + params.join('&');
  }

  // Cada consulta lleva un turno: un cambio de filtro nunca se ignora y solo se muestra la
  // respuesta más reciente.
  function load(reset){
    if (!reset && state.loading) return Promise.resolve();
    if (reset){ state.nextBefore = null; state.loaded = 0; el.list.textContent = ''; el.more.hidden = true; }
    var turn = ++state.turn;
    state.loading = true;
    setStatus('Cargando historial…');
    return cuenta.api('GET', query()).then(function(res){
      if (turn !== state.turn) return; // llegó tarde: hay una consulta más nueva
      state.loading = false;
      if (res.status === 401){ cuenta.irAEntrar(); return; }
      if (!res.ok){ setStatus(res.data.message || 'No se pudo cargar el historial.'); return; }
      (res.data.entries || []).forEach(function(e){ el.list.appendChild(renderItem(e)); });
      state.loaded += (res.data.entries || []).length;
      state.nextBefore = res.data.nextBefore;
      el.more.hidden = !state.nextBefore;
      el.count.textContent = state.loaded + (state.nextBefore ? '+' : '') + ' registros';
      setStatus(state.loaded ? '' : 'No hay registros con estos filtros.');
    });
  }

  function loadUsers(){
    if (state.users) return Promise.resolve();
    return cuenta.api('GET', '/api/users').then(function(res){
      if (!res.ok) return;
      state.users = true;
      (res.data.users || []).forEach(function(u){
        var opt = document.createElement('option');
        opt.value = String(u.id);
        opt.textContent = u.name;
        el.user.appendChild(opt);
      });
    });
  }

  function open(){ return loadUsers().then(function(){ return load(true); }); }

  el.refresh.addEventListener('click', function(){ load(true); });
  el.user.addEventListener('change', function(){ load(true); });
  el.entity.addEventListener('change', function(){ load(true); });
  el.internos.addEventListener('change', function(){ load(true); });
  el.more.addEventListener('click', function(){ load(false); });
  if (el.tab) el.tab.addEventListener('click', open);
})();
