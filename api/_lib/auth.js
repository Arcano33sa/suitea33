'use strict';
/*
  Suite A33 — autenticación de peticiones.
  requireUser: valida la cookie de sesión y recarga al usuario (activo + session_version vigente).
*/
const { HttpError, parseCookies } = require('./http');
const { COOKIE_NAME, verifyToken } = require('./session');
const { getUserById } = require('./users');

async function getSessionUser(db, req){
  const token = parseCookies(req)[COOKIE_NAME];
  if (!token) return null;
  const session = verifyToken(token);
  if (!session) return null;
  const user = await getUserById(db, session.userId);
  if (!user || Number(user.active) !== 1) return null;
  if (Number(user.session_version) !== session.sessionVersion) return null;
  return user;
}

async function requireUser(db, req){
  const user = await getSessionUser(db, req);
  if (!user) throw new HttpError(401, 'UNAUTHENTICATED', 'Sesión no válida o vencida. Inicia sesión.');
  return user;
}

module.exports = { getSessionUser, requireUser };
