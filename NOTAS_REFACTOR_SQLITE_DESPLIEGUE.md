# Refactor SQLite — despliegue en Vercel + Turso

Guía para publicar la rama `refactor/sqlite`. Nada de esto se ejecuta automáticamente. Cada paso lo hace la persona responsable desde Terminal, cuando decida publicar.

## 1. Qué cambia al publicar

- La Suite exige iniciar sesión en todas sus páginas. Sin sesión, el servidor solo entrega `/entrar/`.
- Los datos viven en Turso (SQLite en la nube): configuración, catálogos, POS completo (eventos, ventas, inventario, caja, cierres) y Finanzas. IndexedDB y localStorage quedan solo como copia local de cada pestaña.
- La base arranca con el seed inicial (punto 7). Los datos locales de la versión anterior se borran en cada dispositivo.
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
| `SUITE_ADMIN_PASSWORD` | Contraseña del usuario inicial. Solo se usa si la base no tiene ningún usuario: crea a `jcg@arcano33.app` (JCG). Nunca cambia un usuario existente. Opcional: `SUITE_ADMIN_EMAIL` y `SUITE_ADMIN_NAME`. |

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

Alternativa: si defines `SUITE_ADMIN_PASSWORD`, el servidor crea ese usuario solo en la primera apertura de una base sin usuarios. Cámbialo después en Configuración → Usuarios si la contraseña es provisoria.

## 5. Publicar

1. Haz primero un despliegue de vista previa con `vercel` y revisa la lista del punto 6.
2. Pasa a producción solo cuando todo esté bien: `vercel --prod`, o el flujo habitual del proyecto.

## 6. Lista de verificación después de publicar

- [ ] Sin sesión, `/` y `/pos/` redirigen a `/entrar/?next=…`.
- [ ] Sin sesión, `/pos/app.js` responde 401. Esto confirma que el middleware de Vercel (`middleware.js`) se ejecuta también para los archivos estáticos. **Hay que comprobarlo en el primer despliegue.**
- [ ] `/api/health` responde 200. Esto confirma que la reescritura de `vercel.json` lleva `/api/...` a la función única `api/index.js` (punto 8).
- [ ] En Vercel → Deployment → Functions aparece una sola función de la API (`api/index.js`).
- [ ] Con sesión, `/api/_seed/suitea33-initial-seed.json` responde 404 (el seed no se publica).
- [ ] Configuración → Historial muestra "Cargó los datos iniciales (seed)" y POS muestra las ventas del respaldo.
- [ ] Iniciar sesión funciona, y el nombre del usuario aparece en el encabezado de cada módulo.
- [ ] Configuración → Base de datos → "Descargar SQLite" entrega un archivo que abre en DB Browser for SQLite.
- [ ] En un teléfono o tablet que tenía la versión instalada sin conexión, al abrir la Suite se recarga una vez y ya no queda ningún Service Worker. Se puede comprobar en Chrome desde chrome://serviceworker-internals.

## 7. Datos iniciales (seed) y primer uso de cada dispositivo

- **Seed inicial:** el archivo `api/_seed/suitea33-initial-seed.json` es un respaldo de la versión anterior (4.20.98).
  - La primera vez que el servidor abre una base limpia (sin datos en `kv` ni en `records`; los usuarios no cuentan), lo importa solo, en una transacción, y lo registra en Configuración → Historial ("Cargó los datos iniciales").
  - Se aplica una sola vez: queda una marca en la tabla `counters` (`seed`), y aunque la base se vacíe después no se vuelve a aplicar.
  - Si la base ya tiene datos (por ejemplo, claves de pruebas), no se aplica. Para sembrar, la base tiene que estar limpia.
  - `npm run db:migrate` también lo aplica, porque abre la base.
  - El respaldo es **parcial**: no trae productos, eventos, lotes, recetas, materia prima, clientes, cierres, caja ni asientos contables. Las ventas apuntan a eventos (ids 2 a 7) que no vienen en el respaldo.
  - El archivo está versionado y viaja con las funciones de Vercel (`includeFiles` en `vercel.json`). No se sirve como archivo público; hay que comprobarlo en el primer despliegue: `/api/_seed/suitea33-initial-seed.json` debe responder 404.
- **Los dispositivos ya no siembran el servidor.** El servidor rechaza los datos locales en la primera sincronización (`DEVICE_SEED_DISABLED`). Las tablas `kv_device_copies` y `records_device_copies` quedan solo como histórico.
- **Primer uso de cada navegador:** la primera vez que abre la nueva versión, antes de cargar cualquier módulo, borra los datos de la versión anterior y carga los del servidor:
  - borra todas las claves de la Suite en `localStorage` (`arcano33_`, `a33_`, `suite_a33_`), salvo la apariencia claro/oscuro;
  - vacía todos los almacenes de `a33-pos` y `finanzasDB`, también los locales, al abrirlos por primera vez;
  - elimina la base local `a33_venta_temporal`.
  
  Ocurre una sola vez por navegador (marca `a33_dispositivo_limpieza_v1`). **No se puede deshacer:** antes de publicar, exporta un respaldo JSON de cada dispositivo que tenga datos sin respaldar.
- **Dispositivo nuevo:** como antes, el esquema de la base local de POS lo crea POS. En un dispositivo nuevo, abre POS una vez antes de usar Analítica, Exportaciones o Centro de Mando; si no, esos módulos se verán vacíos.

## 8. Una sola función en Vercel

El plan Hobby admite pocas funciones por despliegue (12), y la API tiene 16 rutas. Por eso:

- Todas las rutas `/api/...` las atiende una única función, `api/index.js`. `vercel.json` reescribe `/api/<ruta>` → `/api?__ruta=<ruta>`, y las URL que usa la Suite no cambian.
- Los handlers viven en `api/_rutas/`. Vercel no cuenta como funciones las carpetas que empiezan con `_`.
- La tabla de rutas está en `api/_lib/router.js`. **Para agregar un endpoint**, crea el archivo en `api/_rutas/` y agrégalo a esa tabla. Un archivo `.js` nuevo fuera de `api/_*` sería una función más; la prueba `tests/backend/router-unica-funcion.test.cjs` lo detecta.
- El servidor local (`npm run dev`) usa la misma entrada y la misma tabla.

## 9. Límites conocidos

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
