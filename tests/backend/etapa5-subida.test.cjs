'use strict';
/*
  Refactor SQLite — Etapa 5: subir los datos locales de un dispositivo (sin importarlos).
  Ejecutar: node --test tests/backend/etapa5-subida.test.cjs
*/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

let playwright;
try{ playwright = require('playwright'); }
catch(_){ playwright = require(path.join(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')); }

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'a33-e5-'));
process.env.SUITE_DB_URL = 'file:' + path.join(TMP_DIR, 'e5.db');
process.env.SUITE_SESSION_SECRET = 'secreto-de-prueba-e5-'.padEnd(48, 'x');
delete process.env.VERCEL;

const { getDb, closeDb } = require('../../api/_lib/db');
const { createUser } = require('../../api/_lib/users');
const { createDevServer } = require('../../scripts/dev-server');

const ADMIN = { name: 'Admin E5', email: 'admin5@arcano33.app', password: 'clave-admin-e5' };

let server;
let origin;
let browser;
let cookie;

function call(method, pathname, body, extraHeaders = {}){
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const headers = { Cookie: cookie, ...extraHeaders };
    if (data != null){ headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(data); }
    const req = http.request({ host: '127.0.0.1', port: server.address().port, path: pathname, method, headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks);
        let json = null;
        try{ json = JSON.parse(raw.toString('utf8')); }catch(_){ }
        resolve({ status: res.statusCode, headers: res.headers, raw, json });
      });
    });
    req.on('error', reject);
    req.end(data);
  });
}

function sampleBackup(){
  return {
    meta: { appName: 'Suite A33', backupType: 'full', exportMode: 'full', exportedAt: '2026-12-01T10:00:00.000Z', schemaVersion: 8, dbVersions: { 'a33-pos': 37 } },
    data: {
      indexedDB: {
        'a33-pos': { sales: [{ id: 1, total: 10, nota: 'café ☕ 🍷' }, { id: 2, total: 20 }], events: [{ id: 7, name: 'Feria Ñ' }] },
        finanzasDB: { journal: [{ id: 'x1', monto: 5 }] }
      },
      localStorage: { arcano33_tema: '"oscuro"', a33_prueba: '{"emoji":"🍇"}' }
    }
  };
}

// Corta por bytes arbitrarios de caracteres, evitando partir pares sustitutos (como el cliente).
function split(text, size){
  const out = [];
  let i = 0;
  while (i < text.length){
    let end = Math.min(i + size, text.length);
    if (end < text.length){ const c = text.charCodeAt(end - 1); if (c >= 0xD800 && c <= 0xDBFF) end -= 1; }
    out.push(text.slice(i, end));
    i = end;
  }
  return out;
}

async function openUpload(text, parts, overrides = {}){
  const bytes = Buffer.from(text, 'utf8');
  const r = await call('POST', '/api/uploads', {
    deviceLabel: 'iPad de caja', totalParts: parts.length, totalBytes: bytes.length,
    sha256: crypto.createHash('sha256').update(bytes).digest('hex'), ...overrides
  });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  return r.json.upload.id;
}

test.before(async () => {
  server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = 'http://127.0.0.1:' + server.address().port;
  const db = await getDb();
  await createUser(db, ADMIN);
  cookie = '';
  const login = await call('POST', '/api/auth/login', { email: ADMIN.email, password: ADMIN.password });
  assert.equal(login.status, 200);
  cookie = String(login.headers['set-cookie'][0]).split(';')[0];
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  browser = await playwright.chromium.launch({ headless: true, ...(fs.existsSync(chrome) ? { executablePath: chrome } : {}) });
});

test.after(async () => {
  if (browser) await browser.close();
  server.close();
  await closeDb();
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
});

test('sin sesión no se puede listar ni subir', async () => {
  const saved = cookie;
  cookie = '';
  try{
    assert.equal((await call('GET', '/api/uploads')).status, 401);
    assert.equal((await call('POST', '/api/uploads', { deviceLabel: 'x', totalParts: 1, totalBytes: 1, sha256: 'a'.repeat(64) })).status, 401);
    assert.equal((await call('POST', '/api/uploads/1', { type: 'part', index: 0, data: 'x' })).status, 401);
  }finally{ cookie = saved; }
});

test('validaciones al abrir una subida', async () => {
  const base = { deviceLabel: 'Tel', totalParts: 1, totalBytes: 10, sha256: 'a'.repeat(64) };
  for (const [patch, code] of [
    [{ deviceLabel: '  ' }, 'DEVICE_LABEL_REQUIRED'],
    [{ deviceLabel: 'x'.repeat(81) }, 'DEVICE_LABEL_TOO_LONG'],
    [{ totalParts: 0 }, 'INVALID_TOTAL_PARTS'],
    [{ totalParts: 401 }, 'INVALID_TOTAL_PARTS'],
    [{ totalBytes: 0 }, 'INVALID_TOTAL_BYTES'],
    [{ sha256: 'xyz' }, 'INVALID_SHA256']
  ]){
    const r = await call('POST', '/api/uploads', { ...base, ...patch });
    assert.equal(r.status, 400, code);
    assert.equal(r.json.error, code);
  }
});

test('subida por partes: verifica, resume, conserva bytes exactos y no aplica nada', async () => {
  const text = JSON.stringify(sampleBackup());
  const parts = split(text, 37); // muchas partes, incluidos cortes cerca de emojis
  assert.ok(parts.length > 5);
  const id = await openUpload(text, parts);

  // Completar antes de tiempo: faltan partes
  const early = await call('POST', '/api/uploads/' + id, { type: 'complete' });
  assert.equal(early.status, 409);
  assert.equal(early.json.error, 'UPLOAD_INCOMPLETE');

  for (let i = 0; i < parts.length; i++){
    const r = await call('POST', '/api/uploads/' + id, { type: 'part', index: i, data: parts[i] });
    assert.equal(r.status, 200);
  }
  // Reenviar una parte (respuesta perdida) es seguro
  assert.equal((await call('POST', '/api/uploads/' + id, { type: 'part', index: 2, data: parts[2] })).status, 200);
  // Índice fuera de rango
  assert.equal((await call('POST', '/api/uploads/' + id, { type: 'part', index: parts.length, data: 'x' })).json.error, 'INVALID_PART_INDEX');

  const done = await call('POST', '/api/uploads/' + id, { type: 'complete' });
  assert.equal(done.status, 200, JSON.stringify(done.json));
  const up = done.json.upload;
  assert.equal(up.status, 'completo');
  assert.equal(up.summary.indexedDBRecords, 4);
  assert.equal(up.summary.localStorageKeys, 2);
  assert.deepEqual(up.summary.databases, { 'a33-pos': { sales: 2, events: 1 }, finanzasDB: { journal: 1 } });
  assert.equal(up.createdByName, 'Admin E5');

  // Completar de nuevo: idempotente. Enviar partes después: cerrado.
  assert.equal((await call('POST', '/api/uploads/' + id, { type: 'complete' })).status, 200);
  assert.equal((await call('POST', '/api/uploads/' + id, { type: 'part', index: 0, data: 'x' })).json.error, 'UPLOAD_CLOSED');

  // El contenido descargado es idéntico byte a byte
  const content = await call('GET', '/api/uploads/' + id + '?contenido=1');
  assert.equal(content.status, 200);
  assert.match(content.headers['content-disposition'], /subida-\d+\.json/);
  assert.ok(content.raw.equals(Buffer.from(text, 'utf8')));

  // Lista
  const list = await call('GET', '/api/uploads');
  assert.ok(list.json.uploads.some(u => u.id === id && u.status === 'completo' && u.deviceLabel === 'iPad de caja'));

  // Nada se aplicó a la Suite y quedó auditado
  const db = await getDb();
  assert.equal(Number((await db.execute('SELECT COUNT(*) AS n FROM kv')).rows[0].n), 0);
  assert.equal(Number((await db.execute('SELECT COUNT(*) AS n FROM records')).rows[0].n), 0);
  const actions = (await db.execute({ sql: "SELECT action FROM audit_log WHERE entity = 'upload' AND record_id = ? ORDER BY id", args: [String(id)] })).rows.map(r => r.action);
  assert.deepEqual(actions, ['upload.create', 'upload.complete', 'upload.download']);
});

test('paquetes alterados o que no son respaldos completos se rechazan', async () => {
  // Huella que no coincide
  const text = JSON.stringify(sampleBackup());
  const bad = await openUpload(text, [text], { sha256: 'b'.repeat(64) });
  await call('POST', '/api/uploads/' + bad, { type: 'part', index: 0, data: text });
  const r1 = await call('POST', '/api/uploads/' + bad, { type: 'complete' });
  assert.equal(r1.status, 422);
  assert.equal(r1.json.upload.status, 'rechazado');
  assert.match(r1.json.message, /SHA-256/);
  assert.equal((await call('GET', '/api/uploads/' + bad + '?contenido=1')).status, 409);

  // Tamaño declarado distinto
  const sz = await openUpload(text, [text], { totalBytes: Buffer.byteLength(text) + 1 });
  await call('POST', '/api/uploads/' + sz, { type: 'part', index: 0, data: text });
  assert.match((await call('POST', '/api/uploads/' + sz, { type: 'complete' })).json.message, /tamaño/);

  // Respaldo parcial / JSON inválido
  for (const payload of [JSON.stringify({ meta: { backupType: 'partial' }, data: { indexedDB: {}, localStorage: {} } }), '{no es json']){
    const id = await openUpload(payload, [payload]);
    await call('POST', '/api/uploads/' + id, { type: 'part', index: 0, data: payload });
    const r = await call('POST', '/api/uploads/' + id, { type: 'complete' });
    assert.equal(r.status, 422);
    assert.match(r.json.message, /Paquete inválido/);
  }
  assert.equal((await call('GET', '/api/uploads/99999')).status, 404);
});

test('la descarga SQLite (Etapa 4) sigue funcionando e incluye las subidas', async () => {
  const r = await call('GET', '/api/db/download');
  assert.equal(r.status, 200);
  const file = path.join(TMP_DIR, 'copia.db');
  fs.writeFileSync(file, r.raw);
  const { createClient } = require('@libsql/client');
  const copy = createClient({ url: 'file:' + file });
  try{
    assert.ok(Number((await copy.execute('SELECT COUNT(*) AS n FROM uploads')).rows[0].n) >= 4);
    assert.ok(Number((await copy.execute('SELECT COUNT(*) AS n FROM upload_parts')).rows[0].n) > 5);
  }finally{ copy.close(); }
});

test('Configuración > Base de datos: sube los datos de este navegador sin cambiarlos', async () => {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const ok = await context.request.post(origin + '/api/auth/login', { data: { email: ADMIN.email, password: ADMIN.password } });
  assert.equal(ok.status(), 200);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(origin + '/configuracion/');
  await page.waitForSelector('[data-a33-cuenta-slot] .a33-cuenta-chip');

  // Datos locales de prueba (contexto desechable)
  await page.evaluate(() => new Promise((resolve, reject) => {
    localStorage.setItem('arcano33_prueba_e5', JSON.stringify({ nota: 'uva 🍇 ñ' }));
    const req = indexedDB.open('a33-prueba-e5', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('ventas', { keyPath: 'id' });
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const tx = req.result.transaction('ventas', 'readwrite');
      tx.objectStore('ventas').put({ id: 1, total: 15.5 });
      tx.objectStore('ventas').put({ id: 2, total: 7, nota: 'café' });
      tx.oncomplete = () => { req.result.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  }));

  await page.click('#cfg-tab-database');
  await page.waitForSelector('#cfg-panel-database:not([hidden])');
  await page.waitForSelector('#cfg-upload-list .cfg-upload-item');

  // Sin nombre de dispositivo
  await page.click('#cfg-upload-start');
  await page.waitForFunction(() => /nombre para este dispositivo/.test(document.getElementById('cfg-upload-status').textContent));

  await page.fill('#cfg-upload-device', 'Navegador de prueba');
  await page.click('#cfg-upload-start');
  await page.waitForFunction(() => /completa y verificada/.test(document.getElementById('cfg-upload-status').textContent), null, { timeout: 30000 });
  assert.match(await page.textContent('#cfg-upload-status'), /2 registros|registros/);
  const item = page.locator('#cfg-upload-list .cfg-upload-item[data-status="completo"]', { hasText: 'Navegador de prueba' });
  await item.waitFor();
  const href = await item.locator('a').getAttribute('href');

  // El paquete recibido contiene los datos locales
  const content = await context.request.get(origin + href);
  assert.equal(content.status(), 200);
  const backup = JSON.parse(await content.text());
  assert.equal(backup.meta.backupType, 'full');
  assert.deepEqual(backup.data.indexedDB['a33-prueba-e5'].ventas.map(r => r.id), [1, 2]);
  assert.deepEqual(JSON.parse(backup.data.localStorage.arcano33_prueba_e5), { nota: 'uva 🍇 ñ' });

  // Los datos locales siguen intactos
  assert.equal(await page.evaluate(() => localStorage.getItem('arcano33_prueba_e5')), JSON.stringify({ nota: 'uva 🍇 ñ' }));
  const count = await page.evaluate(() => new Promise(resolve => {
    const req = indexedDB.open('a33-prueba-e5');
    req.onsuccess = () => { const r = req.result.transaction('ventas').objectStore('ventas').count(); r.onsuccess = () => { req.result.close(); resolve(r.result); }; };
  }));
  assert.equal(count, 2);

  assert.deepEqual(errors, []);
  await context.close();
});
