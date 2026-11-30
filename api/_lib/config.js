'use strict';
/*
  Suite A33 — configuración del backend.

  Resolución de la base de datos (en este orden):
  1. SUITE_DB_URL (+ SUITE_DB_AUTH_TOKEN opcional): URL explícita (útil en pruebas).
  2. TURSO_DATABASE_URL + TURSO_AUTH_TOKEN: producción (Turso).
  3. Archivo local data/suite-a33.db: solo fuera de Vercel (desarrollo).

  En Vercel el sistema de archivos es efímero: sin Turso configurado se falla
  explícitamente en vez de guardar datos que se perderían.
*/
const path = require('node:path');

const ROOT_DIR = path.resolve(__dirname, '..', '..');
const DEFAULT_LOCAL_DB_PATH = path.join(ROOT_DIR, 'data', 'suite-a33.db');

class ConfigError extends Error {
  constructor(message){
    super(message);
    this.name = 'ConfigError';
    this.code = 'CONFIG_ERROR';
  }
}

function clean(value){
  return String(value == null ? '' : value).trim();
}

function resolveDbConfig(env){
  const e = env || process.env;
  const explicitUrl = clean(e.SUITE_DB_URL);
  if (explicitUrl){
    return {
      mode: explicitUrl.startsWith('file:') ? 'local' : 'remote',
      url: explicitUrl,
      authToken: clean(e.SUITE_DB_AUTH_TOKEN) || undefined
    };
  }

  const tursoUrl = clean(e.TURSO_DATABASE_URL);
  if (tursoUrl){
    const authToken = clean(e.TURSO_AUTH_TOKEN);
    if (!authToken) throw new ConfigError('TURSO_DATABASE_URL está definido pero falta TURSO_AUTH_TOKEN.');
    return { mode: 'turso', url: tursoUrl, authToken };
  }

  if (clean(e.VERCEL)){
    throw new ConfigError('En Vercel se requiere TURSO_DATABASE_URL y TURSO_AUTH_TOKEN (no hay disco persistente).');
  }

  return { mode: 'local', url: 'file:' + DEFAULT_LOCAL_DB_PATH, authToken: undefined, filePath: DEFAULT_LOCAL_DB_PATH };
}

function localFilePathFromUrl(url){
  const s = clean(url);
  if (!s.startsWith('file:')) return '';
  const raw = s.slice('file:'.length);
  if (!raw || raw === ':memory:') return '';
  return path.isAbsolute(raw) ? raw : path.join(ROOT_DIR, raw);
}

module.exports = {
  ROOT_DIR,
  DEFAULT_LOCAL_DB_PATH,
  ConfigError,
  resolveDbConfig,
  localFilePathFromUrl
};
