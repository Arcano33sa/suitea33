'use strict';
/*
  Refactor SQLite — Etapa 2: autenticación y usuarios (backend).
  Ejecutar: npm run test:backend
  Usa una base SQLite temporal y un secreto de sesión de prueba.
*/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'a33-backend-e2-'));
process.env.SUITE_DB_URL = 'file:' + path.join(TMP_DIR, 'auth.db');
process.env.SUITE_SESSION_SECRET = 'secreto-de-prueba-'.padEnd(48, 'x');
delete process.env.VERCEL;

const { hashPassword, verifyPassword, validatePassword } = require('../../api/_lib/password');
const { createToken, verifyToken, SESSION_TTL_SECONDS, COOKIE_NAME } = require('../../api/_lib/session');
const { getDb, closeDb } = require('../../api/_lib/db');
const { createUser } = require('../../api/_lib/users');
const { createDevServer } = require('../../scripts/dev-server');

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

function request(method, pathname, { body, cookie, contentType } = {}){
  return new Promise((resolve, reject) => {
    const headers = {};
    let payload;
    if (body !== undefined){
      payload = typeof body === 'string' ? body : JSON.stringify(body);
      headers['Content-Type'] = contentType || 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }
    if (cookie) headers.Cookie = cookie;
    const req = http.request({ host: '127.0.0.1', port, path: pathname, method, headers }, res => {
      let text = '';
      res.on('data', c => { text += c; });
      res.on('end', () => {
        let json = null;
        try{ json = JSON.parse(text); }catch(_){ }
        resolve({ status: res.statusCode, headers: res.headers, json, text });
      });
    });
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

function sessionCookieFrom(res){
  const set = [].concat(res.headers['set-cookie'] || []);
  const line = set.find(l => l.startsWith(COOKIE_NAME + '='));
  return line ? line.split(';')[0] : null;
}

async function login(email, password){
  const res = await request('POST', '/api/auth/login', { body: { email, password } });
  return { res, cookie: sessionCookieFrom(res) };
}

// ---------- Unidades ----------

test('password: hash scrypt verificable, sal distinta, rechaza incorrectas', async () => {
  const h1 = await hashPassword('clave-ejemplo');
  const h2 = await hashPassword('clave-ejemplo');
  assert.match(h1, /^scrypt\$16384\$8\$1\$/);
  assert.notEqual(h1, h2);
  assert.equal(await verifyPassword('clave-ejemplo', h1), true);
  assert.equal(await verifyPassword('clave-ejemplX', h1), false);
  assert.equal(await verifyPassword('clave-ejemplo', 'basura'), false);
  assert.ok(validatePassword('corta'));
  assert.equal(validatePassword('ochochar'), '');
});

test('session: token firmado, rechaza manipulación y vencimiento', () => {
  const now = Date.now();
  const token = createToken({ userId: 5, sessionVersion: 2 }, now);
  assert.deepEqual(verifyToken(token, now).userId, 5);
  assert.equal(verifyToken(token, now).sessionVersion, 2);

  const [data, sig] = token.split('.');
  const forged = Buffer.from(JSON.stringify({ u: 1, v: 2, iat: 0, exp: 9999999999 })).toString('base64url');
  assert.equal(verifyToken(forged + '.' + sig, now), null);
  assert.equal(verifyToken(data + '.' + sig.slice(0, -2) + 'AA', now), null);
  assert.equal(verifyToken('sinpunto', now), null);
  assert.equal(verifyToken(token, now + (SESSION_TTL_SECONDS + 1) * 1000), null);
});

// ---------- Flujo HTTP completo ----------

test('flujo: sin usuarios /me indica setupRequired', async () => {
  const me = await request('GET', '/api/auth/me');
  assert.equal(me.status, 401);
  assert.equal(me.json.setupRequired, true);
});

test('flujo completo de login, usuarios, sesiones y bitácora', async () => {
  const db = await getDb();
  const admin = await createUser(db, { name: 'Admin', email: 'Admin@Arcano33.app', password: 'clave-admin-1' });
  assert.equal(admin.email, 'admin@arcano33.app');

  // /me sin sesión, ya con usuarios
  const me0 = await request('GET', '/api/auth/me');
  assert.equal(me0.status, 401);
  assert.equal(me0.json.setupRequired, false);

  // Credenciales erróneas: misma respuesta para correo inexistente y contraseña mala
  const bad1 = await login('admin@arcano33.app', 'incorrecta');
  const bad2 = await login('nadie@arcano33.app', 'incorrecta');
  assert.equal(bad1.res.status, 401);
  assert.equal(bad2.res.status, 401);
  assert.equal(bad1.res.json.message, bad2.res.json.message);
  assert.equal(bad1.cookie, null);

  // Login correcto (correo sin distinguir mayúsculas)
  const ok = await login('ADMIN@arcano33.app', 'clave-admin-1');
  assert.equal(ok.res.status, 200);
  assert.equal(ok.res.json.user.email, 'admin@arcano33.app');
  assert.equal(ok.res.json.user.password_hash, undefined);
  const setCookie = [].concat(ok.res.headers['set-cookie'])[0];
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Lax/);
  assert.match(setCookie, /Path=\//);
  const adminCookie = ok.cookie;

  const me = await request('GET', '/api/auth/me', { cookie: adminCookie });
  assert.equal(me.status, 200);
  assert.equal(me.json.user.name, 'Admin');

  // Rutas protegidas
  assert.equal((await request('GET', '/api/users')).status, 401);
  assert.equal((await request('GET', '/api/users', { cookie: COOKIE_NAME + '=basura.firma' })).status, 401);

  // Alta: exige JSON, valida, evita duplicados
  const noJson = await request('POST', '/api/users', { cookie: adminCookie, body: 'name=x', contentType: 'application/x-www-form-urlencoded' });
  assert.equal(noJson.status, 415);
  const invalid = await request('POST', '/api/users', { cookie: adminCookie, body: { name: '', email: 'x', password: '1' } });
  assert.equal(invalid.status, 400);
  const created = await request('POST', '/api/users', { cookie: adminCookie, body: { name: '  Ana   Pérez ', email: 'ana@arcano33.app', password: 'clave-ana-1' } });
  assert.equal(created.status, 201);
  assert.equal(created.json.user.name, 'Ana Pérez');
  assert.equal(created.json.user.createdBy, admin.id);
  const anaId = created.json.user.id;
  const dup = await request('POST', '/api/users', { cookie: adminCookie, body: { name: 'Otra', email: 'ANA@arcano33.app', password: 'clave-ana-2' } });
  assert.equal(dup.status, 409);

  // Listado y detalle
  const list = await request('GET', '/api/users', { cookie: adminCookie });
  assert.equal(list.status, 200);
  assert.deepEqual(list.json.users.map(u => u.email).sort(), ['admin@arcano33.app', 'ana@arcano33.app']);
  assert.ok(list.json.users.every(u => !('password_hash' in u)));
  assert.equal((await request('GET', '/api/users/' + anaId, { cookie: adminCookie })).json.user.email, 'ana@arcano33.app');
  assert.equal((await request('GET', '/api/users/999', { cookie: adminCookie })).status, 404);
  assert.equal((await request('GET', '/api/users/abc', { cookie: adminCookie })).status, 400);

  // Edición
  const renamed = await request('PATCH', '/api/users/' + anaId, { cookie: adminCookie, body: { name: 'Ana P.' } });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.json.user.name, 'Ana P.');
  assert.equal(renamed.json.user.updatedBy, admin.id);
  assert.equal((await request('PATCH', '/api/users/' + anaId, { cookie: adminCookie, body: { role: 'admin' } })).status, 400);
  assert.equal((await request('PATCH', '/api/users/' + anaId, { cookie: adminCookie, body: { email: 'admin@arcano33.app' } })).status, 409);

  // Ana inicia sesión; desactivarla invalida su sesión y su login
  const anaLogin = await login('ana@arcano33.app', 'clave-ana-1');
  assert.equal(anaLogin.res.status, 200);
  assert.equal((await request('GET', '/api/auth/me', { cookie: anaLogin.cookie })).status, 200);
  const off = await request('PATCH', '/api/users/' + anaId, { cookie: adminCookie, body: { active: false } });
  assert.equal(off.status, 200);
  assert.equal(off.json.user.active, false);
  assert.equal((await request('GET', '/api/auth/me', { cookie: anaLogin.cookie })).status, 401);
  assert.equal((await login('ana@arcano33.app', 'clave-ana-1')).res.status, 401);

  // No se puede desactivar al último usuario activo
  const last = await request('PATCH', '/api/users/' + admin.id, { cookie: adminCookie, body: { active: false } });
  assert.equal(last.status, 409);
  assert.equal(last.json.error, 'LAST_ACTIVE_USER');

  // Cambio de la propia contraseña: la sesión actual sigue (cookie reemitida), la vieja no
  const pw = await request('PATCH', '/api/users/' + admin.id, { cookie: adminCookie, body: { password: 'clave-admin-2' } });
  assert.equal(pw.status, 200);
  const renewed = sessionCookieFrom(pw);
  assert.ok(renewed);
  assert.equal((await request('GET', '/api/auth/me', { cookie: adminCookie })).status, 401);
  assert.equal((await request('GET', '/api/auth/me', { cookie: renewed })).status, 200);
  assert.equal((await login('admin@arcano33.app', 'clave-admin-1')).res.status, 401);
  const relog = await login('admin@arcano33.app', 'clave-admin-2');
  assert.equal(relog.res.status, 200);

  // Logout borra la cookie
  const out = await request('POST', '/api/auth/logout', { cookie: relog.cookie });
  assert.equal(out.status, 200);
  assert.match([].concat(out.headers['set-cookie'])[0], /Max-Age=0/);

  // Bitácora: registra acciones y nunca contraseñas ni hashes
  const audit = await db.execute('SELECT action, user_id, before, after FROM audit_log ORDER BY id');
  const actions = audit.rows.map(r => r.action);
  for (const a of ['user.create', 'auth.login_failed', 'auth.login', 'user.update', 'auth.logout']) assert.ok(actions.includes(a), 'falta ' + a);
  const dump = JSON.stringify(audit.rows);
  for (const secret of ['clave-admin-1', 'clave-admin-2', 'clave-ana-1', 'scrypt$']) assert.ok(!dump.includes(secret), 'la bitácora filtra ' + secret);
  const pwChange = audit.rows.find(r => r.action === 'user.update' && String(r.after).includes('passwordChanged'));
  assert.ok(pwChange);
  assert.equal(Number(pwChange.user_id), admin.id);
});

test('login: freno de fuerza bruta tras 10 fallos', async () => {
  const db = await getDb();
  await createUser(db, { name: 'Bruta', email: 'bruta@arcano33.app', password: 'clave-bruta-1' });
  for (let i = 0; i < 10; i++) assert.equal((await login('bruta@arcano33.app', 'mala-' + i)).res.status, 401);
  const blocked = await login('bruta@arcano33.app', 'clave-bruta-1');
  assert.equal(blocked.res.status, 429);
  assert.equal(blocked.cookie, null);
});

test('login: valida cuerpo', async () => {
  assert.equal((await request('POST', '/api/auth/login', { body: {} })).status, 400);
  assert.equal((await request('POST', '/api/auth/login', { body: '{malo' })).status, 400);
  assert.equal((await request('GET', '/api/auth/login')).status, 405);
});
