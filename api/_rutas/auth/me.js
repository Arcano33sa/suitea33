'use strict';
/*
  GET /api/auth/me — usuario de la sesión actual.
  401 si no hay sesión; setupRequired=true si todavía no existe ningún usuario.
*/
const { handler, sendJson, sendError } = require('../../_lib/http');
const { getDb } = require('../../_lib/db');
const { getSessionUser } = require('../../_lib/auth');
const { publicUser, countUsers } = require('../../_lib/users');

module.exports = handler(['GET'], async (req, res) => {
  const db = await getDb();
  const user = await getSessionUser(db, req);
  if (!user){
    const setupRequired = (await countUsers(db)) === 0;
    return sendError(res, 401, 'UNAUTHENTICATED', 'Sesión no válida o vencida. Inicia sesión.', { setupRequired });
  }
  sendJson(res, 200, { ok: true, user: publicUser(user) });
});
