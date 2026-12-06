'use strict';
/*
  GET /api/db/download — descarga una copia SQLite de la base (requiere sesión).
  La copia no incluye hashes de contraseña. Cada descarga queda en audit_log.
*/
const { handler, sendDownload } = require('../../_lib/http');
const { getDb } = require('../../_lib/db');
const { requireUser } = require('../../_lib/auth');
const { writeAudit } = require('../../_lib/audit');
const { buildSnapshot, snapshotFileName } = require('../../_lib/snapshot');

module.exports = handler(['GET'], async (req, res) => {
  const db = await getDb();
  const user = await requireUser(db, req);
  const snapshot = await buildSnapshot(db);
  const fileName = snapshotFileName();

  await writeAudit(db, {
    req,
    userId: user.id,
    action: 'db.download',
    entity: 'database',
    after: { file: fileName, bytes: snapshot.buffer.length, tables: snapshot.tables, schemaVersion: snapshot.schemaVersion }
  });

  sendDownload(req, res, snapshot.buffer, { contentType: 'application/vnd.sqlite3', fileName });
});
