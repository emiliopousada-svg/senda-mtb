# Mapas, rutas y funcionamiento offline

**Revisión documental:** 2026-12-17 · **Versión:** `0.2.141` · **Rama:** `audit/google-play-remediation-2026-12-17` · **HEAD/base:** `a0851e6fce8bd4d1da6b9b08fa6ff11b51302662`
**Alcance:** lectura de código, pruebas locales y consultas HTTP públicas de solo lectura. No se descargó ni instaló una región completa desde la app, no se probaron mapas en modo avión ni se hizo prueba de carga.

## Proveedores y estilos

La UI permite elegir OpenTopoMap, CyclOSM, OpenStreetMap, Esri Satellite y el mapa raster IGN descargable. La selección y almacenamiento están en [app/offline-maps.js](../../app/offline-maps.js) y la interfaz en [index.html](../../index.html).

La constante `ONLINE_TILE_OFFLINE_CACHE_ENABLED` está en `false`: las teselas de estilos online no se persisten para uso offline. La suite [tests/offline-maps.test.js](../../tests/offline-maps.test.js) verifica esa restricción. Es intencional mientras no se confirme autorización de almacenamiento offline de cada proveedor. El mapa IGN persistente es una descarga separada; no garantiza cobertura del resto de estilos.

Si falla una tesela del estilo online y no hay una tesela IGN guardada disponible, el respaldo visible carga IGN como imagen directa en vez de pedirla con `fetch` CORS. Esto evita depender de cabeceras CORS del servicio para mostrar el respaldo, pero esa carga directa no se guarda en IndexedDB; para uso offline hay que descargar el mapa IGN explícitamente.

No usar el servicio estándar de teselas de OpenStreetMap para descarga masiva/offline: véase la [política de teselas de OSM](https://operations.osmfoundation.org/policies/tiles/). La autorización, atribución y límites de los demás proveedores deben confirmarse contra sus condiciones vigentes antes de publicar o ampliar descargas.

## Mapas offline: IGN

- **Endpoint TMS del código:** `https://tms-mapa-raster.ign.es/1.0.0/mapa-raster/{z}/{x}/{ty}.jpeg`. `z`, `x` y `ty` se sustituyen por zoom y coordenadas TMS de cada tesela.
- **Área/niveles:** el código contempla regiones de España y Portugal continental; perfiles estándar zoom 7–13, alto 7–14 y detalle de vista 15–17. La cobertura de Portugal y la autorización del endpoint para descarga por lotes no se han verificado; [MAP_PROVIDERS.md](../../MAP_PROVIDERS.md) documenta cobertura IGN de España.
- **Límites implementados:** máximo 25.000 teselas por operación, 30.000 teselas almacenadas y presupuesto de 256 MiB con reserva local de 128 MiB, sujeto a cuota reportada por el dispositivo.
- **Peticiones:** una solicitud HTTP de tesela por cada clave que deba obtenerse y no esté ya presente en caché/almacenamiento; se omiten teselas existentes y la lógica de descarga limita el paralelismo a **3**. Por tanto, 5.255 o 20.615 es un número máximo teórico de teselas únicas calculado para el área de Galicia a zoom 7–13/7–14, no un registro de peticiones efectivamente observadas. No incluye reintentos, cancelaciones, peticiones de otros usuarios ni navegación simultánea. El mapa visible puede además generar solicitudes según el proveedor seleccionado.
- **Reanudación/cancelación:** el código permite cancelar y volver a iniciar/reanudar, conserva escrituras confirmadas y salta teselas ya disponibles; no implementa descarga parcial por bytes. En mapas se reintentan teselas faltantes; hay que verificar en el teléfono qué estado presenta tras cerrar la app o agotar cuota.
- **Evidencia:** [tests/offline-maps.test.js](../../tests/offline-maps.test.js) comprueba cálculos, TMS, caché y límites. No se hizo descarga completa de región, medición de tamaño, prueba de modo avión ni prueba de cancelación/reanudación física.

El número exacto de teselas depende del polígono seleccionado, la geometría/cobertura efectiva y el perfil de zoom. No hay un tamaño fijo por región: el tamaño acumulado depende de la respuesta del servidor y no se debe inferir de los límites en MiB.

## Grafos Valhalla offline

### Origen y flujo del cliente

El cliente obtiene catálogo y recursos del servidor estático de grafos expuesto bajo PocketBase, usando rutas de API del tipo:

- Catálogo: `https://mtbpro.ddns.net/api/mtb/navigation/graphs/catalog.json`
- Manifiesto por región/release: se obtiene desde el `manifestUrl` declarado por el catálogo; para el paquete comprobado, el release es `galicia-2026-12-07-d4e3286dbb71d802`.
- Recursos: `config.url` y archivos derivados de cada `tiles[].path` del manifiesto, proxificados por el hook `pb_hooks/navigation-graphs.pb.js` hacia el árbol de ficheros estáticos. El proxy restringe los métodos/paths esperados.

El recorrido está implementado en [app/offline-route-graphs.js](../../app/offline-route-graphs.js); [sw.js](../../sw.js) aporta la ruta proxificada/cache. El navegador pide archivos individuales del manifiesto y guarda el material necesario en Cache Storage para el motor Valhalla local. **El cliente no descarga ni descomprime el TAR completo.** El endpoint de `graph.tar` existe en el servidor observado, pero no forma parte del flujo normal del cliente.

### Evidencia pública observada — Galicia

El 17-12-2026 se obtuvo HTTP 200 al solicitar catálogo y manifiesto por GET. Con HEAD respondieron HTTP 200 `graph.tar`, `config.json` y una tesela `.gph` individual. Esto confirma la respuesta del servidor a esos recursos puntuales en ese momento; no es una descarga de contenido completa ni prueba de que una app instalada pueda completar el grafo.

Según el manifiesto vivo observado:

| Recurso | Cantidad | Tamaño declarado/medido | Interpretación |
|---|---:|---:|---|
| Teselas `.gph` | 92 | 191.504.864 bytes en total (suma declarada) | Descargas individuales; tamaños y SHA-256 por recurso están en manifiesto. |
| `config.json` | 1 | 9.437 bytes por HEAD | Configuración del paquete. |
| `pois.json` | 1 | 4.375.068 bytes declarados | 34.790 POI declarados. La descarga completa no se verificó. |
| `graph.tar` | 1 | 191.580.160 bytes por HEAD | Archivo disponible en servidor; el cliente no lo solicita ni lo extrae. |

El conjunto de grafo (`92 .gph` + `config.json`) suma **191.514.301 bytes (182,64 MiB)** según el manifiesto y HEAD consultados. El TAR mide **191.580.160 bytes (182,71 MiB)** por HEAD. Los tamaños pueden cambiar si se publica otra versión. Catálogo/manifiesto, recursos del motor y POI no deben sumarse como si fueran parte del mismo paquete; algunos se solicitan por flujos separados.

### Integridad, instalación, cancelación y recuperación

- Catálogo/manifiesto: el cliente verifica estructura, nombres/rutas, versión y límites de los tamaños declarados; valida el contenido recibido mediante SHA-256 contra el manifiesto.
- Archivos: valida SHA-256 contra el manifiesto, tanto para descargas como para archivos ya cacheados antes de considerarlos reutilizables.
- El manifiesto no está firmado criptográficamente; la validación SHA-256 detecta corrupción frente al hash recibido, pero no autentica por sí sola el origen del manifiesto si un servidor/transport fuese comprometido.
- Los archivos verificados se guardan individualmente; configuración y marcador permiten que el motor browser reconozca la instalación. No se descomprime `graph.tar`.
- Cancelar interrumpe la descarga proxificada; archivos completos ya confirmados pueden conservarse. Al repetir, el cliente valida y reutiliza recursos completos, solicitando los que falten o no coincidan. No es reanudación HTTP Range dentro de un archivo individual.
- El Service Worker tiene lógica de cache/proxy con propagación de cancelación según [tests/service-worker.test.js](../../tests/service-worker.test.js).

Las pruebas [tests/offline-route-graphs.test.js](../../tests/offline-route-graphs.test.js) usan respuestas de prueba para validar catálogo/manifiesto, integridad, cache y fallos; no representan una instalación regional real ni validan conectividad de un teléfono.

### POI y configuración

POI offline se obtienen mediante el paquete regional estático `pois.json` asociado al catálogo/manifiesto, no desde Overpass durante la instalación del paquete. El cliente y las transformaciones están en [app/offline-pois.js](../../app/offline-pois.js) y [app/pois.js](../../app/pois.js). Las funciones online de búsqueda POI tienen su propio flujo y no son equivalentes a instalar POI offline.

El paquete incluye configuración necesaria para el grafo. En publicación, manifiesto, `config.json`, nombres de archivo, hashes y paths deben corresponder a la misma release/región. Un catálogo disponible no prueba que cada fichero exista, sea compatible con el motor, cubra el área ni produzca rutas de calidad.

### Concurrencia/capacidad

**Hecho de código:** cada cliente descarga como máximo **2 archivos de grafo simultáneamente** (`ROUTING_GRAPH_MAX_CONCURRENT_DOWNLOADS`). Para teselas IGN el límite por cliente es **3**. No se encontró una cuota global del servidor que garantice un máximo agregado.

**Estimación, no prueba de carga:** si 50 clientes inician ambas descargas en el mismo instante, las cotas locales sumadas serían hasta **100 solicitudes activas de archivos de grafo** y **150 solicitudes activas de teselas IGN**. Es una multiplicación de los límites por cliente, no una medición ni una predicción de solicitudes sostenidas en el servidor. Las conexiones reales, cachés, tiempos de respuesta, HTTP/2, interrupciones y solapamiento de descargas alteran el resultado.

**Desconocido:** no hay medición actual de capacidad del PocketBase/proxy, servidor estático, disco/red del host, límites del proveedor IGN ni comportamiento con 50 usuarios concurrentes. Los GET/HEAD públicos puntuales no permiten concluir capacidad, tasa de error, latencia ni garantía de servicio. No se ejecutó prueba de carga ni se debe inferir su resultado.

## Valhalla remoto y PocketBase

Hay dos flujos distintos:

1. **Descarga offline:** catálogo/manifiesto/archivos estáticos de grafos y POI mediante rutas del backend PocketBase y el hook proxy; los archivos pesados se sirven desde el host estático configurado por ese flujo.
2. **Cálculo online:** hooks de navegación de PocketBase reenvían solicitudes al servicio Valhalla configurado para routing online, por ejemplo [pb_hooks/navigation.pb.js](../../pb_hooks/navigation.pb.js). No se descarga el grafo a través de ese cálculo online.
3. **Teselas IGN:** van directamente desde el TMS IGN a la app, no pasan por PocketBase ni Valhalla.

La URL exacta del host de archivos de origen puede depender de la configuración de despliegue; no se debe asumir una URL de origen distinta de las rutas públicas observadas ni inferir la topología privada desde una respuesta del proxy.

## Planificador y seguimiento de rutas

[app/route-planner.js](../../app/route-planner.js) usa los grafos instalados para rutas MTB y senderismo. El flujo actual admite punto a punto y rutas circulares: hasta tres puntos ordenados y destino en el último para punto a punto; el kilometraje es orientativo. El circuito empieza/termina en el GPS, pero puede rechazarse si las alternativas repiten demasiado recorrido. Requiere grafo compatible que cubra todos los segmentos.

Seguimiento de tracks guardados, compartidos e importados está en [app/route-following.js](../../app/route-following.js), con guía geométrica y avisos. Recálculo completo depende de conectividad/servicio en línea o de grafo offline compatible; sin ambos, no debe prometerse una ruta alternativa. Las pruebas verifican lógica y limpieza de capas, no indicaciones de campo ni precisión real.

## Privacidad y aspectos operativos

En publicar una ruta comunitaria, la UI declara simplificación/recorte aproximado de 150 m en extremos y omite ciertos datos. Las zonas privadas se guardan localmente y recortan la publicación dentro de sus límites; el proveedor de mapas aún puede recibir peticiones de teselas de la zona visible. Véase [app/community-routes.js](../../app/community-routes.js). El operador del Valhalla desplegado controla sus logs y retención; la política pública y el inventario de datos deben describir el flujo real.

## Prueba física requerida

1. En Control de salida → Mapas, conectado por Wi-Fi, iniciar una región IGN y anotar área, nivel, bytes, progreso, pausa/cancelación y resultado.
2. Confirmar que el grafo y POI muestran release/estado instalado; no asumirlo por el estado de teselas.
3. Activar modo avión, cerrar/reabrir la app y comprobar teselas, POI y ruta offline, incluyendo límites de cobertura y zoom.
4. Interrumpir de manera controlada y reanudar; anotar si reutiliza archivos ya descargados y qué recursos vuelve a solicitar.
5. Probar espacio/cuota baja y borrado en un dispositivo de prueba.
6. No enviar 50 clientes contra producción sin aprobación del operador y plan de carga. Cualquier prueba de capacidad debe fijar tasa, duración, endpoint, límites y rollback, y estar autorizada.

## Registro de cambios de evidencia

- **2026-12-06:** el informe histórico [OFFLINE-MAPS-FUNCTIONAL-AUDIT-2026-12-06.md](../../OFFLINE-MAPS-FUNCTIONAL-AUDIT-2026-12-06.md) registró catálogo 404.
- **2026-12-17:** catálogo y manifiesto GET, y HEAD de TAR/config/una tesela Galicia, respondieron 200. No se realizó una descarga completa.
- Las cifras de manifiesto/HEAD y los niveles/cotas calculados son observaciones puntuales; no se deben presentar como pruebas de descarga completa, calidad de mapa, capacidad de servidor o cobertura en campo.
