// Ejecuta middleware.js (ESM, como en Vercel) con Request/Response web reales.
// Uso: node --experimental-detect-module tests/backend/fixtures/middleware-harness.mjs
import middleware, { config } from '../../../middleware.js';
import session from '../../../api/_lib/session.js';

const valid = session.COOKIE_NAME + '=' + session.createToken({ userId: 1, sessionVersion: 0 });
const expired = session.COOKIE_NAME + '=' + session.createToken({ userId: 1, sessionVersion: 0 }, Date.now() - 13 * 3600 * 1000);

const cases = [
  ['anon-home', '/', '', 'text/html'],
  ['anon-pos-query', '/pos/index.html?evento=3', '', 'text/html'],
  ['anon-js', '/finanzas/script.js', '', '*/*'],
  ['anon-entrar', '/entrar/', '', 'text/html'],
  ['anon-cuenta-js', '/assets/js/a33-cuenta.js', '', '*/*'],
  ['anon-api', '/api/auth/me', '', 'application/json'],
  ['anon-traversal', '/entrar/../pos/', '', 'text/html'],
  ['expired-home', '/', expired, 'text/html'],
  ['valid-home', '/', valid, 'text/html'],
  ['valid-js', '/finanzas/script.js', valid, '*/*']
];

const out = { config, results: {} };
for (const [name, path, cookie, accept] of cases){
  const headers = new Headers({ accept });
  if (cookie) headers.set('cookie', cookie);
  const res = await middleware(new Request('https://suite.example' + path, { headers }));
  out.results[name] = res === undefined
    ? { action: 'continue' }
    : { status: res.status, location: res.headers.get('location'), cache: res.headers.get('cache-control') };
}
process.stdout.write(JSON.stringify(out));
