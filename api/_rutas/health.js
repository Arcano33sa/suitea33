'use strict';
/*
  GET /api/health — verifica que el backend responde y que la base de datos está accesible.
  No expone URLs, tokens ni rutas internas.
*/
const { handler, sendJson } = require('../_lib/http');
const { getDb, getDbInfo } = require('../_lib/db');
const { latestVersion } = require('../_lib/migrations');

module.exports = handler(['GET'], async (req, res) => {
  let dbOk = false;
  try{
    const db = await getDb();
    await db.execute('SELECT 1');
    dbOk = true;
  }catch(error){
    // eslint-disable-next-line no-console
    console.error('[A33 API] health: base de datos no disponible', error);
  }

  const info = getDbInfo();
  sendJson(res, dbOk ? 200 : 503, {
    ok: dbOk,
    service: 'suite-a33-api',
    time: new Date().toISOString(),
    db: {
      ok: dbOk,
      mode: info ? info.mode : null,
      schemaVersion: info ? info.schemaVersion : null,
      expectedSchemaVersion: latestVersion()
    }
  });
});
