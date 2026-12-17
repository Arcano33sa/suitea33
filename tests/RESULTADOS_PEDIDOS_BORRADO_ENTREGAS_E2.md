# Borrado de entregas rápidas — E2

## Alcance

Botón Borrar rojo en la barra de Pedidos rápidos pendientes y en cada tarjeta pendiente. El de la barra se habilita con la selección existente: Todos incluye los pendientes filtrados, también fuera de la página visible; Selección afecta solo los marcados. Sin búsqueda, Todos incluye todos los pendientes. Los estados considerados son Pendiente, En preparación y Listo. No incluye Entregado ni Cancelado del histórico.

Cada acción solicita confirmación explícita antes de borrar. La confirmación múltiple muestra la cantidad; la individual identifica el código/cliente. El borrado es definitivo en SuiteA33 y no afecta los eventos ya importados a Apple. No se añadieron borrados automáticos.

Se releen los datos tras confirmar y se comprueba que los objetivos no cambiaron durante la confirmación. Si falta o cambió alguno, se aborta todo y se informa. Las escrituras usan saveQuickOrdersPED y recordIds existentes. Si el guardado informa error, se conserva la selección y se muestra el fallo. El botón Entregado mantiene su lógica de mover al histórico.

## Archivos de E2

- pedidos/index.html: botón Borrar de barra y etiqueta accesible del grupo.
- pedidos/script.js: selección habilita Borrar, borrado confirmado con comprobación de concurrencia, acción individual.
- pedidos/style.css: botones Borrar rojos.
- tests/a33-pedidos-borrado-entregas-e2.browser.smoke.cjs: pruebas aisladas.
- Este informe.

Los cambios previos de colores de E1 siguen pendientes de commit. No se modificaron almacenamiento compartido, backend, sincronización, datos históricos, PWA, cachés ni versiones. No hay dependencias nuevas.

## Verificación

Aprobados:

- node --check pedidos/script.js
- node --check tests/a33-pedidos-borrado-entregas-e2.browser.smoke.cjs
- node tests/a33-pedidos-borrado-entregas-e2.browser.smoke.cjs
- node tests/a33-pedidos-calendario-conjunto-e2.browser.smoke.cjs
- node tests/a33-pedidos-rapidos-etapa1.smoke.cjs
- node tests/a33-pedidos-estados-e61.smoke.cjs
- git diff --check y revisión del diff de E2 contra el estado inicial de la etapa.

Smoke Chrome: cancelación sin escrituras, confirmación individual y múltiple, 35 pendientes con paginación, búsqueda, selección manual, exclusión de histórico, Entregado al histórico, desactivación sin selección, conflicto durante confirmación, fallo de guardado simulado, estilo rojo efectivo y anchuras 375/820 px sin desborde. Sin errores JavaScript capturados. La primera comprobación de color detectó que el estilo general prevalecía sobre el rojo; se corrigió la especificidad y la repetición pasó.

## Límites

Pruebas con datos ficticios en contextos temporales y localhost aleatorio. Sesión y sincronización remotas aisladas; no acredita backend ni Safari/iPadOS. El sandbox requirió permiso para localhost y Chrome. No se borraron datos reales. Pendiente revisión manual del usuario.

Sin commit, push ni publicación. E2 se detiene para revisión.
