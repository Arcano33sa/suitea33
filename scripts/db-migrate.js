'use strict';
/*
  Suite A33 — aplica migraciones pendientes a la base configurada
  (archivo local por defecto, o Turso con TURSO_DATABASE_URL + TURSO_AUTH_TOKEN).

  Uso: npm run db:migrate
*/
const { getDb, getDbInfo, closeDb } = require('../api/_lib/db');
const { latestVersion } = require('../api/_lib/migrations');

(async () => {
  try{
    await getDb(); // abre la conexión y ejecuta runMigrations
    const info = getDbInfo();
    // eslint-disable-next-line no-console
    console.log('Base: ' + info.mode + ' · esquema v' + info.schemaVersion + ' (esperado v' + latestVersion() + ')');
    await closeDb();
  }catch(error){
    // eslint-disable-next-line no-console
    console.error('No se pudieron aplicar las migraciones:', error.message);
    await closeDb();
    process.exitCode = 1;
  }
})();
