# Avisos de pedidos — Etapa 1

## Alcance

Configuración y persistencia local de hasta tres avisos independientes en Pedido completo y Pedido rápido. Cada aviso contiene `diasAntes` (entero seguro no negativo, 0 = mismo día) y `hora` (HH:mm). Se guarda en `avisosCalendario` dentro del pedido existente, sin claves nuevas ni migraciones. Ambos campos vacíos omiten el aviso; completar solamente uno bloquea el guardado.

La edición recupera los avisos y permite modificarlos o quitarlos. Los borradores conservan los valores crudos, incluidos pares incompletos. Recuperar un borrador antiguo limpia los campos nuevos para que no herede avisos de otro formulario. Los pedidos anteriores sin la propiedad continúan siendo válidos y no se reescriben por leerlos.

La exportación ICS permanece sin avisos: corresponde a E2. La interfaz lo indica. No se modificaron sesión, sincronización, almacenamiento compartido, inventario, ventas, pagos, PWA, cachés ni versiones. No se agregaron dependencias.

## Verificación

- `node --check pedidos/script.js`: aprobado.
- `node --check tests/a33-pedidos-avisos-e1.browser.smoke.cjs`: aprobado.
- `node tests/a33-pedidos-avisos-e1.browser.smoke.cjs`: aprobado en Chrome; creación, persistencia tras recarga, edición, eliminación de avisos, bloqueo de pares incompletos, recuperación de borradores, compatibilidad con ausencia de avisos, contrato de días/horas, conservación de cantidades/precios y controles visibles sin desborde a 375 y 820 px. Sin errores JavaScript capturados.
- `node tests/a33-pedidos-rapidos-etapa1.smoke.cjs`: aprobado.
- `node tests/a33-pedidos-calendario-etapa1.smoke.cjs`: aprobado; exportación existente intacta.
- `node tests/a33-pedidos-estados-e61.smoke.cjs`: aprobado.
- Regresiones Chrome `a33-pedidos-borradores-e53.browser.smoke.cjs` y `a33-pedidos-estados-e61.browser.smoke.cjs`: aprobadas usando un preloader temporal que aísla los scripts remotos de cuenta/sincronización. Sin aislamiento, las pruebas antiguas no resuelven el backend de sesión y fallan esperando controles ocultos. No se modificaron esas pruebas ni los scripts productivos para resolverlo.
- `git diff --check` y revisión del diff: aprobados; únicamente formularios/lógica/estilos de Pedidos y pruebas de esta etapa.

## Límites y pendientes

Chrome usa un contexto temporal y localhost aleatorio con datos ficticios; el sandbox requirió permiso para abrir el puerto y lanzar Chrome. La prueba nueva aísla los scripts de cuenta y sincronización: no acredita integración con el backend ni sincronización entre dispositivos. No se utilizaron datos reales. La revisión nativa de los nuevos controles en iPad y la exportación de sus avisos quedan pendientes. La prueba previa del archivo ICS confirmó tres notificaciones en los dispositivos del usuario, pero no sustituye E2.

Sin commit, push ni publicación. E1 se detiene para revisión manual del usuario.
