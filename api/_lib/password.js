'use strict';
/*
  Suite A33 — hash de contraseñas con scrypt (node:crypto, sin dependencias).
  Formato almacenado: scrypt$<N>$<r>$<p>$<salt base64url>$<hash base64url>
*/
const crypto = require('node:crypto');

const PARAMS = { N: 16384, r: 8, p: 1, keyLength: 64, saltLength: 16 };
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 256;

function scrypt(password, salt, keyLength, options){
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keyLength, options, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

function validatePassword(password){
  const s = typeof password === 'string' ? password : '';
  if (s.length < MIN_PASSWORD_LENGTH) return 'La contraseña debe tener al menos ' + MIN_PASSWORD_LENGTH + ' caracteres.';
  if (s.length > MAX_PASSWORD_LENGTH) return 'La contraseña es demasiado larga.';
  return '';
}

async function hashPassword(password){
  const problem = validatePassword(password);
  if (problem) throw new Error(problem);
  const salt = crypto.randomBytes(PARAMS.saltLength);
  const key = await scrypt(password, salt, PARAMS.keyLength, { N: PARAMS.N, r: PARAMS.r, p: PARAMS.p });
  return ['scrypt', PARAMS.N, PARAMS.r, PARAMS.p, salt.toString('base64url'), key.toString('base64url')].join('$');
}

async function verifyPassword(password, stored){
  const parts = String(stored || '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt' || typeof password !== 'string') return false;
  const [, N, r, p, saltB64, hashB64] = parts;
  try{
    const expected = Buffer.from(hashB64, 'base64url');
    const key = await scrypt(password, Buffer.from(saltB64, 'base64url'), expected.length, { N: Number(N), r: Number(r), p: Number(p) });
    return key.length === expected.length && crypto.timingSafeEqual(key, expected);
  }catch(_){
    return false;
  }
}

// Hash ficticio para igualar tiempos cuando el usuario no existe (evita enumerar correos).
let dummyHashPromise = null;
function dummyHash(){
  if (!dummyHashPromise) dummyHashPromise = hashPassword(crypto.randomBytes(18).toString('base64url'));
  return dummyHashPromise;
}

module.exports = { MIN_PASSWORD_LENGTH, validatePassword, hashPassword, verifyPassword, dummyHash };
