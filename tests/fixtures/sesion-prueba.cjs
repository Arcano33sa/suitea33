'use strict';
/*
  Fixture compartido — sesión de prueba para las pruebas de navegador anteriores al login.

  Desde la Etapa 3C del refactor SQLite cada página carga /assets/js/a33-cuenta.js en modo
  "requerida": la página queda oculta hasta que /api/auth/me confirma la sesión. Las pruebas
  antiguas sirven los archivos con su propio servidor estático (o con context.route) y no
  tienen backend, así que sin este fixture verían el aviso "Sin conexión con el servidor".

  Qué hace: al cargarse con `node --require tests/fixtures/sesion-prueba.cjs <prueba>`
  (tests/run-suite.cjs lo agrega solo a las pruebas de modo "browser"), intercepta la carga
  de Playwright y agrega a cada contexto/página nueva un script de inicio que responde
  /api/auth/me (y /api/auth/logout) del mismo origen con un usuario de prueba, y /api/kv y
  /api/records como un servidor vacío (Etapas 6 y 7), por fetch y por XMLHttpRequest síncrono.
  También marca el navegador como ya limpio (a33_dispositivo_limpieza_v1), así la limpieza
  única de datos de la versión anterior no borra los datos que prepara cada prueba.

  - No modifica código de la aplicación ni el comportamiento en producción: la protección
    real es el servidor (api/_lib/gate.js), que estas pruebas no usan.
  - Funciona aunque la prueba registre su propio context.route que intercepta todo, porque responde
    dentro de la página (window.fetch) antes de llegar a la red.
*/
const Module = require('node:module');

const TEST_USER = Object.freeze({ id: 1, name: 'Usuario de prueba', email: 'prueba@arcano33.app', active: true });

function initScript(user){
  const json = JSON.stringify({ user });
  return `(() => {
    const body = ${JSON.stringify(json)};
    // Seed inicial: las pruebas preparan sus datos en el navegador; se marca como ya limpio
    // para que la limpieza única de la versión anterior (a33-sync.js) no los borre.
    try{ if (localStorage.getItem('a33_dispositivo_limpieza_v1') == null) localStorage.setItem('a33_dispositivo_limpieza_v1', '{"prueba":true,"idb":[]}'); }catch(_){ }
    // Etapa 6: /api/kv simula un servidor vacío; las claves quedan solo en el navegador.
    let kvRev = 0;
    function fake(pathname){
      if (pathname === '/api/auth/me') return body;
      if (pathname === '/api/auth/logout') return '{"ok":true}';
      if (pathname === '/api/kv/sync') return '{"ok":true,"seq":0,"changes":[]}';
      if (pathname === '/api/records/sync') return '{"ok":true,"seq":0,"changes":[]}';
      if (pathname === '/api/records/write') return '{"ok":true,"seq":0,"results":[]}';
      if (pathname === '/api/records/ids') return function(body){
        // Como el servidor, sin contador común: la primera pestaña del contexto recibe ids como el
        // autoincremento nativo (después del id local más alto) y cada pestaña adicional un rango
        // propio (100000, 200000, ...), así dos pestañas nunca repiten ids.
        let req = {};
        try{ req = JSON.parse(body || '{}'); }catch(_){ }
        const base = (Number(window.__a33PaginaPrueba) || 0) * 100000;
        const start = Math.max(Number(req.minimum) || 0, base) + 1;
        return JSON.stringify({ ok: true, store: req.store, start, end: start + (Number(req.count) || 20) - 1 });
      };
      if (pathname.indexOf('/api/kv/') === 0) return JSON.stringify({ ok: true, rev: ++kvRev, seq: kvRev });
      return null;
    }
    function sameOriginPath(raw){
      try{ const url = new URL(raw, location.href); return url.origin === location.origin ? url.pathname : null; }catch(_){ return null; }
    }
    const original = window.fetch ? window.fetch.bind(window) : null;
    if (original){
      window.fetch = function(input, init){
        const raw = typeof input === 'string' ? input : (input && input.url) || String(input);
        let payload = fake(sameOriginPath(raw) || '');
        if (typeof payload === 'function') payload = payload(init && typeof init.body === 'string' ? init.body : '');
        if (payload != null) return Promise.resolve(new Response(payload, { status: 200, headers: { 'Content-Type': 'application/json' } }));
        return original(input, init);
      };
    }
    const XHR = window.XMLHttpRequest;
    if (XHR){
      const open = XHR.prototype.open;
      const send = XHR.prototype.send;
      XHR.prototype.open = function(method, url){
        this.__a33Fake = fake(sameOriginPath(String(url)) || '');
        return open.apply(this, arguments);
      };
      XHR.prototype.send = function(body){
        if (this.__a33Fake == null) return send.apply(this, arguments);
        const text = typeof this.__a33Fake === 'function' ? this.__a33Fake(typeof body === 'string' ? body : '') : this.__a33Fake;
        Object.defineProperty(this, 'readyState', { value: 4, configurable: true });
        Object.defineProperty(this, 'status', { value: 200, configurable: true });
        Object.defineProperty(this, 'responseText', { value: text, configurable: true });
        Object.defineProperty(this, 'response', { value: text, configurable: true });
        const self = this;
        setTimeout(() => {
          try{ if (typeof self.onreadystatechange === 'function') self.onreadystatechange(); }catch(_){ }
          try{ if (typeof self.onload === 'function') self.onload(); }catch(_){ }
          try{ self.dispatchEvent(new Event('load')); }catch(_){ }
        }, 0);
      };
    }
  })();`;
}

const SCRIPT = initScript(TEST_USER);
const PATCHED = Symbol.for('a33.sesionPrueba.patched');

function patchBrowser(browser){
  if (!browser || browser[PATCHED]) return browser;
  browser[PATCHED] = true;
  const newContext = browser.newContext && browser.newContext.bind(browser);
  if (newContext){
    browser.newContext = async function(...args){
      const context = await newContext(...args);
      await context.addInitScript(SCRIPT);
      numberPages(context);
      return context;
    };
  }
  const newPage = browser.newPage && browser.newPage.bind(browser);
  if (newPage){
    browser.newPage = async function(...args){
      const page = await newPage(...args);
      await page.addInitScript(SCRIPT);
      return page;
    };
  }
  return browser;
}

// Número de pestaña dentro del contexto (para el rango de ids simulado).
function numberPages(context){
  let count = 0;
  const newPage = context.newPage.bind(context);
  context.newPage = async function(...args){
    const page = await newPage(...args);
    await page.addInitScript('window.__a33PaginaPrueba = ' + (count++) + ';');
    return page;
  };
}

function patchBrowserType(type){
  if (!type || type[PATCHED]) return;
  type[PATCHED] = true;
  if (typeof type.launch === 'function'){
    const launch = type.launch.bind(type);
    type.launch = async function(...args){ return patchBrowser(await launch(...args)); };
  }
  if (typeof type.launchPersistentContext === 'function'){
    const launchPersistent = type.launchPersistentContext.bind(type);
    type.launchPersistentContext = async function(...args){
      const context = await launchPersistent(...args);
      await context.addInitScript(SCRIPT);
      return context;
    };
  }
}

function looksLikePlaywright(exp){
  return !!(exp && typeof exp === 'object' && exp.chromium && typeof exp.chromium.launch === 'function');
}

const originalLoad = Module._load;
Module._load = function(request, parent, isMain){
  const exp = originalLoad.apply(this, arguments);
  if (looksLikePlaywright(exp)){
    for (const name of ['chromium', 'firefox', 'webkit']) patchBrowserType(exp[name]);
  }
  return exp;
};

module.exports = { TEST_USER, initScript, patchBrowser };
