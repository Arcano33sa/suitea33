# Calendario conjunto de pedidos rápidos — E2

## Alcance

Se agregó la barra Todos / Selección / Exportar entre el título y el buscador de Pedidos rápidos pendientes. La selección es temporal y no se guarda en almacenamiento.

- Todos selecciona los resultados del buscador, incluidos los que aún no se muestran por paginación. Sin filtro incluye todos los pendientes, en preparación y listos. Si cambia el filtro en modo Todos, recalcula la selección.
- Selección entra en modo manual empezando sin marcas. Tocarlo nuevamente mientras está activo quita la selección y oculta casillas. Cada casilla permite marcar o desmarcar un pedido. Desmarcar después de Todos pasa a modo manual.
- Un contador muestra la cantidad elegida. Exportar no se activa sin pedidos seleccionados.
- Al cambiar la búsqueda en modo manual se quitan las selecciones que quedan fuera del filtro. Exportar verifica de nuevo el filtro actual, incluso antes del debounce, y el estado/datos guardados de cada pedido.

La exportación produce un solo VCALENDAR con un VEVENT por pedido y conserva los UID, fechas de entrega y los avisos de cada registro mediante el generador individual existente. Se pliegan líneas a 75 octetos sin cortar caracteres UTF-8. Si un pedido no se puede exportar, se bloquea la descarga completa y se muestra un error; no se genera un archivo parcial. No se modifica el pedido ni se registra la exportación como importación exitosa.

## Archivos

- pedidos/index.html: barra compacta y contador.
- pedidos/script.js: selección, casillas y calendario conjunto.
- pedidos/style.css: disposición y estados de los controles.
- tests/a33-pedidos-calendario-conjunto-e2.browser.smoke.cjs: recorrido aislado en Chrome.
- Este informe.

Sin cambios en Pedido completo, Histórico rápido, persistencia, backend, PWA, cachés o versiones. Se mantiene la exportación individual. No se agregaron dependencias.

## Pruebas

Aprobados:

- node --check pedidos/script.js y prueba nueva.
- node tests/a33-pedidos-calendario-conjunto-e2.browser.smoke.cjs
- node tests/a33-pedidos-avisos-e1.browser.smoke.cjs
- node tests/a33-pedidos-avisos-e2.browser.smoke.cjs
- node tests/a33-pedidos-avisos-e2.smoke.cjs
- node tests/a33-pedidos-calendario-etapa1.smoke.cjs
- node tests/a33-pedidos-rapidos-etapa2.smoke.cjs
- git diff --check y revisión del diff.

Smoke Chrome: 35 pendientes, 32 resultados con filtro y paginación, selección manual, exportación nativa a un archivo con todos los eventos y sus tres avisos, UID correctos, UTF-8, cambio externo de estado/fecha, filtro antes del debounce, bloqueo de fechas inválidas, listas vacías, desactivación sin selección, limpieza al recargar y presentación sin desborde a 375 y 820 px. Sin errores JavaScript capturados y sin escrituras a los pedidos durante la exportación.

La primera ejecución de la prueba nueva requirió corregir dos expectativas del test: no asumir diciembre después de mover un pedido a enero y verificar el mensaje real en lugar de interceptar A33Notice, que está congelado. No requirieron cambios de lógica productiva.

## Límites y revisión

Chrome usa datos ficticios, contexto temporal y localhost aleatorio, con cuenta y sincronización aisladas. No acredita el backend ni Safari. El sandbox requirió permiso para localhost y Chrome.

E1 fue validada por el usuario con un archivo de dos eventos y seis avisos en Apple. El calendario ARCANO 33 estaba oculto en el iPad; al marcarlo los eventos se visualizaron. Al establecer ARCANO 33 como predeterminado, ambos eventos nuevos se importaron ahí sin cambios individuales, y el usuario confirmó los seis avisos.

La Suite no puede forzar el calendario de destino ni confirmar la importación; Apple aplica el destino elegido/predeterminado. Reimportar puede duplicar eventos. Pendiente revisión manual de los controles integrados desde SuiteA33 en el iPad cuando esta versión esté disponible allí.

Sin commit, push ni publicación. E2 se detiene para revisión del usuario.
