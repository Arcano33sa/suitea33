'use strict';
/*
  Suite A33 — bloqueo global: sin sesión válida no se entrega ninguna parte de la app.

  Lo usan:
  - middleware.js (Vercel Routing Middleware, runtime Node) en producción.
  - scripts/dev-server.js en desarrollo.

  Reglas:
  - /api/* pasa siempre: cada endpoint aplica su propia autenticación (401 JSON).
  - Solo la pantalla de acceso y sus recursos son públicos (lista cerrada).
  - También los sw.js de módulo: desde la Etapa 3C son el Service Worker de retiro (no
    contienen código de la app) y deben poder descargarse sin sesión para que el navegador
    reemplace el SW viejo, que si no seguiría sirviendo pantallas desde su caché.
  - Sin sesión: las páginas redirigen a /entrar/?next=<ruta>; el resto responde 401.

  La verificación aquí es de firma + vencimiento de la cookie (sin consultar la base,
  para no hacer una consulta por cada archivo). La API sí verifica usuario activo y
  session_version en cada petición, así que un usuario desactivado pierde los datos al
  instante y las pantallas cuando vence su cookie (12 h como máximo).
*/
const { COOKIE_NAME, verifyToken } = require('./session');

const LOGIN_PATH = '/entrar/';

// Lista cerrada de rutas públicas (sin query string).
const PUBLIC_PATHS = new Set([
  '/entrar',
  '/entrar/',
  '/entrar/index.html',
  '/entrar/entrar.js',
  '/assets/js/a33-cuenta.js',
  '/assets/js/a33-theme.js',
  '/assets/css/a33-theme.css',
  '/icon-a33-192.png',
  '/favicon.ico'
]);

function normalizePath(pathname){
  let p = String(pathname || '/');
  try{ p = decodeURIComponent(p); }catch(_){ return null; }
  if (p.includes('\0') || p.includes('\\')) return null;
  // Resolver segmentos . y .. para que /entrar/../pos/ no se cuele como público.
  const out = [];
  for (const seg of p.split('/')){
    if (!seg || seg === '.') continue;
    if (seg === '..'){ out.pop(); continue; }
    out.push(seg);
  }
  return '/' + out.join('/') + (p.endsWith('/') && out.length ? '/' : '');
}

function isApiPath(path){
  return path === '/api' || path.startsWith('/api/');
}

// /<modulo>/sw.js o /pruebas/<modulo>/sw.js (Service Worker de retiro).
const RETIRED_SW_RX = /^\/(?:pruebas\/)?[a-z0-9_-]+\/sw\.js$/;

function isPublicPath(path){
  return PUBLIC_PATHS.has(path) || RETIRED_SW_RX.test(path);
}

function readCookie(cookieHeader, name){
  const raw = String(cookieHeader || '');
  for (const part of raw.split(';')){
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() !== name) continue;
    return part.slice(idx + 1).trim();
  }
  return '';
}

function hasValidSession(cookieHeader, nowMs){
  const token = readCookie(cookieHeader, COOKIE_NAME);
  return !!(token && verifyToken(token, nowMs));
}

// ¿La petición espera una página? (navegación del navegador o ruta de documento)
function wantsPage(path, acceptHeader){
  if (/text\/html/i.test(String(acceptHeader || ''))) return true;
  return path.endsWith('/') || path.endsWith('.html');
}

/*
  Decide qué hacer con una petición.
  Entrada: { pathname, search, cookie, accept, now }
  Salida:  { action: 'allow' } | { action: 'redirect', location } | { action: 'deny' }
*/
function decide({ pathname, search = '', cookie = '', accept = '', now = Date.now() }){
  const path = normalizePath(pathname);
  if (path == null) return { action: 'deny' };
  if (isApiPath(path)) return { action: 'allow' };
  if (isPublicPath(path)) return { action: 'allow' };
  if (hasValidSession(cookie, now)) return { action: 'allow' };

  if (wantsPage(path, accept)){
    const next = path + (search || '');
    return { action: 'redirect', location: LOGIN_PATH + '?next=' + encodeURIComponent(next) };
  }
  return { action: 'deny' };
}

module.exports = { LOGIN_PATH, PUBLIC_PATHS, RETIRED_SW_RX, normalizePath, isPublicPath, hasValidSession, decide };
