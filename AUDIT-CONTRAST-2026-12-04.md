# Contraste de hallazgos — 4 de diciembre de 2026

## Alcance

Documento contrastado: `Senda_MTB_Hallazgos_Auditoria_2026-12-04.docx`.
Código revisado: checkout de trabajo sobre `release/0.2.107`, commit base `30b8cd0`, con las correcciones locales documentadas en este archivo.
Método: contraste estático, pruebas automatizadas y validación de build. Los riesgos que requieren teléfono, NAS, usuarios reales o el servidor desplegado no se presentan como corregidos.

## Correcciones aplicadas

| Hallazgo | Veredicto actual | Evidencia |
|---|---|---|
| STA-001 / STA-002 / STA-003 | **Corrección parcial** | El FTP provisional ahora se distingue de los rangos configurados; la FC máxima personal es editable y sincronizable, con 220 − edad como alternativa. El modelo de potencia estimada conserva sus límites y supuestos. |
| STA-002 · mezcla de zonas | **Corregido** | Las zonas muestran por separado tiempo de sensor y estimado, con barra bicolor y texto diferenciado. |
| STA calorías MET fijo | **Corregido** | Las actividades con potencia medida usan trabajo mecánico acumulado; las rutas sin potencia mantienen MET como alternativa. |
| BLE-001 | **Corregido** | Pulso Web Bluetooth y pulso/potencia nativos programan la caducidad de cinco segundos; la UI avisa si dejan de llegar lecturas. Velocidad y cadencia conservan su comportamiento. |
| BLE-002 | **Cobertura ampliada** | Pruebas CSC cubren flags de rueda/manivela combinados, rollover de manivela y wrap temporal de cadencia; BLE físico aún requiere validación con dispositivos. |
| RTE-001 | **Corregido parcialmente** | GPX exporta/importa pulsaciones, cadencia (incluido cero) y potencia. Queda verificar una ronda completa exportación-importación-reexportación en archivos reales. |
| RTE-002 | **Corregido en exportación** | GPX/TCX rechazan coordenadas inválidas, omiten altitudes fuera de rango y conservan los puntos válidos; la importación limita la validación a los rangos geográficos principales. |
| UX-001 | **Corregido** | Las métricas inferiores y la métrica ampliada tienen foco y activación por teclado. |
| UX-004 | **Corregido** | La navegación principal mantiene `aria-current="page"` al cambiar de sección. |
| UX-003 | **Corregido** | Estadísticas, cierre comunitario y navegación secundaria usan objetivos táctiles mínimos de al menos 44 px. |
| UX-005 | **Corregido** | Se añadió una política global CSS para reducir duración de animaciones/transiciones con `prefers-reduced-motion`. |
| SEC-001 | **Hallazgo verazmente matizado** | El token web ya no se guarda en `localStorage`: usa `sessionStorage` y migra/elimina el legado. Sigue accesible a JavaScript del mismo origen. |
| A-002 / A-003 | **Corregidos documentalmente** | `ARCHITECTURE.md` describe `MTBAppState`, `route-engine`, `app-state` y `sync-outbox`. |
| Actividades indoor con sensores | **Corregido** | `analyzeRoute()` procesa `sensorSamples` de indoor con intervalos válidos, máximos, promedios y zonas medidas. |

## Hallazgos de veracidad suficiente

| IDs | Estado | Razón |
|---|---|---|
| A-001 | **Observación válida** | El repositorio conserva estado global y scripts concatenados; no se confirmó un defecto funcional concreto. |
| AUTH-001 | **Controlado por diseño** | Existe degradación a cierre local y aviso; la revocación efectiva sigue dependiendo del despliegue. |
| GPS-002, BLE-003, AND-001, AND-003, GAR-005, INT-002 | **Pendientes de campo** | No pueden cerrarse desde inspección estática ni tests JS. |
| MAP-002 | **Confirmado; UX aclarada** | Teselas y grafos son descargas independientes. Sin grafo siguen disponibles la guía geométrica y los avisos de desvío; el recálculo offline requiere un grafo regional compatible que cubra origen y reincorporación. La sección de Mapas lo indica antes de salir. |
| MAP-003 | **Confirmado; despliegue pendiente** | El repositorio no incluye `pb_public/routing-graphs/catalog.json`, manifiestos ni datos de grafos. Su disponibilidad/cobertura en PocketBase, arranque del motor WASM en WebView y rendimiento regional requieren despliegue y prueba real. |
| MAP-004 | **Pendiente operativo** | La disponibilidad de cartografía/routing y su comportamiento dependen del servidor y dispositivo. |
| COM-001, COM-003, COM-004, COM-005 | **Validación parcial** | El recorte de extremos se complementa con hasta cinco zonas privadas locales de 200 m. Los centros no se envían a PocketBase; el trazado se corta en los círculos y se excluyen POI/fotos interiores. Moderación y despliegue live no están certificados localmente. |
| SYN-001 a SYN-006 | **Persisten como riesgos** | Las pruebas cubren partes de cola y recuperación, pero no se verificaron idempotencia ni conflictos con dos dispositivos reales. |
| SEC-002 a SEC-007 | **Persisten o requieren producción** | CSP, cabeceras, reglas, EXIF histórico y despliegue no pueden certificarse solo desde el repositorio. |
| INT-001, INT-003, INT-004 | **Pendientes de integración/operación** | Workflow, recorridos end-to-end y secretos staging siguen siendo controles operativos. |
| GAR-001 a GAR-004, GAR-006 | **Observaciones de producto o cobertura** | GAR-004 quedó cerrado por confirmación; los demás no requieren corrección inmediata sin decisiones de UX/datos. |
| GPS-001 | **Veraz / diseño actual** | La auto-pausa permanece desactivada y conserva helpers; no debe activarse accidentalmente. |
| GPS-003 | **Pendiente de campo** | Los filtros pueden variar por móvil, terreno y entorno. |
| BLE-004 | **Mejora de configuración** | Circunferencia configurable ya existe; necesita ayuda clara y validación por dispositivo, no una corrección automática riesgosa. |
| COM-002 | **Corrección parcial; prueba de campo pendiente** | El servidor filtra por frescura y la UI ya no descarta ubicaciones por el reloj local. Si falla la retirada offline, el borrado final depende de la limpieza periódica del servidor. |
| PB-001, PB-003, COM-004, GAR-004 | **Cerrados por confirmación del usuario** | Se acepta el estado confirmado del usuario sin afirmar una comprobación independiente adicional. |
| SEC-003 | **Parcialmente abierto** | Hooks/migrations pueden estar al día sin probar todas las reglas activas de colección. |
| PB-002, PB-004 | **Documentación/validación pendiente** | Las reglas reales y el borrado de cuenta requieren inspección de instancia o staging autorizado. |
| SEC-006 | **Observación válida** | Reducir CSP sin inventario desplegado puede romper proveedores legítimos. |
| UX-002 | **Observación válida** | Se requieren decisiones visuales y auditabilidad con dispositivos; no se aplica una corrección masiva sin pruebas visuales. |
| UX-003, UX-005 | **Corregidos** | Se aplicaron objetivos táctiles de 44 px y movimiento reducido global sin alterar flujos funcionales. |
| UX-004 | **Corregido** | Estadísticas ya mantenían `aria-current`; navegación principal ahora lo mantiene también. |

## Hallazgos LOW y INFO

Los LOW de documentación, precisión de GPS, moderación, garaje, cobertura Android, sincronización, privacidad de fotos y UX se mantienen como observaciones o mejoras cuando su validación depende de datos reales, política de producto o entorno.

Los INFO de PocketBase, mapas externos, recálculo comunitario, Android y GPX se contrastaron contra el código. Los positivos se conservan; los pendientes no se alteraron porque introducirían comportamiento de red, privacidad o hardware sin evidencia de dispositivo.

## Revisión MAP-002 / MAP-003 — 6 de diciembre de 2026

- **MAP-002:** la UI ya presentaba Routing sin conexión como paquete separado, pero la sección de mapas no decía que las teselas son solo cartografía. Se añadió esa aclaración y se explica que la guía geométrica y los avisos de desvío siguen activos sin grafo, mientras que recalcular offline requiere un grafo compatible que cubra ambos extremos dentro de la misma región.
- **MAP-003:** la configuración del cliente confirma que catálogo y datos se solicitan desde PocketBase (`api/mtb/navigation/graphs/`); el catálogo, manifiestos y grafos no están incluidos en el checkout. `scripts/prepare-web.js` copia/compila los recursos del motor desde `node_modules`, por lo que la ausencia de `lib/` en el repositorio no implica que falten en un build preparado.
- **Descarga:** exige sesión, conexión y un service worker controlador. La UI solicita volver a abrir la app si el controlador aún no está activo. El hook configurable de Valhalla online es un respaldo de recálculo, no demuestra que `VALHALLA_URL` esté configurada en producción.
- **Prueba pendiente:** en APK Android, comprobar en modo avión una ruta cargada, desvío superior al umbral y resultado `valhalla-local` cuando ambos puntos están cubiertos; comprobar también el caso sin grafo (mensaje explícito, sin pérdida de guía geométrica), la carga del worker/WASM y actualización del motor que invalida grafos anteriores. Confirmar catálogo y hashes publicados en producción antes de certificar MAP-003.
- `app/README.md` ahora distingue el `distanceFilter` nativo (`0` grabando, `6` siguiendo) del filtro de muestreo de tracks (4 m).

## Revisión STA / BLE / COM — 6 de diciembre de 2026

- **STA-001:** se mantiene el FTP estimado de 2,5 W/kg para no eliminar las zonas ni el esfuerzo equivalente cuando no hay FTP personal. El valor real usado aparece en el campo como placeholder y en el resumen; cada rango en vatios provisional lleva `≈`, e indica si el peso usado es el predeterminado de 75 kg.
- **STA-002:** se conserva la separación entre muestras del sensor y potencia estimada. El export GPX sigue usando exclusivamente la potencia medida almacenada; no se persiste ni mezcla una estimación con ella.
- **STA-003:** la FC máxima ahora se puede configurar entre 100 y 240 lpm. Si se deja vacía, se usa 220 − edad; el valor personalizado se persiste y sincroniza entre dispositivos. La métrica máxima medida en una ruta no se convierte automáticamente en umbral personal.
- **BLE-001:** el pulso Web Bluetooth y las lecturas nativas de pulso/potencia programan caducidad a los 5 s; el estado avisa cuando la lectura ya no es reciente. Antes, las funciones de expiración existían, pero el flujo nativo de pulso/potencia no programaba esos temporizadores.
- **BLE-002:** se añadieron pruebas de rollover simultáneo de revoluciones/tiempo en manivela, de flags CSC de rueda+manivela y de reconstrucción de wraps de 64 s en cadencia. La cadencia comparte ahora la reconstrucción temporal que ya usaba la velocidad de rueda.
- **BLE-003:** sigue pendiente de prueba con sensores físicos y pantalla bloqueada; las pruebas simuladas no validan competencia real del plugin/WebView.
- **COM-001:** además del recorte de extremos, el formulario permite seleccionar hasta cinco zonas privadas circulares de 200 m. Se guardan en localStorage de este dispositivo, no se sincronizan y sus centros no se incluyen en el payload. El cliente recorta los segmentos con intersecciones geométricas para no volver a unir el trazado a través de una zona; también omite POI/fotos dentro de ellas. Si las zonas ocultan todo el trazado, se bloquea la publicación con un mensaje. Las solicitudes de teselas pueden revelar al proveedor de mapas el área visible; la UI lo advierte. La protección es local al flujo de publicación comunitaria y no anonimiza texto o imágenes añadidos por el usuario.
- **COM-002:** el endpoint aplica el límite de frescura usando el reloj del servidor. Se eliminó el segundo filtro por hora del dispositivo en la UI, que podía ocultar posiciones válidas con relojes desajustados. Si falla la retirada de una posición al parar sin conexión, la limpieza del servidor puede tardar hasta cinco minutos adicionales.
- **Prueba pendiente:** BLE en dispositivo con pulso, potencia y cadencia simultáneos durante una grabación con pantalla apagada. La protección de zonas privadas requiere validación manual en el mapa y una publicación de prueba para confirmar la geometría y los POI resultantes.
- **GPS en segundo plano:** ahora el servicio vigila las posiciones válidas durante grabación exterior y considera congelado el watcher si pasan 45 s sin recibir coordenadas. Lo invalida, intenta eliminarlo y activa los reintentos existentes; tras agotarlos notifica si sigue oculta o mantiene GPS web y avisa si está visible. Los temporizadores JavaScript pueden sufrir restricciones del sistema, por lo que la detección/reanudación requiere prueba en APK con pantalla bloqueada.
- **Altitud y huecos:** no se modificaron el límite de precisión vertical de 15 m, el filtro vertical de 5 m/s ni el umbral de separación de track de 120 s. Requieren contraste con GPX originales y prueba de campo; 15 s es el umbral de señal obsoleta de la UI, no el corte de track.

## Correcciones de precisión — 6 de diciembre de 2026

- **Trazabilidad de v0.2.110:** el changelog deja constancia del batching de teselas offline, la extracción de `syncLocalRoutes()` dentro del flujo de sincronización y el uso de `geo-distance.js` por las estadísticas y la geometría comunitaria. `syncRoutes()` sigue siendo una función grande; la extracción no equivale a completar su refactor.
- **Distancia geodésica:** la revisión anterior afirmaba incorrectamente que `statistics-engine.js` ya compartía el helper del cliente. Ahora `statistics-engine.js` y `community-route-geometry.js` usan `geo-distance.js`; el bundle carga primero ese helper y el motor estadístico también lo resuelve al usarse desde Node. Siguen existiendo implementaciones específicas de PocketBase en hooks (incluido `community_segments.pb.js` y el importador de Galicia) y una copia histórica en migración. No se afirma que todas las fórmulas del repositorio estén unificadas entre runtimes.
- **COM-001, extremos:** el cliente recorta 150 m en cada extremo antes del envío y el hook del servidor recorta otros 150 m del trazado recibido. La reducción efectiva es de aproximadamente 300 m desde cada extremo original; recorridos de menos de unos 600 m pueden quedar demasiado cortos y ser rechazados. Esto es independiente de las zonas privadas locales.
- **CSP:** `connect-src 'self' https:` e `img-src 'self' data: blob: https:` permiten hosts HTTPS arbitrarios, y `style-src` incluye `'unsafe-inline'`. Es una política de defensa en profundidad, no una barrera contra exfiltración si se ejecuta JavaScript del mismo origen (por ejemplo, tras un XSS); restringirla requiere inventariar los hosts legítimos de PocketBase y mapas.
- **Pruebas/build:** en el checkout con dependencias instaladas, `npm test` pasó 1044/1044 y `npm run build` sincronizó Android. En el ZIP verificado sin `node_modules`, faltaba `fit-file-parser`: 1020/1023 pasaron y fallaron tres pruebas de FIT por dependencia ausente. Esa ejecución del ZIP no valida build ni APK.

## Validación

Se ejecutaron pruebas focalizadas de estadísticas, sensores, navegación, GPX/TCX, actividades indoor, grabación y mapas offline. La suite completa finalizó con **1046 pruebas aprobadas, 0 fallos y 0 canceladas**. `npm run build` completó la preparación web y la sincronización de Capacitor.

Los cambios quedaron preparados en el PR **#61**, rama `release/0.2.110`, commits `9a45996` y `257aac1`. La integración sigue esperando sus checks finales en GitHub antes de fusionarse en `main`.
