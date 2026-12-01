'use strict';
/*
  Suite A33 — sesión firmada (HMAC-SHA256) en cookie httpOnly.

  - El token no se guarda en localStorage: el navegador lo envía solo y JS no puede leerlo.
  - Revocación: cada petición recarga al usuario; si está inactivo o su session_version
    cambió (cambio de contraseña, cierre de sesiones), el token deja de valer.
  - Vigencia: 12 horas; luego hay que volver a iniciar sesión.
  - Secreto: SUITE_SESSION_SECRET (obligatorio en Vercel). En local se genera y guarda en
    data/session-secret (ignorado por git).
*/
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT_DIR, ConfigError } = require('./config');
const { appendHeader, isSecureRequest } = require('./http');

const COOKIE_NAME = 'a33_sid';
const SESSION_TTL_SECONDS = 12 * 60 * 60; // 12 horas (una jornada)
const LOCAL_SECRET_PATH = path.join(ROOT_DIR, 'data', 'session-secret');
const MIN_SECRET_LENGTH = 32;

let cachedSecret = null;

function getSecret(){
  if (cachedSecret) return cachedSecret;
  const fromEnv = String(process.env.SUITE_SESSION_SECRET || '').trim();
  if (fromEnv){
    if (fromEnv.length < MIN_SECRET_LENGTH) throw new ConfigError('SUITE_SESSION_SECRET debe tener al menos ' + MIN_SECRET_LENGTH + ' caracteres.');
    cachedSecret = fromEnv;
    return cachedSecret;
  }
  if (process.env.VERCEL) throw new ConfigError('En Vercel se requiere SUITE_SESSION_SECRET.');

  try{
    const existing = fs.readFileSync(LOCAL_SECRET_PATH, 'utf8').trim();
    if (existing.length >= MIN_SECRET_LENGTH){ cachedSecret = existing; return cachedSecret; }
  }catch(_){ }
  const generated = crypto.randomBytes(48).toString('base64url');
  fs.mkdirSync(path.dirname(LOCAL_SECRET_PATH), { recursive: true });
  fs.writeFileSync(LOCAL_SECRET_PATH, generated + '\n', { mode: 0o600 });
  cachedSecret = generated;
  return cachedSecret;
}

function sign(data){
  return crypto.createHmac('sha256', getSecret()).update(data).digest('base64url');
}

function createToken({ userId, sessionVersion }, nowMs = Date.now()){
  const iat = Math.floor(nowMs / 1000);
  const payload = { u: Number(userId), v: Number(sessionVersion) || 0, iat, exp: iat + SESSION_TTL_SECONDS };
  const data = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return data + '.' + sign(data);
}

function verifyToken(token, nowMs = Date.now()){
  const s = String(token || '');
  const dot = s.indexOf('.');
  if (dot <= 0 || dot !== s.lastIndexOf('.')) return null;
  const data = s.slice(0, dot);
  const given = Buffer.from(s.slice(dot + 1), 'base64url');
  const expected = Buffer.from(sign(data), 'base64url');
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  let payload;
  try{ payload = JSON.parse(Buffer.from(data, 'base64url').toString('utf8')); }catch(_){ return null; }
  if (!payload || !Number.isInteger(payload.u) || !Number.isInteger(payload.exp)) return null;
  if (payload.exp <= Math.floor(nowMs / 1000)) return null;
  return { userId: payload.u, sessionVersion: Number(payload.v) || 0, issuedAt: payload.iat, expiresAt: payload.exp };
}

function cookieAttributes(req, maxAge){
  const attrs = ['Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=' + maxAge];
  if (isSecureRequest(req)) attrs.push('Secure');
  return attrs.join('; ');
}

function setSessionCookie(req, res, user){
  const token = createToken({ userId: user.id, sessionVersion: user.session_version });
  appendHeader(res, 'Set-Cookie', COOKIE_NAME + '=' + token + '; ' + cookieAttributes(req, SESSION_TTL_SECONDS));
}

function clearSessionCookie(req, res){
  appendHeader(res, 'Set-Cookie', COOKIE_NAME + '=; ' + cookieAttributes(req, 0));
}

function _resetSecretCacheForTests(){ cachedSecret = null; }

module.exports = {
  COOKIE_NAME,
  SESSION_TTL_SECONDS,
  createToken,
  verifyToken,
  setSessionCookie,
  clearSessionCookie,
  _resetSecretCacheForTests
};
