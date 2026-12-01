'use strict';
/*
  Suite A33 — servidor local de desarrollo (sin dependencias).
  - Sirve el frontend estático desde la raíz del repo.
  - Enruta /api/* a los handlers de api/ con la misma firma que Vercel (req, res).
  - Nunca sirve código del backend, datos, dependencias ni archivos ocultos.
  - Aplica el mismo bloqueo global que middleware.js en Vercel: sin sesión, nada salvo /entrar/.

  Uso: npm run dev   (PORT=3333 por defecto)
*/
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const ROOT_DIR = path.resolve(__dirname, '..');
const API_DIR = path.join(ROOT_DIR, 'api');
const gate = require('../api/_lib/gate');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2'
};

// Primer segmento de ruta que nunca se sirve como estático.
const BLOCKED_TOP_LEVEL = new Set(['api', 'data', 'node_modules', 'scripts', 'package.json', 'package-lock.json', 'vercel.json', 'middleware.js']);

function isBlockedStaticPath(relPath){
  const parts = relPath.split('/').filter(Boolean);
  if (!parts.length) return false;
  if (BLOCKED_TOP_LEVEL.has(parts[0])) return true;
  return parts.some(part => part.startsWith('.')); // .git, .env, .vercel, .DS_Store…
}

function sendText(res, status, text){
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.end(text);
}

function isFile(file){
  try{ return fs.statSync(file).isFile(); }catch(_){ return false; }
}

// Primer archivo "[param].js" de un directorio (rutas dinámicas estilo Vercel).
function dynamicSegmentFile(dir){
  let names = [];
  try{ names = fs.readdirSync(dir); }catch(_){ return null; }
  const name = names.sort().find(n => /^\[[A-Za-z0-9_]+\]\.js$/.test(n));
  return name ? { file: path.join(dir, name), param: name.slice(1, -4) } : null;
}

/*
  Resuelve /api/... a un archivo de api/ como lo hace Vercel:
  /api/x → api/x.js | api/x/index.js ; /api/users/5 → api/users/[id].js con params.id = "5".
  Devuelve { file, params } o null.
*/
function resolveApiHandlerFile(pathname){
  const rel = pathname.replace(/^\/api\/?/, '').replace(/\/+$/, '');
  if (!rel) return null;
  const parts = rel.split('/');
  if (parts.some(p => !p || p === '.' || p === '..' || p.startsWith('_') || p.startsWith('.') || !/^[A-Za-z0-9_-]+$/.test(p))) return null;

  const exact = [path.join(API_DIR, ...parts) + '.js', path.join(API_DIR, ...parts, 'index.js')]
    .find(file => file.startsWith(API_DIR + path.sep) && isFile(file));
  if (exact) return { file: exact, params: {} };

  const dyn = dynamicSegmentFile(path.join(API_DIR, ...parts.slice(0, -1)));
  if (dyn && dyn.file.startsWith(API_DIR + path.sep)) return { file: dyn.file, params: { [dyn.param]: parts[parts.length - 1] } };
  return null;
}

async function handleApi(req, res, url){
  const route = resolveApiHandlerFile(url.pathname);
  if (!route){
    res.statusCode = 404;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.end(JSON.stringify({ ok: false, error: 'NOT_FOUND', message: 'Endpoint no encontrado.' }));
  }
  req.query = Object.assign(Object.fromEntries(url.searchParams.entries()), route.params);
  const fn = require(route.file);
  return fn(req, res);
}

function handleStatic(req, res, url){
  if (req.method !== 'GET' && req.method !== 'HEAD') return sendText(res, 405, 'Método no permitido');

  let pathname;
  try{ pathname = decodeURIComponent(url.pathname); }
  catch(_){ return sendText(res, 400, 'Ruta inválida'); }
  if (pathname.includes('\0')) return sendText(res, 400, 'Ruta inválida');

  const relPath = path.posix.normalize(pathname).replace(/^\/+/, '');
  if (relPath.startsWith('..') || isBlockedStaticPath(relPath)) return sendText(res, 404, 'No encontrado');

  let filePath = path.join(ROOT_DIR, relPath);
  if (filePath !== ROOT_DIR && !filePath.startsWith(ROOT_DIR + path.sep)) return sendText(res, 404, 'No encontrado');

  let stat;
  try{ stat = fs.statSync(filePath); }catch(_){ return sendText(res, 404, 'No encontrado'); }
  if (stat.isDirectory()){
    if (!pathname.endsWith('/')){
      res.statusCode = 301;
      res.setHeader('Location', pathname + '/' + (url.search || ''));
      return res.end();
    }
    filePath = path.join(filePath, 'index.html');
    try{ stat = fs.statSync(filePath); }catch(_){ return sendText(res, 404, 'No encontrado'); }
  }

  const ext = path.extname(filePath).toLowerCase();
  res.statusCode = 200;
  res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream');
  res.setHeader('Content-Length', stat.size);
  if (ext === '.html' || path.basename(filePath) === 'sw.js') res.setHeader('Cache-Control', 'no-cache');
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(filePath).pipe(res);
}

function createDevServer(){
  return http.createServer((req, res) => {
    let url;
    try{ url = new URL(req.url, 'http://localhost'); }
    catch(_){ return sendText(res, 400, 'Solicitud inválida'); }

    const isApi = url.pathname === '/api' || url.pathname.startsWith('/api/');
    if (!isApi){
      const verdict = gate.decide({ pathname: url.pathname, search: url.search, cookie: req.headers.cookie, accept: req.headers.accept });
      if (verdict.action !== 'allow'){
        res.setHeader('Cache-Control', 'no-store');
        if (verdict.action === 'redirect'){
          res.statusCode = 302;
          res.setHeader('Location', verdict.location);
          return res.end();
        }
        return sendText(res, 401, 'Sesión requerida.');
      }
    }
    Promise.resolve(isApi ? handleApi(req, res, url) : handleStatic(req, res, url)).catch(error => {
      // eslint-disable-next-line no-console
      console.error('[dev-server]', error);
      if (!res.headersSent) sendText(res, 500, 'Error interno');
      else res.end();
    });
  });
}

if (require.main === module){
  const port = Number(process.env.PORT) || 3333;
  const host = process.env.HOST || '127.0.0.1';
  createDevServer().listen(port, host, () => {
    // eslint-disable-next-line no-console
    console.log('Suite A33 dev server: http://' + host + ':' + port + '  (API en /api/health)');
  });
}

module.exports = { createDevServer, resolveApiHandlerFile, isBlockedStaticPath };
