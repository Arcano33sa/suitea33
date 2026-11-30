'use strict';
/*
  Suite A33 — utilidades HTTP sin framework.
  Solo usa la API nativa de Node (req/res), compatible con Vercel y con el servidor local.
*/

function sendJson(res, status, payload){
  const body = JSON.stringify(payload == null ? null : payload);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(body);
}

function sendError(res, status, code, message){
  sendJson(res, status, { ok: false, error: code, message: message || '' });
}

// Envuelve un handler: valida método y convierte excepciones en 500 sin filtrar detalles internos.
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
      // eslint-disable-next-line no-console
      console.error('[A33 API]', req.method, req.url, error);
      if (res.headersSent) return;
      if (error && error.code === 'CONFIG_ERROR') return sendError(res, 503, 'CONFIG_ERROR', 'Backend sin configurar.');
      return sendError(res, 500, 'INTERNAL_ERROR', 'Error interno del servidor.');
    }
  };
}

module.exports = { sendJson, sendError, handler };
