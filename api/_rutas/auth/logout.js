'use strict';
/*
  POST /api/auth/logout — borra la cookie de sesión (idempotente).
*/
const { handler, sendJson } = require('../../_lib/http');
const { getDb } = require('../../_lib/db');
const { clearSessionCookie } = require('../../_lib/session');
const { getSessionUser } = require('../../_lib/auth');
const { writeAudit } = require('../../_lib/audit');

module.exports = handler(['POST'], async (req, res) => {
  const db = await getDb();
  const user = await getSessionUser(db, req);
  clearSessionCookie(req, res);
  if (user) await writeAudit(db, { req, userId: user.id, action: 'auth.logout', entity: 'auth', recordId: user.email });
  sendJson(res, 200, { ok: true });
});
