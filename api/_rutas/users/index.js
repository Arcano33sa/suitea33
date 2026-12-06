'use strict';
/*
  GET  /api/users  — lista de usuarios (requiere sesión).
  POST /api/users  { name, email, password } — alta de usuario (requiere sesión; sin permisos por ahora).
*/
const { handler, sendJson, readJsonBody } = require('../../_lib/http');
const { getDb } = require('../../_lib/db');
const { requireUser } = require('../../_lib/auth');
const { listUsers, createUser, publicUser } = require('../../_lib/users');

module.exports = handler(['GET', 'POST'], async (req, res) => {
  const db = await getDb();
  const actor = await requireUser(db, req);

  if (req.method === 'GET'){
    const rows = await listUsers(db);
    return sendJson(res, 200, { ok: true, users: rows.map(publicUser) });
  }

  const body = await readJsonBody(req, { limit: 16 * 1024 });
  const row = await createUser(db, body, { actorId: actor.id, req });
  sendJson(res, 201, { ok: true, user: publicUser(row) });
});
