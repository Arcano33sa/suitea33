'use strict';
/*
  Suite A33 — conexión única a SQLite (archivo local) o Turso (libSQL remoto).
  El esquema se asegura una sola vez por proceso (migraciones idempotentes).
*/
const fs = require('node:fs');
const path = require('node:path');
const { createClient } = require('@libsql/client');
const { resolveDbConfig, localFilePathFromUrl } = require('./config');
const { runMigrations } = require('./migrations');
const { applySeedIfEmpty, ensureInitialAdmin } = require('./seed');

let clientPromise = null;
let clientInfo = null;

async function openClient(){
  const config = resolveDbConfig();
  const filePath = config.filePath || localFilePathFromUrl(config.url);
  if (filePath) fs.mkdirSync(path.dirname(filePath), { recursive: true });

  const client = createClient({ url: config.url, authToken: config.authToken });
  const result = await runMigrations(client);
  // Base limpia: importa el seed inicial una sola vez (api/_lib/seed.js).
  const seed = await applySeedIfEmpty(client);
  if (seed.applied) console.log('[suite-a33] Seed inicial aplicado: ' + seed.kv + ' claves, ' + seed.records + ' registros.');
  // Sin usuarios: administrador inicial desde SUITE_ADMIN_PASSWORD (si está definido).
  const admin = await ensureInitialAdmin(client);
  if (admin.created) console.log('[suite-a33] Usuario inicial creado: ' + admin.email + '.');
  clientInfo = { mode: config.mode, schemaVersion: result.version, seed: seed.reason };
  return client;
}

function getDb(){
  if (!clientPromise){
    clientPromise = openClient().catch(error => {
      clientPromise = null; // permitir reintento en la siguiente petición
      throw error;
    });
  }
  return clientPromise;
}

function getDbInfo(){
  return clientInfo ? { ...clientInfo } : null;
}

async function closeDb(){
  const pending = clientPromise;
  clientPromise = null;
  clientInfo = null;
  if (!pending) return;
  try{ (await pending).close(); }catch(_){ }
}

module.exports = { getDb, getDbInfo, closeDb };
