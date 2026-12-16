# Avisos de pedidos — Etapa 2

## Objetivo y cambios

La exportación a Calendario de Pedido completo y Pedido rápido incorpora los avisos guardados en E1. Se conserva el evento de día completo, su identificador, descripción y descarga mediante el enlace nativo existente. Cada aviso se representa mediante VALARM / ACTION:DISPLAY / TRIGGER absoluto UTC, el mismo formato de la prueba que el usuario confirmó en MacBook, iPhone y iPad.

Las horas se interpretan como hora de Nicaragua (UTC-06:00), independiente de la zona horaria del dispositivo que exporta. Ambos formularios lo indican y recuerdan guardar antes de exportar. El cálculo resta días civiles de la fecha de entrega y aplica la hora de cada aviso. Por ejemplo: entrega 25/12/2026, siete días antes a las 09:00 corresponde a 18/12/2026 15:00 UTC.

Los pedidos sin avisos siguen generando archivos sin VALARM. Avisos inválidos o fechas calculadas fuera del rango iCalendar bloquean la exportación con un mensaje, sin omitir silenciosamente los avisos. Las fechas pasadas se conservan como fueron configuradas: no se reprograman al exportar. La Suite no puede confirmar la importación ni actualizar eventos ya importados.

## Archivos de E2

- pedidos/script.js: cálculo común de alarmas, inclusión en ambos exportadores y mensajes de error.
- pedidos/index.html: indicación de hora de Nicaragua y exportación disponible.
- tests/a33-pedidos-avisos-e2.smoke.cjs: cálculo, estructura y compatibilidad.
- tests/a33-pedidos-avisos-e2.browser.smoke.cjs: descargas con enlaces reales de ambas modalidades.
- tests/a33-pedidos-avisos-e1.browser.smoke.cjs: agrega recorrido guardar/recargar/descargar con tres avisos y actualiza expectativa de exportación.
- Este informe.

Los cambios previos de E1 siguen sin commit. E2 no modifica sus estilos, almacenamiento, borradores ni formatos persistidos. No hay cambios a cuenta, sincronización, inventario, pagos, PWA, versiones ni cachés. No se agregan dependencias.

## Pruebas y smoke tests

Aprobados:

- node --check pedidos/script.js
- node tests/a33-pedidos-avisos-e2.smoke.cjs
- node tests/a33-pedidos-calendario-etapa1.smoke.cjs
- node tests/a33-pedidos-estados-e61.smoke.cjs
- node tests/a33-pedidos-avisos-e2.browser.smoke.cjs
- node tests/a33-pedidos-avisos-e1.browser.smoke.cjs
- node tests/a33-pedidos-calendario-correctiva.browser.smoke.cjs
- git diff --check y revisión de diferencias de E2 contra el estado inicial de esta etapa.

Cobertura: tres avisos exactos, límites de mes/año, bisiesto, conversión horaria independiente del entorno, registros sin avisos, configuración inválida, días excesivos, descarga nativa sin ventanas adicionales ni cambios al pedido, guardado/recarga/edición/borradores y controles visibles a 375 y 820 px. Sin errores JavaScript capturados.

## Límites y revisión manual

Chrome usa datos ficticios en contextos y orígenes temporales. La prueba integrada aísla los scripts remotos de cuenta y sincronización; no acredita el backend. Las otras pruebas de descarga aíslan la carga de los pedidos mediante fixtures. Fue necesario permiso del sandbox para localhost y Chrome.

No se validó Calendario de Apple ni Safari/iPadOS de forma automatizada. Pendiente: abrir la versión con estos cambios en el iPad, guardar un pedido de cada modalidad con tres avisos futuros, pulsar Calendario, importar al calendario deseado y comprobar los avisos. La prueba de archivo anterior es evidencia del formato, no de este recorrido completo. No se publicó la versión local para habilitar esa comprobación.

Sin commit, push ni publicación. Implementación local detenida para revisión del usuario.
