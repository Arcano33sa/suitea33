/*
  Suite A33 — Vercel Routing Middleware.
  Se ejecuta antes de servir cualquier ruta: sin sesión válida no se entrega ninguna parte
  de la app (ver api/_lib/gate.js). Runtime Node para reutilizar la verificación de sesión.

  Importante: verificar en el primer despliegue (Etapa 11) que Vercel ejecuta este
  middleware para los archivos estáticos de este proyecto sin framework.
*/
import gate from './api/_lib/gate.js';

export const config = {
  runtime: 'nodejs'
};

export default function middleware(request){
  const url = new URL(request.url);
  const result = gate.decide({
    pathname: url.pathname,
    search: url.search,
    cookie: request.headers.get('cookie') || '',
    accept: request.headers.get('accept') || ''
  });

  if (result.action === 'allow') return undefined; // continuar con la ruta pedida

  const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  if (result.action === 'redirect'){
    return new Response(null, { status: 302, headers: { ...headers, Location: result.location } });
  }
  return new Response('Sesión requerida.', { status: 401, headers: { ...headers, 'Content-Type': 'text/plain; charset=utf-8' } });
}
