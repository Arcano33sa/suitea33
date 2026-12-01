'use strict';
/*
  Suite A33 — utilidades HTTP sin framework.
  Solo usa la API nativa de Node (req/res), compatible con Vercel y con el servidor local.
*/

const DEFAULT_BODY_LIMIT = 1024 * 1024; // 1 MB

class HttpError extends Error {
  constructor(status, code, message, extra){
    super(message || code);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    if (extra && typeof extra === 'object') this.extra = extra; // campos adicionales para el cuerpo JSON
  }
}

function sendJson(res, status, payload){
  const body = JSON.stringify(payload == null ? null : payload);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(body);
}

function sendError(res, status, code, message, extra){
  sendJson(res, status, Object.assign({ ok: false, error: code, message: message || '' }, extra || {}));
}

/*
  Descarga de un archivo (Buffer). Si el cliente acepta gzip, se comprime: en Vercel las
  respuestas de funciones tienen un tope (~4,5 MB) y las bases SQLite/JSON comprimen mucho.
*/
function sendDownload(req, res, buffer, { contentType, fileName }){
  const zlib = require('node:zlib');
  const accepts = /\bgzip\b/i.test(String((req && req.headers && req.headers['accept-encoding']) || ''));
  const body = accepts ? zlib.gzipSync(buffer, { level: 6 }) : buffer;
  res.statusCode = 200;
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Disposition', 'attachment; filename="' + String(fileName).replace(/"/g, '') + '"');
  res.setHeader('Content-Length', String(body.length));
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Vary', 'Accept-Encoding');
  if (accepts) res.setHeader('Content-Encoding', 'gzip');
  res.end(body);
}

function appendHeader(res, name, value){
  const prev = res.getHeader(name);
  if (prev == null) res.setHeader(name, value);
  else res.setHeader(name, [].concat(prev, value));
}

function parseCookies(req){
  const out = {};
  const raw = String((req.headers && req.headers.cookie) || '');
  raw.split(';').forEach(part => {
    const idx = part.indexOf('=');
    if (idx < 0) return;
    const name = part.slice(0, idx).trim();
    if (!name || Object.prototype.hasOwnProperty.call(out, name)) return;
    let value = part.slice(idx + 1).trim();
    try{ value = decodeURIComponent(value); }catch(_){ }
    out[name] = value;
  });
  return out;
}

function clientIp(req){
  const fwd = String((req.headers && req.headers['x-forwarded-for']) || '').split(',')[0].trim();
  return fwd || (req.socket && req.socket.remoteAddress) || '';
}

function isSecureRequest(req){
  const proto = String((req.headers && req.headers['x-forwarded-proto']) || '').split(',')[0].trim();
  return proto === 'https' || !!(req.socket && req.socket.encrypted) || !!process.env.VERCEL;
}

/*
  Lee el cuerpo JSON. Exige Content-Type application/json: un formulario de otro sitio
  no puede enviar JSON sin preflight CORS, lo que (junto con SameSite=Lax) frena CSRF.
  En Vercel el cuerpo puede venir ya parseado en req.body.
*/
async function readJsonBody(req, { limit = DEFAULT_BODY_LIMIT } = {}){
  const type = String((req.headers && req.headers['content-type']) || '').toLowerCase();
  if (!type.startsWith('application/json')) throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Se requiere Content-Type: application/json.');

  if (req.body !== undefined){
    if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
    const text = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body || '');
    return parseJsonText(text, limit);
  }

  const chunks = [];
  let size = 0;
  for await (const chunk of req){
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'PAYLOAD_TOO_LARGE', 'El cuerpo de la solicitud es demasiado grande.');
    chunks.push(chunk);
  }
  return parseJsonText(Buffer.concat(chunks).toString('utf8'), limit);
}

function parseJsonText(text, limit){
  if (Buffer.byteLength(text, 'utf8') > limit) throw new HttpError(413, 'PAYLOAD_TOO_LARGE', 'El cuerpo de la solicitud es demasiado grande.');
  if (!text.trim()) return {};
  try{ return JSON.parse(text); }
  catch(_){ throw new HttpError(400, 'INVALID_JSON', 'JSON inválido.'); }
}

// Envuelve un handler: valida método y convierte excepciones en respuestas sin filtrar detalles internos.
function handler(methods, fn){
  const allowed = new Set((Array.isArray(methods) ? methods : [methods]).map(m => String(m).toUpperCase()));
  return async function a33ApiHandler(req, res){
    if (!allowed.has(String(req.method || '').toUpperCase())){
      res.setHeader('Allow', Array.from(allowed).join(', '));
      return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Método no permitido.');
    }
    try{
      return await fn(req, res);
    }catch(error){
      if (res.headersSent) return;
      if (error instanceof HttpError) return sendError(res, error.status, error.code, error.message, error.extra);
      // eslint-disable-next-line no-console
      console.error('[A33 API]', req.method, req.url, error);
      if (error && error.code === 'CONFIG_ERROR') return sendError(res, 503, 'CONFIG_ERROR', 'Backend sin configurar.');
      return sendError(res, 500, 'INTERNAL_ERROR', 'Error interno del servidor.');
    }
  };
}

module.exports = {
  HttpError,
  sendDownload,
  sendJson,
  sendError,
  appendHeader,
  parseCookies,
  clientIp,
  isSecureRequest,
  readJsonBody,
  handler
};
