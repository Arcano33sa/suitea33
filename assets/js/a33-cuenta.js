/*
  Suite A33 — A33Cuenta: sesión del usuario contra el backend (/api).

  - La sesión vive en una cookie httpOnly que JS no puede leer; este script no guarda
    nada en localStorage/sessionStorage (evita la purga de a33-storage.js y fugas).
  - Con <script ... data-a33-cuenta="requerida"> la página queda oculta hasta confirmar
    la sesión; sin sesión redirige a /entrar/?next=<ruta actual>.
  - Pinta el usuario activo y "Cerrar sesión" en [data-a33-cuenta-slot]. La barra de
    módulos (a33-module-nav.js) crea ese espacio; si una página no lo tiene, se agrega al
    final de su .a33-header.
  - Expone A33Cuenta.api(...) para que los módulos llamen al backend.
  - Sin modo sin conexión (Etapa 3C): en cada carga desregistra cualquier Service Worker
    que quede en el navegador y borra las cachés de la Suite (a33-* / arcano33-*).
    No toca localStorage ni IndexedDB.
*/
(function(g){
  'use strict';

  var doc = g.document;
  var LOGIN_PATH = '/entrar/';
  var PENDING_CLASS = 'a33-cuenta-verificando';
  var currentScript = doc.currentScript;
  var required = !!(currentScript && currentScript.getAttribute('data-a33-cuenta') === 'requerida');

  var state = { user: null, status: 'idle' };
  var readyResolvers = [];

  // ---------- estilos mínimos (usa variables del tema) ----------
  function injectStyles(){
    if (doc.getElementById('a33-cuenta-styles')) return;
    var css = [
      'html.' + PENDING_CLASS + ' body{visibility:hidden;}',
      '.a33-cuenta-chip{display:inline-flex;align-items:center;gap:.5rem;margin-left:auto;font-size:.8rem;color:var(--a33-muted,#ccc);}',
      '.a33-cuenta-chip strong{color:var(--a33-text,#fff);font-weight:600;max-width:14rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '.a33-cuenta-chip button{appearance:none;border:1px solid var(--a33-border,rgba(221,191,100,.3));background:transparent;color:var(--a33-gold,#ddbf64);',
      'border-radius:999px;padding:.3rem .75rem;font:inherit;cursor:pointer;min-height:32px;}',
      '.a33-cuenta-chip button:hover{background:var(--a33-surface-2,#161616);}',
      '@media (max-width:600px){.a33-cuenta-chip{gap:.35rem;font-size:.75rem;}.a33-cuenta-chip .a33-cuenta-prefix{display:none;}',
      '.a33-cuenta-chip strong{max-width:6rem;}.a33-cuenta-chip button{padding:.25rem .55rem;}}',
      '.a33-cuenta-salir-corto{display:none;}',
      '@media (max-width:420px){.a33-cuenta-salir-largo{display:none;}.a33-cuenta-salir-corto{display:inline;}.a33-cuenta-chip strong{max-width:4.5rem;}}',
      '.a33-cuenta-aviso{position:fixed;inset:0;z-index:99999;display:flex;align-items:center;justify-content:center;padding:1.5rem;',
      'background:var(--a33-bg,#060606);color:var(--a33-text,#f6f2e8);visibility:visible;font-family:system-ui,-apple-system,sans-serif;}',
      '.a33-cuenta-aviso>div{max-width:26rem;text-align:center;border:1px solid var(--a33-border,rgba(221,191,100,.24));',
      'border-radius:18px;padding:1.5rem;background:var(--a33-surface,#111);}',
      '.a33-cuenta-aviso h2{margin:0 0 .5rem;font-size:1.1rem;color:var(--a33-gold,#ddbf64);}',
      '.a33-cuenta-aviso p{margin:0 0 1rem;color:var(--a33-muted,#ccc);font-size:.9rem;}',
      '.a33-cuenta-aviso button{appearance:none;border:0;border-radius:999px;padding:.6rem 1.2rem;font:inherit;cursor:pointer;',
      'background:var(--a33-gold,#ddbf64);color:#1a1206;font-weight:600;min-height:44px;}'
    ].join('');
    var style = doc.createElement('style');
    style.id = 'a33-cuenta-styles';
    style.textContent = css;
    (doc.head || doc.documentElement).appendChild(style);
  }

  // ---------- API ----------
  function api(method, path, body){
    var opts = {
      method: method,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'Accept': 'application/json' }
    };
    if (body !== undefined){
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    return g.fetch(path, opts).then(function(res){
      return res.text().then(function(text){
        var data = null;
        try{ data = text ? JSON.parse(text) : null; }catch(_){ data = null; }
        return { ok: res.ok, status: res.status, data: data || {} };
      });
    }, function(error){
      return { ok: false, status: 0, data: { error: 'NETWORK_ERROR', message: 'No se pudo conectar con el servidor.' }, networkError: error };
    });
  }

  function currentRelativeUrl(){
    var l = g.location;
    return (l.pathname || '/') + (l.search || '') + (l.hash || '');
  }

  // Solo rutas internas: evita redirecciones abiertas a otros sitios.
  function safeNext(value){
    var s = String(value || '');
    if (!s || s.charAt(0) !== '/' || s.charAt(1) === '/' || s.charAt(1) === '\\') return '/';
    if (/^\/(entrar|api)(\/|$|\?|#)/.test(s)) return '/';
    return s;
  }

  function goToLogin(){
    var next = currentRelativeUrl();
    g.location.replace(LOGIN_PATH + '?next=' + encodeURIComponent(next));
  }

  function settle(){
    var list = readyResolvers.slice();
    readyResolvers.length = 0;
    list.forEach(function(fn){ try{ fn(state.user); }catch(_){ } });
  }

  function emit(){
    try{ g.dispatchEvent(new CustomEvent('a33:cuenta', { detail: { user: state.user, status: state.status } })); }catch(_){ }
  }

  // ---------- Service Workers retirados ----------
  function retireServiceWorkers(){
    var tasks = [];
    try{
      var sw = g.navigator && g.navigator.serviceWorker;
      if (sw && typeof sw.getRegistrations === 'function'){
        tasks.push(sw.getRegistrations().then(function(regs){
          return Promise.all((regs || []).map(function(reg){
            return reg.unregister().catch(function(){ return false; });
          }));
        }).catch(function(){ }));
      }
    }catch(_){ }
    try{
      if (g.caches && typeof g.caches.keys === 'function'){
        tasks.push(g.caches.keys().then(function(names){
          return Promise.all((names || []).filter(function(name){
            return /^(a33-|arcano33-)/i.test(String(name || ''));
          }).map(function(name){ return g.caches.delete(name).catch(function(){ return false; }); }));
        }).catch(function(){ }));
      }
    }catch(_){ }
    return Promise.all(tasks).then(function(){ return true; });
  }

  // ---------- UI ----------
  function ensureSlot(){
    if (doc.querySelector('[data-a33-cuenta-slot]')) return;
    var header = doc.querySelector('.a33-header');
    if (!header) return;
    var slot = doc.createElement('div');
    slot.setAttribute('data-a33-cuenta-slot', '');
    slot.style.marginLeft = 'auto';
    slot.style.minWidth = '0';
    header.appendChild(slot);
  }

  function renderChip(){
    if (state.user) ensureSlot();
    var slots = doc.querySelectorAll('[data-a33-cuenta-slot]');
    Array.prototype.forEach.call(slots, function(slot){
      slot.textContent = '';
      if (!state.user) return;
      var wrap = doc.createElement('div');
      wrap.className = 'a33-cuenta-chip';
      var label = doc.createElement('span');
      var prefix = doc.createElement('span');
      prefix.className = 'a33-cuenta-prefix';
      prefix.textContent = 'Usuario: ';
      label.appendChild(prefix);
      var name = doc.createElement('strong');
      name.textContent = state.user.name;
      name.title = state.user.email;
      label.appendChild(name);
      var btn = doc.createElement('button');
      btn.type = 'button';
      btn.setAttribute('aria-label', 'Cerrar sesión');
      btn.title = 'Cerrar sesión';
      var largo = doc.createElement('span');
      largo.className = 'a33-cuenta-salir-largo';
      largo.textContent = 'Cerrar sesión';
      var corto = doc.createElement('span');
      corto.className = 'a33-cuenta-salir-corto';
      corto.textContent = 'Salir';
      btn.appendChild(largo);
      btn.appendChild(corto);
      btn.addEventListener('click', function(){ logout(); });
      wrap.appendChild(label);
      wrap.appendChild(btn);
      slot.appendChild(wrap);
    });
  }

  function showConnectionProblem(message){
    var existing = doc.getElementById('a33-cuenta-aviso');
    if (existing) existing.remove();
    var box = doc.createElement('div');
    box.id = 'a33-cuenta-aviso';
    box.className = 'a33-cuenta-aviso';
    box.setAttribute('role', 'alertdialog');
    box.setAttribute('aria-live', 'assertive');
    var inner = doc.createElement('div');
    var h = doc.createElement('h2');
    h.textContent = 'Sin conexión con el servidor';
    var p = doc.createElement('p');
    p.textContent = message || 'La Suite necesita conexión a internet para funcionar. Revisa la conexión e intenta de nuevo.';
    var btn = doc.createElement('button');
    btn.type = 'button';
    btn.textContent = 'Reintentar';
    btn.addEventListener('click', function(){ box.remove(); check(); });
    inner.appendChild(h); inner.appendChild(p); inner.appendChild(btn);
    box.appendChild(inner);
    (doc.body || doc.documentElement).appendChild(box);
  }

  // ---------- flujo ----------
  function check(){
    state.status = 'checking';
    return api('GET', '/api/auth/me').then(function(res){
      if (res.ok && res.data && res.data.user){
        state.user = res.data.user;
        state.status = 'authenticated';
        doc.documentElement.classList.remove(PENDING_CLASS);
        renderChip();
        emit();
        settle();
        return state.user;
      }
      state.user = null;
      if (res.status === 401){
        state.status = 'anonymous';
        emit();
        if (required){ goToLogin(); return null; }
        settle();
        return null;
      }
      state.status = 'unavailable';
      emit();
      if (required) showConnectionProblem(res.status === 0 ? '' : 'El servidor respondió con un error (' + res.status + '). Intenta de nuevo en unos segundos.');
      else settle();
      return null;
    });
  }

  function login(email, password){
    return api('POST', '/api/auth/login', { email: email, password: password }).then(function(res){
      if (res.ok && res.data.user){
        state.user = res.data.user;
        state.status = 'authenticated';
        emit();
      }
      return res;
    });
  }

  function logout(){
    return api('POST', '/api/auth/logout', {}).then(function(){
      state.user = null;
      state.status = 'anonymous';
      emit();
      g.location.replace(LOGIN_PATH);
    });
  }

  function ready(){
    if (state.status === 'authenticated' || state.status === 'anonymous') return Promise.resolve(state.user);
    return new Promise(function(resolve){ readyResolvers.push(resolve); });
  }

  injectStyles();
  if (required) doc.documentElement.classList.add(PENDING_CLASS);

  g.A33Cuenta = {
    api: api,
    check: check,
    login: login,
    logout: logout,
    ready: ready,
    safeNext: safeNext,
    irAEntrar: goToLogin,
    loginPath: LOGIN_PATH,
    renderChip: renderChip,
    retireServiceWorkers: retireServiceWorkers,
    getUser: function(){ return state.user ? Object.assign({}, state.user) : null; },
    getStatus: function(){ return state.status; }
  };

  retireServiceWorkers();

  if (required){
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', check, { once: true });
    else check();
  }
})(typeof window !== 'undefined' ? window : this);
