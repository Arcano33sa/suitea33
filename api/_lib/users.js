'use strict';
/*
  Suite A33 — usuarios (sin permisos/roles por ahora: solo identidad para la bitácora).
  Los usuarios no se borran: se desactivan, para conservar el historial de quién hizo qué.
*/
const { HttpError } = require('./http');
const { hashPassword, validatePassword } = require('./password');
const { auditStatement } = require('./audit');

const EMAIL_RX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const USER_COLUMNS = 'id, email, name, active, session_version, created_at, created_by, updated_at, updated_by';

function normalizeEmail(email){
  return String(email == null ? '' : email).trim().toLowerCase();
}

function normalizeName(name){
  return String(name == null ? '' : name).replace(/\s+/g, ' ').trim();
}

function validateEmail(email){
  if (!email) return 'El correo es obligatorio.';
  if (email.length > 254 || !EMAIL_RX.test(email)) return 'El correo no es válido.';
  return '';
}

function validateName(name){
  if (!name) return 'El nombre es obligatorio.';
  if (name.length > 120) return 'El nombre es demasiado largo (máx. 120).';
  return '';
}

function publicUser(row){
  if (!row) return null;
  return {
    id: Number(row.id),
    email: String(row.email),
    name: String(row.name),
    active: Number(row.active) === 1,
    createdAt: row.created_at,
    createdBy: row.created_by == null ? null : Number(row.created_by),
    updatedAt: row.updated_at,
    updatedBy: row.updated_by == null ? null : Number(row.updated_by)
  };
}

async function getUserById(executor, id){
  const rs = await executor.execute({ sql: 'SELECT ' + USER_COLUMNS + ' FROM users WHERE id = ?', args: [Number(id)] });
  return rs.rows[0] || null;
}

async function getUserWithHashByEmail(executor, email){
  const rs = await executor.execute({ sql: 'SELECT ' + USER_COLUMNS + ', password_hash FROM users WHERE email = ?', args: [normalizeEmail(email)] });
  return rs.rows[0] || null;
}

async function listUsers(executor){
  const rs = await executor.execute('SELECT ' + USER_COLUMNS + ' FROM users ORDER BY active DESC, name COLLATE NOCASE, id');
  return rs.rows;
}

async function countUsers(executor){
  const rs = await executor.execute('SELECT COUNT(*) AS n FROM users');
  return Number(rs.rows[0].n);
}

function badRequest(message){
  return new HttpError(400, 'VALIDATION_ERROR', message);
}

async function createUser(db, { name, email, password }, { actorId = null, req = null } = {}){
  const cleanName = normalizeName(name);
  const cleanEmail = normalizeEmail(email);
  const problem = validateName(cleanName) || validateEmail(cleanEmail) || validatePassword(password);
  if (problem) throw badRequest(problem);

  const passwordHash = await hashPassword(password);
  const now = new Date().toISOString();
  const tx = await db.transaction('write');
  try{
    const dup = await tx.execute({ sql: 'SELECT id FROM users WHERE email = ?', args: [cleanEmail] });
    if (dup.rows.length) throw new HttpError(409, 'EMAIL_TAKEN', 'Ya existe un usuario con ese correo.');

    const ins = await tx.execute({
      sql: `INSERT INTO users (email, name, password_hash, active, created_at, created_by, updated_at, updated_by)
            VALUES (?, ?, ?, 1, ?, ?, ?, ?)`,
      args: [cleanEmail, cleanName, passwordHash, now, actorId, now, actorId]
    });
    const id = Number(ins.lastInsertRowid);
    const row = await getUserById(tx, id);
    await tx.execute(auditStatement({ req, userId: actorId, action: 'user.create', entity: 'users', recordId: id, after: publicUser(row), at: now }));
    await tx.commit();
    return row;
  }catch(error){
    await tx.rollback().catch(() => {});
    throw error;
  }finally{
    tx.close();
  }
}

/*
  patch: { name?, email?, active?, password? }
  - Cambiar contraseña o desactivar incrementa session_version (cierra sesiones abiertas).
  - No se puede dejar el sistema sin ningún usuario activo.
*/
async function updateUser(db, id, patch, { actorId = null, req = null } = {}){
  const src = (patch && typeof patch === 'object') ? patch : {};
  const allowed = ['name', 'email', 'active', 'password'];
  const unknown = Object.keys(src).filter(k => !allowed.includes(k));
  if (unknown.length) throw badRequest('Campos no permitidos: ' + unknown.join(', '));

  const sets = [];
  const args = [];
  let bumpSession = false;

  if ('name' in src){
    const n = normalizeName(src.name);
    const p = validateName(n); if (p) throw badRequest(p);
    sets.push('name = ?'); args.push(n);
  }
  if ('email' in src){
    const e = normalizeEmail(src.email);
    const p = validateEmail(e); if (p) throw badRequest(p);
    sets.push('email = ?'); args.push(e);
  }
  if ('active' in src){
    if (typeof src.active !== 'boolean') throw badRequest('El campo active debe ser true o false.');
    sets.push('active = ?'); args.push(src.active ? 1 : 0);
    if (!src.active) bumpSession = true;
  }
  if ('password' in src){
    const p = validatePassword(src.password); if (p) throw badRequest(p);
    sets.push('password_hash = ?'); args.push(await hashPassword(src.password));
    bumpSession = true;
  }
  if (!sets.length) throw badRequest('No hay cambios para guardar.');

  const now = new Date().toISOString();
  const tx = await db.transaction('write');
  try{
    const before = await getUserById(tx, id);
    if (!before) throw new HttpError(404, 'USER_NOT_FOUND', 'Usuario no encontrado.');

    if ('email' in src){
      const dup = await tx.execute({ sql: 'SELECT id FROM users WHERE email = ? AND id <> ?', args: [normalizeEmail(src.email), Number(id)] });
      if (dup.rows.length) throw new HttpError(409, 'EMAIL_TAKEN', 'Ya existe un usuario con ese correo.');
    }
    if (src.active === false && Number(before.active) === 1){
      const others = await tx.execute({ sql: 'SELECT COUNT(*) AS n FROM users WHERE active = 1 AND id <> ?', args: [Number(id)] });
      if (Number(others.rows[0].n) === 0) throw new HttpError(409, 'LAST_ACTIVE_USER', 'No se puede desactivar el último usuario activo.');
    }

    if (bumpSession) sets.push('session_version = session_version + 1');
    sets.push('updated_at = ?', 'updated_by = ?');
    args.push(now, actorId, Number(id));
    await tx.execute({ sql: 'UPDATE users SET ' + sets.join(', ') + ' WHERE id = ?', args });

    const after = await getUserById(tx, id);
    const auditAfter = publicUser(after);
    if ('password' in src) auditAfter.passwordChanged = true;
    await tx.execute(auditStatement({ req, userId: actorId, action: 'user.update', entity: 'users', recordId: id, before: publicUser(before), after: auditAfter, at: now }));
    await tx.commit();
    return after;
  }catch(error){
    await tx.rollback().catch(() => {});
    throw error;
  }finally{
    tx.close();
  }
}

module.exports = {
  normalizeEmail,
  normalizeName,
  publicUser,
  getUserById,
  getUserWithHashByEmail,
  listUsers,
  countUsers,
  createUser,
  updateUser
};
