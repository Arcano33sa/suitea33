'use strict';
/*
  POST /api/auth/login  { email, password }
  - Respuesta idéntica para correo inexistente o contraseña errónea (no permite enumerar usuarios).
  - Freno por fuerza bruta: 10 intentos fallidos por correo en 15 minutos → 429.
*/
const { handler, sendJson, readJsonBody, HttpError } = require('../../_lib/http');
const { getDb } = require('../../_lib/db');
const { verifyPassword, dummyHash } = require('../../_lib/password');
const { setSessionCookie } = require('../../_lib/session');
const { getUserWithHashByEmail, normalizeEmail, publicUser } = require('../../_lib/users');
const { writeAudit } = require('../../_lib/audit');

const MAX_FAILURES = 10;
const WINDOW_MS = 15 * 60 * 1000;

module.exports = handler(['POST'], async (req, res) => {
  const body = await readJsonBody(req, { limit: 16 * 1024 });
  const email = normalizeEmail(body.email);
  const password = typeof body.password === 'string' ? body.password : '';
  if (!email || !password) throw new HttpError(400, 'VALIDATION_ERROR', 'Correo y contraseña son obligatorios.');

  const db = await getDb();
  const since = new Date(Date.now() - WINDOW_MS).toISOString();
  const failures = await db.execute({
    sql: "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'auth.login_failed' AND record_id = ? AND at > ?",
    args: [email, since]
  });
  if (Number(failures.rows[0].n) >= MAX_FAILURES){
    await writeAudit(db, { req, action: 'auth.login_blocked', entity: 'auth', recordId: email });
    throw new HttpError(429, 'TOO_MANY_ATTEMPTS', 'Demasiados intentos fallidos. Espera unos minutos.');
  }

  const user = await getUserWithHashByEmail(db, email);
  const ok = user
    ? await verifyPassword(password, user.password_hash)
    : (await verifyPassword(password, await dummyHash()), false);

  if (!ok || Number(user.active) !== 1){
    await writeAudit(db, {
      req,
      userId: user ? user.id : null,
      action: 'auth.login_failed',
      entity: 'auth',
      recordId: email,
      after: { reason: !user ? 'unknown_email' : (!ok ? 'bad_password' : 'inactive') }
    });
    throw new HttpError(401, 'INVALID_CREDENTIALS', 'Correo o contraseña incorrectos.');
  }

  setSessionCookie(req, res, user);
  await writeAudit(db, { req, userId: user.id, action: 'auth.login', entity: 'auth', recordId: email });
  sendJson(res, 200, { ok: true, user: publicUser(user) });
});
