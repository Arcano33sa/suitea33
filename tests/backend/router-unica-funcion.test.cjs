'use strict';
/*
  Una sola función de Vercel: api/index.js reparte todas las rutas /api/... a api/_rutas/.
  (Plan Hobby: máximo 12 funciones por despliegue.)
*/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ROUTES, resolveRoute, dispatch } = require('../../api/_lib/router');

const API_DIR = path.join(__dirname, '..', '..', 'api');

function walk(dir, out = []){
  for (const e of fs.readdirSync(dir, { withFileTypes: true })){
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}

test('Vercel cuenta una sola función en api/', () => {
  // Vercel ignora archivos y carpetas que empiezan con "_" o ".".
  const functions = walk(API_DIR)
    .map(f => path.relative(API_DIR, f).split(path.sep))
    .filter(parts => parts[parts.length - 1].endsWith('.js') && !parts.some(p => p.startsWith('_') || p.startsWith('.')))
    .map(parts => parts.join('/'));
  assert.deepEqual(functions, ['index.js']);
  const cfg = JSON.parse(fs.readFileSync(path.join(API_DIR, '..', 'vercel.json'), 'utf8'));
  assert.deepEqual(Object.keys(cfg.functions), ['api/index.js']);
  assert.ok(cfg.rewrites.some(r => r.source.startsWith('/api/') && r.destination.startsWith('/api?__ruta=')));
});

test('cada handler de api/_rutas tiene ruta y carga', () => {
  const files = walk(path.join(API_DIR, '_rutas')).filter(f => f.endsWith('.js'))
    .map(f => path.relative(path.join(API_DIR, '_rutas'), f).split(path.sep).join('/'));
  const routed = Object.keys(ROUTES).map(k => k.replace(/:([a-z]+)$/, '[$1]'))
    .map(k => files.includes(k + '.js') ? k + '.js' : k + '/index.js');
  assert.deepEqual(routed.slice().sort(), files.slice().sort());
  for (const load of Object.values(ROUTES)) assert.equal(typeof load(), 'function');
});

test('resolveRoute: exactas, dinámicas y rechazos', () => {
  assert.equal(resolveRoute('/api/health').route, 'health');
  assert.equal(resolveRoute('kv/sync').route, 'kv/sync');
  assert.deepEqual(resolveRoute('/api/kv/a33_x.y:z').params, { key: 'a33_x.y:z' });
  assert.deepEqual(resolveRoute('/api/users/7').params, { id: '7' });
  assert.equal(resolveRoute('/api/users').route, 'users');
  for (const bad of ['/api', '/api/', '/api/nada', '/api/users/7/extra', '/api/_lib/http', '/api/_rutas/health',
    '/api/_seed/suitea33-initial-seed.json', '/api/../scripts/dev-server', '/api/kv/..', '/api/index']){
    assert.equal(resolveRoute(bad), null, bad);
  }
});

function fakeRes(){
  const res = { statusCode: 200, headers: {}, body: '', setHeader(k, v){ this.headers[k.toLowerCase()] = v; },
    getHeader(k){ return this.headers[k.toLowerCase()]; }, end(b){ this.body = b == null ? '' : String(b); this.ended = true; } };
  return res;
}

test('dispatch: forma reescrita (Vercel) y forma directa (local) dan la misma ruta y query', async () => {
  const seen = [];
  const original = ROUTES['audit/:id'];
  ROUTES['audit/:id'] = () => (req, res) => { seen.push(req.query); res.end('ok'); };
  try{
    await dispatch({ url: '/api?__ruta=audit/5&x=1', method: 'GET', headers: {} }, fakeRes());
    await dispatch({ url: '/api/audit/5?x=1', method: 'GET', headers: {} }, fakeRes());
    await dispatch({ url: '/api', query: { __ruta: 'audit/5', x: '1' }, method: 'GET', headers: {} }, fakeRes());
  }finally{
    ROUTES['audit/:id'] = original;
  }
  assert.deepEqual(seen[0], { x: '1', id: '5' });
  assert.deepEqual(seen[1], { x: '1', id: '5' });
  assert.equal(seen[2].id, '5');
  assert.equal(seen[2].__ruta, undefined);
});

test('dispatch: claves codificadas y 404', async () => {
  const seen = [];
  const original = ROUTES['kv/:key'];
  ROUTES['kv/:key'] = () => (req, res) => { seen.push(req.query.key); res.end('ok'); };
  try{
    await dispatch({ url: '/api/kv/' + encodeURIComponent('a33_a:b.c'), method: 'PUT', headers: {} }, fakeRes());
    await dispatch({ url: '/api?__ruta=' + encodeURIComponent('kv/a33_a:b.c'), method: 'PUT', headers: {} }, fakeRes());
  }finally{
    ROUTES['kv/:key'] = original;
  }
  assert.deepEqual(seen, ['a33_a:b.c', 'a33_a:b.c']);
  for (const url of ['/api/nada', '/api/kv/a%2Fb', '/api/kv/%E0%A4%A', '/api?__ruta=_lib/http', '/api?__ruta=../x', '/api']){
    const res = fakeRes();
    await dispatch({ url, method: 'GET', headers: {} }, res);
    assert.equal(res.statusCode, 404, url);
    assert.equal(JSON.parse(res.body).error, 'NOT_FOUND');
  }
});
