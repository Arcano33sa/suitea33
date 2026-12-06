'use strict';
/*
  Suite A33 — repartidor de la API: una sola función de Vercel (api/index.js) atiende todas
  las rutas /api/... (el plan Hobby admite pocas funciones por despliegue).

  - Los handlers viven en api/_rutas/ (el "_" evita que Vercel los cuente como funciones).
  - vercel.json reescribe /api/<ruta> → /api?__ruta=<ruta>; el servidor local llama aquí con
    la URL original. Se aceptan las dos formas.
  - Tabla explícita (require estáticos): Vercel incluye cada handler en el paquete y no se
    resuelve nada desde el disco a partir de la URL.
  - Rutas dinámicas como en Vercel: /api/users/7 → users/[id].js con req.query.id = "7".
*/
const ROUTES = {
  'health': () => require('../_rutas/health'),
  'auth/login': () => require('../_rutas/auth/login'),
  'auth/logout': () => require('../_rutas/auth/logout'),
  'auth/me': () => require('../_rutas/auth/me'),
  'users': () => require('../_rutas/users/index'),
  'users/:id': () => require('../_rutas/users/[id]'),
  'kv/sync': () => require('../_rutas/kv/sync'),
  'kv/:key': () => require('../_rutas/kv/[key]'),
  'records/sync': () => require('../_rutas/records/sync'),
  'records/write': () => require('../_rutas/records/write'),
  'records/ids': () => require('../_rutas/records/ids'),
  'db/download': () => require('../_rutas/db/download'),
  'uploads': () => require('../_rutas/uploads/index'),
  'uploads/:id': () => require('../_rutas/uploads/[id]'),
  'audit': () => require('../_rutas/audit/index'),
  'audit/:id': () => require('../_rutas/audit/[id]')
};

const SEGMENT_RX = /^[A-Za-z0-9_.:-]+$/;
const INTERNAL_PARAM = '__ruta';

/*
  "/api/users/7" o "users/7" → { route: 'users/:id', load, params: { id: '7' } } | null.
  Las rutas exactas ganan a las dinámicas (kv/sync antes que kv/:key).
*/
function resolveRoute(pathname){
  const rel = String(pathname || '').replace(/^\/?api(?:\/|$)/, '').replace(/^\/+|\/+$/g, '');
  if (!rel) return null;
  const parts = rel.split('/');
  if (parts.some(p => !p || p === '.' || p === '..' || p.startsWith('_') || p.startsWith('.') || !SEGMENT_RX.test(p))) return null;
  const exact = parts.join('/');
  if (Object.prototype.hasOwnProperty.call(ROUTES, exact) && !exact.includes(':')) return { route: exact, load: ROUTES[exact], params: {} };
  if (parts.length < 2) return null;
  const prefix = parts.slice(0, -1).join('/') + '/:';
  const key = Object.keys(ROUTES).find(k => k.startsWith(prefix) && !k.slice(prefix.length).includes('/'));
  if (!key) return null;
  return { route: key, load: ROUTES[key], params: { [key.slice(prefix.length)]: parts[parts.length - 1] } };
}

function decode(value){
  try{ return decodeURIComponent(value); }catch(_){ return null; }
}

function notFound(res){
  res.statusCode = 404;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify({ ok: false, error: 'NOT_FOUND', message: 'Endpoint no encontrado.' }));
}

// Asigna req.query aunque el entorno lo defina como propiedad perezosa (Vercel).
function setQuery(req, query){
  try{ Object.defineProperty(req, 'query', { value: query, writable: true, configurable: true, enumerable: true }); }
  catch(_){ req.query = query; }
}

async function dispatch(req, res){
  let url;
  try{ url = new URL(String(req.url || '/'), 'http://localhost'); }catch(_){ return notFound(res); }
  const query = Object.fromEntries(url.searchParams.entries());
  // Vercel (reescritura de vercel.json): la ruta llega ya decodificada en __ruta.
  // Servidor local (o Vercel sin reescritura): la ruta es la URL; se decodifica por segmento.
  let internal = query[INTERNAL_PARAM];
  if (internal == null && req.query && typeof req.query === 'object' && req.query[INTERNAL_PARAM] != null) internal = String(req.query[INTERNAL_PARAM]);
  delete query[INTERNAL_PARAM];
  let rel;
  if (internal != null){
    rel = String(internal);
  } else {
    const parts = url.pathname.replace(/^\/api(?:\/|$)/, '').split('/').map(decode);
    if (parts.some(p => p == null || p.includes('/'))) return notFound(res);
    rel = parts.join('/');
  }
  const found = resolveRoute(rel);
  if (!found) return notFound(res);
  setQuery(req, Object.assign(query, found.params));
  return found.load()(req, res);
}

module.exports = { ROUTES, INTERNAL_PARAM, resolveRoute, dispatch };
