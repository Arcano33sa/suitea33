'use strict';
/*
  Suite A33 — crea un usuario directamente en la base configurada (primer administrador).
  La contraseña NUNCA se pasa como argumento ni se guarda en archivos:
  - se pide por consola sin mostrarla, o
  - se lee de la variable de entorno SUITE_USER_PASSWORD (útil en automatizaciones).

  Uso:
    npm run user:create -- --email jcg@arcano33.app --name "JCG"
  Para Turso, define TURSO_DATABASE_URL y TURSO_AUTH_TOKEN antes de ejecutar.
*/
const readline = require('node:readline');
const { getDb, getDbInfo, closeDb } = require('../api/_lib/db');
const { createUser, getUserWithHashByEmail, normalizeEmail } = require('../api/_lib/users');

function parseArgs(argv){
  const out = {};
  for (let i = 0; i < argv.length; i++){
    const a = argv[i];
    if (a === '--email') out.email = argv[++i];
    else if (a === '--name') out.name = argv[++i];
    else if (a === '--help' || a === '-h') out.help = true;
    else throw new Error('Argumento desconocido: ' + a);
  }
  return out;
}

function promptHidden(question){
  return new Promise((resolve, reject) => {
    if (!process.stdin.isTTY) return reject(new Error('Sin terminal interactiva: define SUITE_USER_PASSWORD.'));
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = function(str){ if (str.includes(question)) process.stdout.write(str); };
    rl.question(question, answer => { rl.close(); process.stdout.write('\n'); resolve(answer); });
  });
}

async function main(){
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.email){
    console.log('Uso: npm run user:create -- --email <correo> [--name "<nombre>"]');
    process.exitCode = args.help ? 0 : 1;
    return;
  }
  const email = normalizeEmail(args.email);
  const name = args.name || email.split('@')[0];

  let password = process.env.SUITE_USER_PASSWORD;
  if (!password){
    password = await promptHidden('Contraseña para ' + email + ': ');
    const confirm = await promptHidden('Repite la contraseña: ');
    if (password !== confirm) throw new Error('Las contraseñas no coinciden.');
  }

  const db = await getDb();
  if (await getUserWithHashByEmail(db, email)) throw new Error('Ya existe un usuario con el correo ' + email + '.');
  const row = await createUser(db, { name, email, password }, { actorId: null, req: null });
  console.log('Usuario creado: #' + row.id + ' ' + row.name + ' <' + row.email + '> en base ' + getDbInfo().mode + '.');
}

main()
  .catch(error => {
    console.error('No se pudo crear el usuario:', error.message);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
