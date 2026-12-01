/*
  Suite A33 — Service Worker retirado (Refactor SQLite, Etapa 3C).

  La Suite ya no funciona sin conexión: todo se sirve desde el servidor y exige sesión.
  Este archivo existe solo para que los navegadores que ya tenían instalado el SW de este
  módulo lo reemplacen por este, que:
    1. no intercepta ninguna petición (no hay listener de fetch);
    2. borra las cachés de la Suite (nombres a33-* / arcano33-*);
    3. se desregistra y recarga las pestañas abiertas para que pasen por el servidor.
  No toca los datos guardados por la Suite en el navegador; solo las cachés de archivos.
*/
'use strict';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    try{
      const names = await caches.keys();
      await Promise.all(names
        .filter((name) => /^(a33-|arcano33-)/i.test(String(name || '')))
        .map((name) => caches.delete(name)));
    }catch(_){ }
    try{ await self.registration.unregister(); }catch(_){ }
    try{
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: false });
      windows.forEach((client) => { try{ client.navigate(client.url); }catch(_){ } });
    }catch(_){ }
  })());
});
