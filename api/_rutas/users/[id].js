'use strict';
/*
  GET   /api/users/:id — detalle de un usuario.
  PATCH /api/users/:id  { name?, email?, active?, password? } — edición / desactivación.
  Si el usuario cambia su propia contraseña, se le reemite la cookie para no cerrarle la sesión.
*/
const { handler, sendJson, readJsonBody, HttpError } = require('../../_lib/http');
const { getDb } = require('../../_lib/db');
const { requireUser } = require('../../_lib/auth');
const { setSessionCookie } = require('../../_lib/session');
const { getUserById, updateUser, publicUser } = require('../../_lib/users');

function parseId(req){
  const raw = String((req.query && req.query.id) || '');
  if (!/^[1-9][0-9]{0,15}$/.test(raw)) throw new HttpError(400, 'INVALID_ID', 'Identificador inválido.');
  return Number(raw);
}

module.exports = handler(['GET', 'PATCH'], async (req, res) => {
  const db = await getDb();
  const actor = await requireUser(db, req);
  const id = parseId(req);

  if (req.method === 'GET'){
    const row = await getUserById(db, id);
    if (!row) throw new HttpError(404, 'USER_NOT_FOUND', 'Usuario no encontrado.');
    return sendJson(res, 200, { ok: true, user: publicUser(row) });
  }

  const body = await readJsonBody(req, { limit: 16 * 1024 });
  const row = await updateUser(db, id, body, { actorId: actor.id, req });
  if (Number(row.id) === Number(actor.id) && Number(row.active) === 1) setSessionCookie(req, res, row);
  sendJson(res, 200, { ok: true, user: publicUser(row) });
});
