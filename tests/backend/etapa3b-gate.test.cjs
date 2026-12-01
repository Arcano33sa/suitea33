'use strict';
/*
  Refactor SQLite — Etapa 3B: bloqueo global en servidor.
  Sin sesión válida no se entrega ninguna parte de la app (solo /entrar/ y sus recursos).
  Cubre: lógica de decisión, servidor local recorriendo todas las carpetas reales del repo
  y middleware.js de Vercel ejecutado como ESM con Request/Response web.
*/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'a33-gate-e3b-'));
const SECRET = 'secreto-de-prueba-e3b-'.padEnd(48, 'x');
process.env.SUITE_DB_URL = 'file:' + path.join(TMP_DIR, 'gate.db');
process.env.SUITE_SESSION_SECRET = SECRET;
delete process.env.VERCEL;

const gate = require('../../api/_lib/gate');
const { createToken, COOKIE_NAME, SESSION_TTL_SECONDS } = require('../../api/_lib/session');
const { closeDb } = require('../../api/_lib/db');
const { createDevServer } = require('../../scripts/dev-server');

const VALID = COOKIE_NAME + '=' + createToken({ userId: 1, sessionVersion: 0 });

let server;
let port;

test.before(async () => {
  server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  port = server.address().port;
});

test.after(async () => {
  server.close();
  await closeDb();
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
});

function get(pathname, { cookie, accept } = {}){
  return new Promise((resolve, reject) => {
    const headers = {};
    if (cookie) headers.Cookie = cookie;
    if (accept) headers.Accept = accept;
    http.get({ host: '127.0.0.1', port, path: pathname, headers }, res => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers }));
    }).on('error', reject);
  });
}

// ---------- Lógica de decisión ----------

test('sesión: vigencia de 12 horas', () => {
  assert.equal(SESSION_TTL_SECONDS, 12 * 60 * 60);
});

test('gate: rutas públicas y API pasan; el resto exige sesión', () => {
  for (const p of ['/entrar/', '/entrar', '/entrar/index.html', '/entrar/entrar.js', '/assets/js/a33-cuenta.js',
    '/assets/js/a33-theme.js', '/assets/css/a33-theme.css', '/icon-a33-192.png', '/favicon.ico', '/api/auth/me', '/api/health']){
    assert.equal(gate.decide({ pathname: p }).action, 'allow', p);
  }
  // Otros archivos de las mismas carpetas públicas NO son públicos
  for (const p of ['/assets/js/a33-storage.js', '/assets/css/a33-header.css', '/icon-a33-512.png', '/entrar/otra.js']){
    assert.notEqual(gate.decide({ pathname: p }).action, 'allow', p);
  }
});

test('gate: páginas redirigen con next; recursos responden deny', () => {
  assert.deepEqual(gate.decide({ pathname: '/', accept: 'text/html' }), { action: 'redirect', location: '/entrar/?next=%2F' });
  assert.deepEqual(gate.decide({ pathname: '/pos/index.html', search: '?e=1' }), { action: 'redirect', location: '/entrar/?next=%2Fpos%2Findex.html%3Fe%3D1' });
  assert.equal(gate.decide({ pathname: '/finanzas/script.js', accept: '*/*' }).action, 'deny');
  assert.equal(gate.decide({ pathname: '/icon-512.png' }).action, 'deny');
});

test('gate: no se puede colar una ruta privada como pública', () => {
  for (const p of ['/entrar/../pos/', '/entrar/%2e%2e/pos/index.html', '/entrar/..%2fpos/', '/assets/js/../../pos/app.js', '/entrar/%00']){
    assert.notEqual(gate.decide({ pathname: p }).action, 'allow', p);
  }
  assert.equal(gate.decide({ pathname: '/entrar/%E0%A4%A' }).action, 'deny'); // codificación inválida
});

test('gate: cookies vencidas, manipuladas o de otro secreto no valen', () => {
  const now = Date.now();
  const token = createToken({ userId: 1, sessionVersion: 0 }, now);
  const ok = gate.decide({ pathname: '/', cookie: COOKIE_NAME + '=' + token, now });
  assert.equal(ok.action, 'allow');
  const expired = gate.decide({ pathname: '/', cookie: COOKIE_NAME + '=' + token, now: now + (SESSION_TTL_SECONDS + 1) * 1000 });
  assert.equal(expired.action, 'redirect');
  const tampered = gate.decide({ pathname: '/', cookie: COOKIE_NAME + '=' + token.slice(0, -3) + 'AAA', now });
  assert.equal(tampered.action, 'redirect');
  const otherName = gate.decide({ pathname: '/', cookie: 'otra=' + token, now });
  assert.equal(otherName.action, 'redirect');
  const [data] = token.split('.');
  const crypto = require('node:crypto');
  const foreign = data + '.' + crypto.createHmac('sha256', 'otro-secreto-'.padEnd(48, 'y')).update(data).digest('base64url');
  assert.equal(gate.decide({ pathname: '/', cookie: COOKIE_NAME + '=' + foreign, now }).action, 'redirect');
});

// ---------- Servidor local: todas las carpetas reales del repo ----------

function frontendDirs(){
  const skip = new Set(['api', 'data', 'node_modules', 'scripts', 'tests', 'entrar']);
  return fs.readdirSync(ROOT, { withFileTypes: true })
    .filter(d => d.isDirectory() && !d.name.startsWith('.') && !skip.has(d.name))
    .map(d => d.name);
}

function firstFile(dir, rx){
  const stack = [path.join(ROOT, dir)];
  while (stack.length){
    const cur = stack.shift();
    for (const ent of fs.readdirSync(cur, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))){
      if (ent.name.startsWith('.')) continue;
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) stack.push(full);
      else if (rx.test(ent.name)) return '/' + path.relative(ROOT, full).split(path.sep).map(encodeURIComponent).join('/');
    }
  }
  return null;
}

test('dev-server: sin sesión, ninguna carpeta ni archivo del frontend se entrega', async () => {
  const dirs = frontendDirs();
  assert.ok(dirs.includes('pos') && dirs.includes('finanzas') && dirs.includes('pruebas'), 'debe recorrer carpetas reales');

  const checked = [];
  for (const dir of dirs){
    if (fs.existsSync(path.join(ROOT, dir, 'index.html'))){
      const page = await get('/' + dir + '/', { accept: 'text/html' });
      assert.equal(page.status, 302, dir + '/ debe redirigir');
      assert.equal(page.headers.location, '/entrar/?next=' + encodeURIComponent('/' + dir + '/'));
      assert.equal(page.headers['cache-control'], 'no-store');
      checked.push(dir + '/');
    }
    const asset = firstFile(dir, /\.(js|css|png|jpg|json|webmanifest|pdf|md|xlsx)$/i);
    if (asset){
      const r = await get(asset, { accept: '*/*' });
      assert.equal(r.status, 401, asset + ' no debe entregarse sin sesión');
      checked.push(asset);
    }
  }
  for (const p of ['/', '/index.html', '/icon-a33-512.png', '/icon-192.png', '/AGENTS.md', '/assets/js/a33-storage.js']){
    const r = await get(p, { accept: p.endsWith('/') || p.endsWith('.html') ? 'text/html' : '*/*' });
    assert.ok(r.status === 302 || r.status === 401, p + ' respondió ' + r.status);
  }
  assert.ok(checked.length > 20, 'se revisaron ' + checked.length + ' rutas');
});

test('dev-server: con sesión válida se entrega el frontend', async () => {
  for (const p of ['/', '/pos/', '/finanzas/', '/configuracion/', '/pruebas/', '/assets/js/a33-storage.js', '/icon-a33-512.png']){
    const r = await get(p, { cookie: VALID });
    assert.equal(r.status, 200, p);
  }
});

test('dev-server: /entrar/ y sus recursos son públicos; la API responde 401 JSON propio', async () => {
  for (const p of ['/entrar/', '/entrar/entrar.js', '/assets/js/a33-cuenta.js', '/assets/js/a33-theme.js', '/assets/css/a33-theme.css', '/icon-a33-192.png', '/favicon.ico']){
    assert.equal((await get(p)).status, 200, p);
  }
  const me = await get('/api/auth/me');
  assert.equal(me.status, 401);
  assert.match(me.headers['content-type'], /application\/json/);
  assert.equal((await get('/api/health')).status, 200);
});

// ---------- middleware.js (Vercel) ----------

test('middleware.js: misma decisión que el servidor local, con Request/Response web', () => {
  const run = spawnSync(process.execPath, ['--experimental-detect-module', '--no-warnings', path.join(__dirname, 'fixtures', 'middleware-harness.mjs')], {
    cwd: ROOT,
    env: { ...process.env, SUITE_SESSION_SECRET: SECRET },
    encoding: 'utf8'
  });
  assert.equal(run.status, 0, run.stderr);
  const { config, results } = JSON.parse(run.stdout);
  assert.equal(config.runtime, 'nodejs');

  assert.deepEqual(results['anon-home'], { status: 302, location: '/entrar/?next=%2F', cache: 'no-store' });
  assert.equal(results['anon-pos-query'].location, '/entrar/?next=' + encodeURIComponent('/pos/index.html?evento=3'));
  assert.equal(results['anon-js'].status, 401);
  assert.equal(results['anon-traversal'].status, 302);
  assert.equal(results['expired-home'].status, 302);
  for (const k of ['anon-entrar', 'anon-cuenta-js', 'anon-api', 'valid-home', 'valid-js']) assert.deepEqual(results[k], { action: 'continue' }, k);
});
