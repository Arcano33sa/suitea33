# Refactor SQLite — despliegue en Vercel + Turso

Guía para publicar la rama `refactor/sqlite`. Nada de esto se ejecuta automáticamente. Cada paso lo hace la persona responsable desde Terminal, cuando decida publicar.

## 1. Qué cambia al publicar

- La Suite exige iniciar sesión en todas sus páginas. Sin sesión, el servidor solo entrega `/entrar/`.
- Los datos viven en Turso (SQLite en la nube): configuración, catálogos, POS completo (eventos, ventas, inventario, caja, cierres) y Finanzas. IndexedDB y localStorage quedan solo como copia local de cada pestaña.
- No hay modo sin conexión. Los Service Workers de la versión anterior se reemplazan solos por uno que borra su caché y se desregistra.
- Configuración incluye cuatro apartados nuevos:
  - **Usuarios**: altas y bajas de cuentas de acceso.
  - **Base de datos**: descargar una copia SQLite y subir los datos de un dispositivo.
  - **Historial**: quién hizo qué y cuándo.
  - **Versión**: reemplaza al apartado PWA.

## 2. Turso

```sh
turso db create suite-a33
turso db show suite-a33 --url      # → TURSO_DATABASE_URL (libsql://...)
turso db tokens create suite-a33   # → TURSO_AUTH_TOKEN
```

## 3. Variables de entorno en Vercel (Project → Settings → Environment Variables)

| Variable | Valor |
| --- | --- |
| `TURSO_DATABASE_URL` | URL `libsql://…` de Turso |
| `TURSO_AUTH_TOKEN` | token de Turso |
| `SUITE_SESSION_SECRET` | 32 caracteres o más, aleatorio. Generar con `openssl rand -base64 48`. Si se cambia, se cierran todas las sesiones. |

Sin estas variables, la API responde 503 ("Backend sin configurar").

## 4. Esquema y primer administrador (desde Terminal, contra Turso)

Las migraciones se aplican solas en la primera petición, pero conviene aplicarlas y crear el administrador antes de abrir la Suite:

```sh
export TURSO_DATABASE_URL='libsql://...'
export TURSO_AUTH_TOKEN='...'
npm run db:migrate
npm run user:create -- --email jcg@arcano33.app --name "JCG"   # pide la contraseña sin mostrarla
```

Usa una contraseña fuerte. La contraseña nunca se guarda en archivos ni en el historial.

## 5. Publicar

1. Haz primero un despliegue de vista previa con `vercel` y revisa la lista del punto 6.
2. Pasa a producción solo cuando todo esté bien: `vercel --prod`, o el flujo habitual del proyecto.

## 6. Lista de verificación después de publicar

- [ ] Sin sesión, `/` y `/pos/` redirigen a `/entrar/?next=…`.
- [ ] Sin sesión, `/pos/app.js` responde 401. Esto confirma que el middleware de Vercel (`middleware.js`) se ejecuta también para los archivos estáticos. **Hay que comprobarlo en el primer despliegue.**
- [ ] `/api/health` responde 200.
- [ ] Iniciar sesión funciona, y el nombre del usuario aparece en el encabezado de cada módulo.
- [ ] Configuración → Base de datos → "Descargar SQLite" entrega un archivo que abre en DB Browser for SQLite.
- [ ] En un teléfono o tablet que tenía la versión instalada sin conexión, al abrir la Suite se recarga una vez y ya no queda ningún Service Worker. Se puede comprobar en Chrome desde chrome://serviceworker-internals.

## 7. Primer uso de cada dispositivo (datos locales existentes)

- **Siembra automática:** la primera vez que un dispositivo abre la Suite ya publicada, sube al servidor lo que el servidor todavía no tenga. Si el servidor ya tenía otro valor para el mismo dato, gana el servidor y el valor local se guarda aparte, en las tablas `kv_device_copies` y `records_device_copies`, para poder recuperarlo.
- **Orden recomendado:**
  1. Abre primero el dispositivo con los datos más completos.
  2. Después abre los demás, uno a la vez.
  3. Antes de abrir cada dispositivo, conviene descargar un Respaldo JSON (Configuración → Respaldo) como resguardo.
- **Dispositivo nuevo:** como antes, el esquema de la base local de POS lo crea POS. En un dispositivo nuevo, abre POS una vez antes de usar Analítica, Exportaciones o Centro de Mando; si no, esos módulos se verán vacíos.
- **Importante — el dominio:** el navegador guarda los datos locales por dominio.
  - **Mismo dominio que la versión actual:** los datos locales se siembran solos.
  - **Dominio nuevo:** el dispositivo llega vacío. En ese caso:
    1. Exporta un Respaldo JSON desde la versión anterior.
    2. Impórtalo en la nueva desde Configuración → Respaldo. La importación reemplaza los datos compartidos de todos los dispositivos.
  - La subida de "Base de datos → Subir datos locales" también sirve como copia verificada en el servidor, pero todavía no se aplica sola.

## 8. Límites conocidos

- **Peticiones y respuestas:** Vercel limita cada petición y cada respuesta de una función a unos 4,5 MB.
  - La sincronización envía y recibe por tandas.
  - Las descargas (SQLite y JSON de subidas) se comprimen con gzip.
  - Una sola clave de localStorage de más de unos 2 MB no se sincroniza y queda solo local, con un aviso en consola.
- **Sin modo sin conexión:** si el servidor no responde, la página se bloquea con "Recargar".
- **Choques entre dispositivos:**
  - Cada registro, por defecto: gana el último que guarda.
  - Ediciones simultáneas del mismo registro: se combinan campo por campo, y las listas con id se unen.
  - Dos eventos con el mismo nombre creados a la vez: cada dispositivo ve solo el suyo. El conflicto queda en `A33SyncDb.status().conflicts`.
- **Numeración:** los ids nuevos y los consecutivos (N° de venta, N° de recibo) los reserva el servidor. Pueden quedar huecos en la numeración, pero nunca repetidos.
