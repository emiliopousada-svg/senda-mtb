# Changelog

Todas las novedades y cambios relevantes de **senda-mtb** se documentan en este archivo.
El formato se basa en [Keep a Changelog](https://keepachangelog.com/es-ES/1.0.0/) y este proyecto sigue [Semantic Versioning](https://semver.org/lang/es/).

---

## [Unreleased]

## [0.2.117] - 2026-12-08

### Corregido
- Corregida la selección del destino en el planificador de rutas.


## [0.2.116] - 2026-12-08

### Corregido
* **NavegaciÃ³n giro a giro:** carga los auxiliares de geometrÃ­a dentro del handler de PocketBase para respetar su Ã¡mbito aislado y evitar errores al calcular maniobras con Valhalla.

### ValidaciÃ³n
* **Pruebas:** actualiza el entorno aislado de tests para cargar `navigation-utils.js`; pasan la baterÃ­a completa, la compilaciÃ³n Android de depuraciÃ³n y CodeQL.
* **PocketBase:** hooks desplegados en producciÃ³n y servidor reiniciado correctamente. Queda pendiente validar las instrucciones con una ruta GPX real desde la aplicaciÃ³n.

## [0.2.115] - 2026-12-08

### Corregido
* **Avatares privados:** descarga el avatar de la cuenta con el token de archivos de PocketBase, manteniendo protegido el campo `avatar`.
* **Desnivel MDT05:** ejecuta el proxy de elevaciÃ³n con sus constantes dentro del handler aislado y evita enviar lotes de una sola coordenada a Valhalla.

### Seguridad y privacidad
* **Avatares de grupo:** el endpoint expone explÃ­citamente `publicAvatar` solo con consentimiento; la migraciÃ³n correctiva vuelve a proteger `avatar` y hacer pÃºblico el campo consentido.

### ValidaciÃ³n
* **Pruebas:** cubre handlers PocketBase aislados, descarga protegida y el lÃ­mite de lotes con 1.501 muestras.

## [0.2.114] - 2026-12-07

### Mejorado
* **Desnivel de rutas:** calcula la correcciÃ³n MDT05 primero a travÃ©s del servicio Valhalla configurado en PocketBase y usa el MDT05 del IGN como alternativa si el servicio no estÃ¡ disponible o no cubre todo el trazado.
* **Proxy de elevaciÃ³n:** aÃ±ade `/api/mtb/elevation/height` con validaciÃ³n de coordenadas, lÃ­mites por solicitud, timeout, validaciÃ³n de cobertura y cuota por IP/trabajo.
* **GrabaciÃ³n:** inicia la correcciÃ³n preferida despuÃ©s de guardar la actividad, sin bloquear el guardado ni alterar los puntos GPS.

### ValidaciÃ³n
* **Pruebas:** cubre el proxy de PocketBase, los lÃ­mites del resultado, el uso de Valhalla y el fallback a IGN.
* **CI:** pruebas completas, build Android de depuraciÃ³n y CodeQL pasaron para el cambio integrado en `main`.

## [0.2.113] - 2026-12-06

### Corregido
* **Pausa GPS:** impide que una pausa manual sin ruta seguida vuelva a iniciar el watcher de â€œSiguiendo tu rutaâ€ y deja activos solo los modos necesarios mientras la grabaciÃ³n estÃ¡ activa o se mantiene una ruta seguida.
* **Velocidad derivada:** conserva hasta tres segundos la Ãºltima velocidad derivada vÃ¡lida cuando nuevos fixes no superan el desplazamiento mÃ­nimo, evitando caÃ­das intermitentes a cero sin velocidad nativa.
* **PosiciÃ³n conocida:** separa la ubicaciÃ³n utilizable para SOS de la precisiÃ³n exigida por la grabaciÃ³n. Solo acepta para la posiciÃ³n conocida fixes con precisiÃ³n declarada de hasta 500 m y conserva el Ãºltimo punto fiable; fixes peores no reemplazan la ubicaciÃ³n.
* **Rumbo:** exige precisiÃ³n GPS vÃ¡lida antes de aplicar rumbo nativo o derivado y reutiliza la distancia de distancia compartida fuera del bundle global.
* **Ruido GPS:** aplica un paso dinÃ¡mico mÃ­nimo basado en la precisiÃ³n del fix, con un mÃ­nimo de 4 m, para reducir la incorporaciÃ³n de jitter mientras permanece detenido.
* **DesvÃ­o de ruta:** conserva los avisos y el chequeo de desvÃ­o al seguir una ruta aunque no exista una grabaciÃ³n activa.
* **Desnivel:** no reinicia el suavizado ni la referencia al recibir una altitud nula; el reinicio sigue reservado al cambio explÃ­cito de tramo.
* **CÃ¡lculo de velocidad:** reutiliza el valor derivado calculado para validar las muestras de velocidad enviadas al motor de grabaciÃ³n y aÃ±ade la velocidad conservada a las pruebas.
* **CÃ³digo muerto:** elimina el arranque residual del monitor de auto-pausa ya desactivado.

### ValidaciÃ³n
* **Pruebas:** incorpora regresiones para pausa manual sin ruta, desvÃ­o durante seguimiento, continuidad de elevaciÃ³n y conservaciÃ³n breve de velocidad derivada.
* **Calidad:** incluye revisiÃ³n CodeRabbit de los cambios pendientes y pruebas completas antes de publicar.

## [0.2.112] - 2026-12-06

### Corregido
* **Mapas offline:** busca teselas de respaldo en un solo lote de IndexedDB y propaga la cancelaciÃ³n a las descargas de grafos en curso.
* **CatÃ¡logo offline:** indica cuando el catÃ¡logo de grafos todavÃ­a no estÃ¡ publicado para el servidor configurado.

### Mejorado
* **Grafo offline independiente:** permite configurar una base URL separada mediante `MTB_GRAPH_SERVER`; por defecto conserva el PocketBase del entorno actual.

## [0.2.111] - 2026-12-06

### AÃ±adido
* **Desnivel MDT05:** calcula de forma asÃ­ncrona el desnivel positivo y negativo de actividades exteriores guardadas con la cobertura MDT05 oficial del IGN a 5 m. Solo aplica el resultado con cobertura completa; conserva intactos el track GPS, las mÃ©tricas originales y la compatibilidad con rutas antiguas.
* **SincronizaciÃ³n privada:** incluye `elevationCorrection` como metadata opcional del JSON de track format 2, sin cambios en el esquema ni en las mÃ©tricas de PocketBase.

### Corregido
* **GPS en segundo plano:** detecta 45 segundos sin coordenadas vÃ¡lidas en una grabaciÃ³n exterior, invalida el watcher congelado e inicia la recuperaciÃ³n acotada existente. En primer plano conserva ademÃ¡s el seguimiento web; la validaciÃ³n en dispositivos reales sigue pendiente.
* **Android:** habilita `android.useLegacyBridge` para evitar la interrupciÃ³n de actualizaciones de ubicaciÃ³n en segundo plano documentada por el plugin.
* **Privacidad de estadÃ­sticas:** guarda la FC mÃ¡xima personal en SecureStorage nativo y solo en memoria durante una sesiÃ³n web; deja de sincronizarla en claro y depura valores heredados locales, pendientes y remotos.
* **NavegaciÃ³n offline:** permite servir `valhalla.json` ademÃ¡s de `config.json`, nombres admitidos por los manifiestos del motor; evita respuestas 404 al instalar grafos.
* **Rutas comunitarias:** aÃ±ade zonas privadas circulares locales para excluir partes del trazado y POI/fotos antes de publicar; los centros de las zonas no se envÃ­an al servidor.
* **AuditorÃ­a GPS, sensores y comunidad:** incorpora las correcciones contrastadas y conserva explÃ­citamente las validaciones de campo y despliegue pendientes en [AUDIT-CONTRAST-2026-12-04.md](AUDIT-CONTRAST-2026-12-04.md).

## [0.2.110] - 2026-12-05

### Corregido
* **EstadÃ­sticas indoor:** utiliza las muestras de sensores con tiempos vÃ¡lidos para promedios, mÃ¡ximos y zonas.
* **Zonas y calorÃ­as:** mantiene separadas las zonas medidas y estimadas y usa el trabajo mecÃ¡nico fiable para calorÃ­as.
* **Sensores BLE:** expira pulso y potencia despuÃ©s de cinco segundos sin lecturas nuevas.
* **GPX/TCX:** preserva pulso, cadencia y potencia; rechaza coordenadas y altitudes fuera de rango.
* **Accesibilidad:** aÃ±ade teclado a mÃ©tricas ampliables, `aria-current` a navegaciÃ³n y objetivos tÃ¡ctiles mÃ­nimos de 44 px.
* **Mapas offline:** lee y guarda teselas en lotes, conserva las que caben ante cuota limitada, aÃ­sla fallos de lectura y evita anunciar progreso completo con teselas pendientes.

### Mejorado
* **Movimiento reducido:** aplica una polÃ­tica global CSS para animaciones y transiciones cuando el usuario lo solicita.
* **SincronizaciÃ³n de rutas:** extrae el guardado de rutas locales a `syncLocalRoutes()` para separar esa fase del flujo general de `syncRoutes()`.
* **GeometrÃ­a:** `statistics-engine.js` y `community-route-geometry.js` reutilizan `geo-distance.js` para mantener una Ãºnica fÃ³rmula de distancia en el cliente.
* **AuditorÃ­a:** incorpora el contraste documentado de los hallazgos verificables y separa claramente los pendientes de entorno real.

## [0.2.109] - 2026-12-05

### Corregido
* **Garaje:** vuelve a validar la cuenta y la flota local tras guardar la copia de un conflicto, evitando mezclar cuentas o sobrescribir ediciones concurrentes.
* **PocketBase:** mantiene el lÃ­mite de snapshots dentro del handler para que siga disponible en el contexto aislado de cada peticiÃ³n.
* **CalorÃ­as:** excluye las pausas de la cobertura y el trabajo mecÃ¡nico usados para estimar calorÃ­as con potencia medida.

## [0.2.108] - 2026-12-04

### Mejorado
* **EstadÃ­sticas:** calcula el trabajo mecÃ¡nico a partir de intervalos vÃ¡lidos de potencia medida y lo usa para estimar calorÃ­as cuando cubre al menos el 80 % del tiempo en movimiento; conserva MET cuando faltan datos suficientes y mantiene el resultado aproximado.
* **Zonas de potencia:** muestra por separado las zonas medidas y estimadas, sin sumar ambas fuentes.

### Corregido
* **EstadÃ­sticas indoor:** analiza las muestras de sensores para mÃ©tricas, zonas y trabajo mecÃ¡nico.
* **Garaje:** amplÃ­a el lÃ­mite de snapshots a 10 MB y migra las colecciones ya existentes.
* **Identificadores:** usa aleatoriedad criptogrÃ¡fica en IDs de cliente y reservas de sincronizaciÃ³n.

### ValidaciÃ³n y despliegue
* **PocketBase:** aplica la migraciÃ³n `1796400002_increase_mtb_garage_snapshot_limit.js` junto con los hooks actualizados.

## [0.2.107] - 2026-12-04

### AÃ±adido
* **Cuenta:** permite solicitar y completar la recuperaciÃ³n de contraseÃ±a mediante PocketBase.
* **Inicio y pruebas:** registra errores globales no capturados y aÃ±ade una prueba headless que verifica el arranque offline sin errores del navegador.

### Mejorado
* **Sesiones web:** guarda token e identidad por pestaÃ±a en `sessionStorage` y migra los datos heredados de `localStorage`; las sesiones nativas siguen usando SecureStorage.
* **DocumentaciÃ³n y CI:** documenta los mÃ³dulos fuente y protege el orden crÃ­tico del bundle con pruebas automatizadas.

### Corregido
* **Cuenta:** usa el modal de la app para confirmar el borrado y conserva la sesiÃ³n si no puede confirmar la revocaciÃ³n remota.
* **Privacidad:** aÃ­sla los metadatos de cuenta y el estado de sincronizaciÃ³n por sesiÃ³n, y limpia los valores anteriores al cerrar sesiÃ³n.
* **NavegaciÃ³n:** elimina la actualizaciÃ³n duplicada de posiciÃ³n del carrusel durante el arranque.

### ValidaciÃ³n y despliegue
* **Web/PWA:** instala Chromium en CI para ejecutar el smoke offline. PocketBase necesita SMTP y una plantilla de recuperaciÃ³n dirigida al URL pÃºblico de la app; consulta [POCKETBASE.md](POCKETBASE.md).

## [0.2.106] - 2026-12-04

### Mejorado
* **GrabaciÃ³n:** guarda de forma incremental los puntos, los POIs con fotos y las muestras de sensores de los borradores; evita volver a escribir los datos ya recuperados.
* **GPS:** aÃ±ade puntos nuevos al trazado en curso y limita los redibujados al procesar tandas recuperadas. El temporizador deja de actualizar la interfaz mientras la app estÃ¡ oculta.

### Corregido
* **GrabaciÃ³n y sensores:** pausa la actividad mientras se confirma el final o se escribe el nombre de la ruta, y solo registra el pulso si la lectura tiene menos de cinco segundos.
* **Cockpit y perfil:** muestra correctamente el estado de conexiÃ³n y abre el espacio de trabajo del garaje desde el perfil.
* **Comunidad:** limita los intentos fallidos de uniÃ³n por cÃ³digo y rechaza JPEG con metadatos en los iconos de grupo; la validaciÃ³n compartida tambiÃ©n protege las fotos de rutas comunitarias.
* **NavegaciÃ³n:** limita el trabajo total enviado a Valhalla ademÃ¡s de las solicitudes por IP.

### Despliegue
* **PocketBase:** actualiza juntos los hooks indicados en [POCKETBASE.md](POCKETBASE.md), incluido `jpeg_metadata_utils.js`, y reinicia el servicio. No se aÃ±ade ninguna migraciÃ³n; se requiere la tabla de cuotas de la migraciÃ³n `1794836015`. MantÃ©n la configuraciÃ³n de proxy de confianza y los lÃ­mites de trÃ¡fico externos.

## [0.2.105] - 2026-12-04

### Mejorado
* **Arquitectura y estado:** introduce el almacÃ©n reactivo de estado (`src/app-state.mjs`) y sustituye el `MutationObserver` del cockpit por suscripciones al store.
* **SincronizaciÃ³n:** aÃ±ade un outbox Ãºnico (`src/sync-outbox.mjs` y `app/sync-outbox.js`) con coalescencia por tipo/clave, prioridades, *backoff* exponencial y drenaje unificado en `cloud.js` para preferencias, rutas, garaje, avatar, grupos y POIs compartidos. El bootstrap fusiona operaciones tempranas con las ya persistidas, serializa escrituras y conserva cambios nuevos durante un handler en curso.
* **Garaje:** migra la flota activa, copias recientes y baselines por cuenta a IndexedDB (`kv`), manteniendo lÃ­mites de tamaÃ±o y copias de conflicto.
* **NavegaciÃ³n y offline:** mejora el seguimiento de ruta y usa la cachÃ© de grafos de routing como respaldo ante respuestas 5xx del servidor.
* **Android:** habilita R8 (`minifyEnabled true`) en compilaciones `release`.

### Corregido
* **SincronizaciÃ³n:** migra IDs antiguos del outbox de forma transaccional, conserva trabajos aplazados o fallidos, exige Ã©xito explÃ­cito de cada handler, persiste el lote antes de drenarlo y fusiona operaciones y reintentos entre pestaÃ±as; reserva cada operaciÃ³n atÃ³micamente con expiraciÃ³n renovable, conserva tombstones de trabajos completados o sustituidos y reintenta automÃ¡ticamente fallos transitorios de almacenamiento.
* **Fotos de bicicleta:** vincula los trabajos pendientes al servidor y UID de la cuenta; descarta seÃ±ales antiguas con claves genÃ©ricas para evitar ejecutarlas con una identidad ambigua.
* **Cuenta y sensores:** vincula los avatares pendientes y sus trabajos de outbox al servidor y UID para evitar cruces entre servidores con IDs coincidentes, descarta seÃ±ales antiguas de avatar sin propietario verificable, valida que la sesiÃ³n no cambie durante el inicio de sesiÃ³n ni mientras se prepara un avatar y publica al store reactivo las lecturas web del pulsÃ³metro.

## [0.2.104] - 2026-12-04

### Mejorado
* **GrabaciÃ³n:** elimina la pausa automÃ¡tica en todas las actividades y conserva la pausa manual. Muestra los tiempos total, en movimiento, parado o en pausa y sin datos; sincroniza los contadores junto al track privado.
* **GPS:** separa saltos grandes tras periodos prolongados sin puntos guardados, sin inventar distancia ni recuperar el trazado omitido.
* **Inicio:** elimina el indicador duplicado del servidor; sigue disponible en el perfil.
* **PublicaciÃ³n:** desactiva temporalmente la fusiÃ³n automÃ¡tica hasta configurar comprobaciones obligatorias en GitHub.

### ValidaciÃ³n
* Los tiempos dependen de lecturas recientes de GPS o rueda; los intervalos sin seÃ±al y los huecos al recuperar borradores se muestran como tiempo sin datos. La pausa manual cuenta como parada o pausa, no como prueba de inmovilidad fÃ­sica.
* La continuidad del GPS en segundo plano y los tiempos con sensores reales requieren pruebas en un telÃ©fono Android y con dispositivos Bluetooth.

## [0.2.103] - 2026-12-04

### Corregido
* **Privacidad:** protege los archivos de tracks existentes mediante una nueva migraciÃ³n de PocketBase y conserva las restricciones de borrado al revertir migraciones.
* **Sensores:** evita carreras al reconectar dispositivos Bluetooth y al compartir notificaciones entre sensores.
* **Android:** evita que la comprobaciÃ³n de ajustes de ubicaciÃ³n quede pendiente al pasar la actividad a segundo plano.
* **Migraciones y staging:** corrige la creaciÃ³n de la colecciÃ³n de importaciÃ³n en instalaciones nuevas, separa el servidor de producciÃ³n del entorno de pruebas y evita incluir tokens en errores de red.

### Despliegue
* **PocketBase:** haz una copia de seguridad y aplica `1796400001_protect_existing_route_tracks.js`; reemplaza tambiÃ©n las migraciones histÃ³ricas corregidas para instalaciones nuevas y futuras reversiones. Consulta `POCKETBASE.md` y comprueba los permisos con cuentas de prueba. La migraciÃ³n se ha probado en PocketBase 0.40.6 aislado, no en el NAS.
* **ValidaciÃ³n:** las carreras Bluetooth y el ciclo de vida Android se han comprobado con pruebas automatizadas y compilaciÃ³n, pero requieren pruebas con sensores y telÃ©fono reales.

## [0.2.102] - 2026-12-03

### AÃ±adido
* **Garaje:** varias bicicletas y mantenimiento sincronizado por cuenta, con detecciÃ³n de conflictos y avisos locales en Android.

### Mejorado
* **GrabaciÃ³n:** avisa al finalizar actividades por debajo de dos minutos en movimiento o de la distancia mÃ­nima de su modalidad (500 m para MTB y carretera, 200 m para caballo y 100 m para senderismo y carrera). Indoor solo requiere tiempo. Permite guardar igualmente, descartar o continuar la grabaciÃ³n.
* **Privacidad y seguridad:** separa los kilÃ³metros y rutas por cuenta y detecta cambios concurrentes en el garaje. Una actividad que deja de ser corta requiere confirmaciÃ³n adicional antes de descartarla.

### Despliegue
* **PocketBase:** instalar la migraciÃ³n `1796400000_create_mtb_garages.js` y el hook `garage.pb.js` antes de publicar el cliente; si se instalaron versiones previas durante las pruebas, sustituir ambos archivos por los definitivos y reiniciar el contenedor. Hacer copia de seguridad y comprobar dos cuentas. Las notificaciones requieren permiso y validaciÃ³n en un dispositivo Android.

## [0.2.101] - 2026-12-03

### AÃ±adido
* **Puntos de interÃ©s:** nuevas categorÃ­as, aportaciones de usuarios, agrupaciÃ³n en el mapa y descarga regional de puntos de OpenStreetMap para uso offline.
* **UbicaciÃ³n de grupo:** muestra si la posiciÃ³n se estÃ¡ compartiendo o estÃ¡ pendiente de enviarse.

### Mejorado
* **Perfil y navegaciÃ³n:** actualiza los totales del perfil y vuelve al inicio de cada pantalla al pulsar su acceso inferior.
* **Grabaciones y rutas:** diferencia los nombres de las salidas del mismo dÃ­a; muestra cinco rutas recientes con acceso al listado completo y simplifica los filtros.
* **ConexiÃ³n y cuenta:** muestra el estado real del servidor y permite cerrar la sesiÃ³n localmente cuando no se puede revocar en el servidor.

### Corregido
* **Android:** corrige la apertura de la cÃ¡mara al aÃ±adir fotografÃ­as a una ruta.
* **ExportaciÃ³n:** informa cuando una ruta no tiene tiempos vÃ¡lidos para TCX y permite compartir archivos aunque la carpeta temporal ya exista.

### Despliegue
* **PocketBase:** aplicar la migraciÃ³n `1796300000_expand_map_poi_types.js` o aÃ±adir sus tipos de POI a la colecciÃ³n existente.
* **POI offline:** configurar una instancia Overpass propia con HTTPS y CORS para descargar nuevos puntos de OpenStreetMap; consulta `MAP_PROVIDERS.md`. La versiÃ³n se publica sin instancia configurada.
* **ValidaciÃ³n:** comprobar la cÃ¡mara en un dispositivo Android y la sincronizaciÃ³n de las nuevas categorÃ­as contra PocketBase antes de dar por verificado su funcionamiento real.

## [0.2.100] - 2026-12-03

### AÃ±adido
* **Rutas:** exportaciÃ³n TCX para rutas guardadas y realizadas.
* **UbicaciÃ³n en directo:** permite elegir una frecuencia de publicaciÃ³n de 30 o 60 segundos.

### Mejorado
* **Cuenta y perfil:** simplifica el registro y reorganiza la sincronizaciÃ³n, los datos personales y las medallas.
* **SincronizaciÃ³n:** permite recuperar manualmente rutas antiguas de origen remoto desconocido con confirmaciÃ³n.
* **Android:** habilita el bridge moderno de Capacitor con compatibilidad de respaldo.

## [0.2.99] - 2026-12-03

### Corregido
* **UbicaciÃ³n en vivo:** limita la respuesta del grupo a miembros actuales y posiciones recientes, y restringe las lecturas directas de posiciones al propietario mediante migraciÃ³n.
* **Duelos comunitarios:** los tiempos derivados de GPX quedan como no verificados y no determinan un ganador automÃ¡tico.
* **SincronizaciÃ³n de rutas:** detecta cambios remotos concurrentes y conserva las ediciones locales ante conflictos.
* **Mapas offline:** reutiliza teselas guardadas de menor zoom y mantiene disponible el motor de routing tras actualizar el Service Worker.

### Despliegue
* **PocketBase:** aplicar la migraciÃ³n `1796240302_tighten_live_location_collection_access.js` para restringir la lectura directa de ubicaciones al propietario.

## [0.2.98] - 2026-12-02

### Corregido
* **Pruebas de sesiÃ³n:** separa las pruebas anidadas de renovaciÃ³n para evitar cancelaciones en Linux y mantener la suite de CI fiable.

## [0.2.97] - 2026-12-02

### AÃ±adido
* **NavegaciÃ³n giro a giro:** aÃ±ade recÃ¡lculo de rutas y soporte para grafos regionales offline con validaciÃ³n de integridad.
* **CompeticiÃ³n comunitaria:** incorpora duelos entre miembros, rankings revisados y migraciones de PocketBase para las nuevas funciones.

### Mejorado
* **Seguridad de sesiÃ³n:** acorta la duraciÃ³n de nuevos tokens y refuerza la renovaciÃ³n, el cierre y la revocaciÃ³n de sesiones.
* **ImportaciÃ³n de rutas:** mejora la compatibilidad GPX/KML y mantiene la importaciÃ³n disponible sin conexiÃ³n mediante Web Worker.
* **GPS y mapas offline:** endurece la recuperaciÃ³n del GPS, la descarga de grafos y la gestiÃ³n de cancelaciones y almacenamiento.
* **Endpoints de navegaciÃ³n:** aplica un lÃ­mite compartido de 20 solicitudes por IP cada 60 segundos.

### Despliegue
* **PocketBase:** aplicar las migraciones incluidas y actualizar los hooks para habilitar las funciones comunitarias y de navegaciÃ³n.

## [0.2.96] - 2026-12-02

### AÃ±adido
* **NavegaciÃ³n giro a giro:** usa map matching de Valhalla para dar instrucciones de calles/senderos en lÃ­nea, con respaldo geomÃ©trico local.

### Corregido
* **GPS en segundo plano:** reintenta de forma acotada recuperar el watcher tras un fallo y mantiene el GPS de primer plano mientras sea posible.
* **GrabaciÃ³n offline:** permite iniciar actividades locales sin iniciar sesiÃ³n; el permiso GPS sigue siendo obligatorio para grabaciones con trazado.
* **UbicaciÃ³n en directo:** renueva una vez la sesiÃ³n ante errores 401/403 antes de detener los reintentos.
* **ImportaciÃ³n GPX/KML:** mueve el parseo pesado a un Web Worker y evita bÃºsquedas globales por cada punto.
* **Sensores BLE:** acorta a cuatro segundos el timeout de reconexiÃ³n automÃ¡tica y declara que el escaneo no se usa para ubicaciÃ³n.
* **Calendario:** elimina eventos de ejemplo que podÃ­an parecer citas reales.
* **DocumentaciÃ³n de seguridad:** corrige los plazos de retenciÃ³n y aclara que TLS depende de la configuraciÃ³n desplegada.
* **Build Android:** alinea el wrapper de Gradle 8.13 con AGP y el flujo de CI.
* **Arquitectura GPS:** encapsula el watcher nativo y sus reintentos en un servicio con estado privado y dependencias explÃ­citas.

### Eliminado
* **Calendario:** se retira la funciÃ³n y su acceso desde el centro de control; los eventos locales existentes no se borran.

## [0.2.95] - 2026-12-02

### Corregido
* **GPS offline:** separa los tramos tras interrupciones de fixes fiables y usa actualizaciones nativas frecuentes durante la grabaciÃ³n para distinguirlas de la quietud.
* **Permisos GPS:** verifica y solicita ubicaciÃ³n precisa antes de iniciar una grabaciÃ³n; permite abrir los ajustes si se deniega.
* **NavegaciÃ³n:** descarta fixes imprecisos para progreso y avisos, y acelera el reemparejamiento en rutas largas mediante un Ã­ndice espacial.
* **Mapas offline:** limita las descargas de teselas a 8 segundos y cancela las peticiones de capas que ya no estÃ¡n visibles.

## [0.2.94] - 2026-12-02

### Corregido
* **Mapas offline:** inicializa las estadÃ­sticas descargadas cuando se guarda manualmente una tesela sin metadatos previos.
* **Fotos de ruta:** deja que el plugin nativo gestione los permisos de almacenamiento en Android, evitando bloquear la copia a Documentos por `publicStorage`.
* **Android:** migra el botÃ³n AtrÃ¡s al `OnBackPressedDispatcher` y libera comprobaciones JS que no responden.

## [0.2.93] - 2026-12-02

### Corregido
* **GPS en segundo plano:** cambia a seguimiento nativo cuando el watcher devuelve un ID vÃ¡lido, sin esperar al primer fix preciso; avisa con una notificaciÃ³n local si el seguimiento falla con la app oculta.
* **Borradores:** aÃ­sla los guardados asÃ­ncronos por sesiÃ³n para que una escritura antigua no altere los contadores de puntos de una grabaciÃ³n nueva.

## [0.2.92] - 2026-12-02

### Corregido
* **NavegaciÃ³n GPS:** el seguimiento de rutas conserva el GPS en segundo plano al apagar la pantalla y se detiene al dejar de seguir una ruta sin grabar.
* **Pausa automÃ¡tica:** acepta fixes GPS vÃ¡lidos de hasta 30 m y los usa de forma coherente para pausar y reanudar grabaciones.

## [0.2.91] - 2026-12-01

### Mejorado
* **Perfil y estadÃ­sticas:** tarjetas de mÃ©tricas mÃ¡s compactas, medallero destacado e indicadores del mapa con iconos SVG.
* **Panel del mapa:** pulsaciones y cadencia a ambos lados de la velocidad media; siguen visibles aunque el sensor no estÃ© activo.
* **Entrenos virtuales:** las tarjetas de resumen ya no muestran desnivel.

### Corregido
* **Entrenos virtuales:** los filtros ocultos de actividad y usuario ya no pueden ocultar entrenos.
* **GPX:** el archivo se comparte como adjunto nativo y se informa al usuario al iniciar la exportaciÃ³n.
* **Dependencias:** actualiza `tar` transitivo de Capacitor CLI para resolver una vulnerabilidad alta detectada por `npm audit`.

## [0.2.90] - 2026-12-01

### Mejorado
* **Perfil:** medallas conseguidas justo debajo de las mÃ©tricas histÃ³ricas.
* **EstadÃ­sticas:** encabezado y controles mÃ¡s elevados para aprovechar mejor la imagen de fondo.
* **Entrenos virtuales:** ficha limitada a distancia, tiempo, velocidad, pulsaciones, cadencia y potencia; grÃ¡fico de distancia y velocidad, sin filtros de tipo o usuario ni acciÃ³n para seguir ruta.

## [0.2.89] - 2026-12-01

### AÃ±adido
* **Rutas:** pestaÃ±a independiente para entrenos virtuales de rodillo.
* **PublicaciÃ³n comunitaria:** dificultad obligatoria y bÃºsqueda mejorada de rutas.

### Mejorado
* **Perfil:** cabecera visual y tarjetas de distancia, desnivel y tiempo con ilustraciones individuales.
* **Inicio, Comunidad y EstadÃ­sticas:** fondos visuales en los encabezados.
* **Cuenta:** localidad integrada en los ajustes de cuenta y sincronizaciÃ³n.

### Corregido
* **Rutas:** exportaciÃ³n GPX y acciones de rutas realizadas.
* **GrabaciÃ³n y sensores:** estabilidad del ciclo de grabaciÃ³n y menor frecuencia de actualizaciones visuales.
* **Dependencias:** actualizada `minimatch` para corregir vulnerabilidades de seguridad.

## [0.2.88] - 2026-12-01

### Corregido
* **Mapas de rutas:** actualizar el catÃ¡logo comunitario ya no desconecta las vistas previas de las rutas guardadas.
* **Inicio:** la vista previa de la Ãºltima ruta se conserva si su ficha no puede abrirse por falta de trazado.

## [0.2.87] - 2026-12-01

### Mejorado
* **Arranque y rendimiento:** MapLibre y el parser FIT se cargan bajo demanda; las tarjetas de rutas limitan geometrÃ­a y renderizado, y liberan mapas y URLs al salir.
* **Inicio:** ExploraciÃ³n conserva el mapa satÃ©lite sin el panel de relieve 3D y muestra la distancia recorrida; los indicadores semanales usan datos del periodo.
* **Comunidad:** los mapas diferidos de detalle y segmento se cancelan al cerrar el diÃ¡logo.

### Corregido
* **Mapas offline:** las teselas online esperan a que Leaflet registre la solicitud antes de comprobar si sigue activa.

## [0.2.86] - 2026-12-01

### Corregido
* **Arranque:** la inicializaciÃ³n de la app y los mÃ³dulos que dependen de la nube, el perfil o los sensores esperan a que todo el bundle estÃ© cargado, evitando errores de orden que dejaban la interfaz sin respuesta.

## [0.2.85] - 2026-12-01

### Corregido
* **Mapas de rutas comunitarias:** el clic del mapa ya no accede al selector de segmentos antes de que se cargue su mÃ³dulo diferido.
* **Rutas en horizontal:** cabecera y pestaÃ±as compactas; el fondo se reencuadra y queda mÃ¡s espacio para desplazarse por la lista.

## [0.2.84] - 2026-12-01

### Corregido
* **Comunidad:** el nÃºcleo ya puede inicializarse antes de cargar el mÃ³dulo diferido de segmentos.
* **Mapas de rutas:** las vistas previas y la distancia desde la posiciÃ³n vuelven a usar la API compartida de geometrÃ­a.
* **Pruebas de staging:** las comprobaciones de ubicaciones solicitan los campos que validan y el mock respeta la proyecciÃ³n `fields` de PocketBase.

## [0.2.83] - 2026-12-01

### AÃ±adido
* **Comunidad:** mÃ³dulo dedicado para geometrÃ­a de rutas, separado de las responsabilidades de interfaz y sincronizaciÃ³n.
* **Pruebas de staging:** verificaciones ampliadas de permisos entre cuentas, miembros, ubicaciones en vivo y archivos privados.

### Mejorado
* **Rendimiento:** carga diferida de dominios, cancelaciÃ³n/coalescencia de trabajos obsoletos y limpieza de recursos de rutas.
* **Marcas comunitarias:** las marcas antiguas no verificadas pueden recalcularse desde tracks privados, con validaciones adicionales para segmentos cortos.
* **Dependencias:** actualizadas `cross-spawn` y `glob`; `npm audit` ya no reporta vulnerabilidades.
* **Release Android:** la preparaciÃ³n de versiones se hace mediante PR para respetar la protecciÃ³n de `main`.

---

## [0.2.82] - 2026-11-30

### Mejorado
* **Tarjetas de rutas:** diseÃ±o unificado en Realizadas, Guardadas, Comunidad y Papelera, conservando las acciones de cada secciÃ³n, abriendo el detalle al tocar la ficha y permitiendo editar la descripciÃ³n junto al nombre y la actividad.
* **Rutas guardadas:** distancia, tiempo y desnivel alineados en tres mÃ©tricas.
* **PÃ¡gina Rutas:** el encabezado adhesivo cubre hasta el borde superior para ocultar las fichas al desplazarse.

---

## [0.2.79] - 2026-11-29

### Mejorado
* **Perfil:** se elimina el bloque inferior de zonas de rendimiento.
* **PÃ¡gina Rutas:** nuevo encabezado con fondo panorÃ¡mico, bloque fijo integrado, pestaÃ±as compactas y botones de acciÃ³n alineados.
* **Tarjetas de rutas:** indicadores centrados con iconos, datos legibles y acciones visibles de publicaciÃ³n, ediciÃ³n, descripciÃ³n, eliminaciÃ³n y grupo.
* **Botones de actividad:** las opciones dejan una sola selecciÃ³n activa y utilizan las ilustraciones proporcionadas.

---

## [0.2.78] - 2026-11-29

### Mejorado
* **Selector de actividad:** usa las ilustraciones originales proporcionadas para MTB, senderismo, carretera, caballo, correr e indoor, tambiÃ©n disponibles sin conexiÃ³n.

---

## [0.2.77] - 2026-11-29

### AÃ±adido
* **Selector de actividad:** Indoor / rodillo como opciÃ³n junto a las actividades; ilustraciones centradas y diferenciadas por color.

### Mejorado
* **Panel del mapa:** los indicadores de pulsaciones y cadencia vuelven a mostrarse tras actualizar las preferencias y siguen siendo configurables.
* **Controles del mapa:** iconos SVG modernos y coherentes para centrar, cambiar la capa y volver al cockpit.

---

## [0.2.76] - 2026-11-29

### AÃ±adido
* **GrabaciÃ³n indoor / rodillo:** registra distancia con el sensor de rueda y la circunferencia configurada, guarda actividades sin track GPS y permite recuperar borradores indoor.

### Mejorado
* **GrabaciÃ³n indoor:** la pausa automÃ¡tica responde al movimiento de la rueda; la velocidad media usa la distancia registrada y el tiempo en movimiento.
* **Rutas indoor:** se identifican como actividades sin mapa ni perfil de desnivel y se sincronizan sin incluirlas en rankings de grupo.

---

## [0.2.74] - 2026-11-29

### AÃ±adido
* **Centro de control:** configuraciÃ³n y orden de las mÃ©tricas del resumen y del panel de grabaciÃ³n; el panel se adapta a los sensores activados y colorea las pulsaciones segÃºn la zona.
* **Rutas realizadas:** perfil de elevaciÃ³n, zonas de frecuencia cardÃ­aca y potencia media estimada con aviso de fiabilidad.

### Mejorado
* **Sensores Bluetooth:** conexiÃ³n inicial al abrir la app, reintentos durante la actividad y conexiÃ³n mantenida durante las pausas; se desconectan al finalizar.
* **Potencia estimada:** se excluyen estimaciones con cobertura GPS/altitud insuficiente o valores incoherentes.

### Corregido
* **GPS:** se solicita activar la ubicaciÃ³n al iniciar cuando el telÃ©fono la tiene desactivada.

---

## [0.2.73] - 2026-11-29

### Seguridad
* **Rutas comunitarias:** solo los superusuarios de PocketBase pueden eliminar rutas publicadas; la restricciÃ³n tambiÃ©n se aplica a instalaciones existentes mediante migraciÃ³n.

### Mejorado
* **Mapa horizontal:** la navegaciÃ³n inferior se oculta inicialmente y se revela temporalmente al tocar el mapa; el panel de indicadores queda mÃ¡s compacto, centrado y con botones separados.

### Corregido
* **Seguimiento de rutas:** se oculta el perfil de elevaciÃ³n cuando la ruta no tiene suficientes altitudes vÃ¡lidas.

---

## [0.2.72] - 2026-11-28

### Corregido
* **GrabaciÃ³n:** el selector de tipo de actividad queda centrado en la pantalla, tambiÃ©n en orientaciÃ³n horizontal.

---

## [0.2.71] - 2026-11-28

### Corregido
* **Inicio Android:** se evita un cierre al finalizar la carga del WebView retirando el listener fuera de la iteraciÃ³n de Capacitor.
* **Splash Android:** el indicador de carga se anima sobre el aro de la ilustraciÃ³n, ocultando el aro estÃ¡tico y manteniendo su posiciÃ³n centrada en distintas proporciones de pantalla.

---

## [0.2.70] - 2026-11-28

### Mejorado
* **Inicio:** se usa una Ãºnica pantalla de carga con la ilustraciÃ³n de Senda-MTB y su spinner integrado.
* **Mapa horizontal:** el panel inferior de grabaciÃ³n ocupa menos altura y los controles laterales secundarios quedan fuera del mapa.

---

## [0.2.66] - 2026-11-28

### Corregido
* **Garaje:** la subida de la foto evita la polÃ­tica CSP al convertir localmente el JPEG antes de sincronizarlo con PocketBase.

## [0.2.65] - 2026-11-28

### AÃ±adido
* **EstadÃ­sticas:** potencia estimada desde GPS, pendiente y masa para rutas ciclistas sin muestras de potenciÃ³metro; las zonas y el esfuerzo equivalente derivado se identifican como estimados.
* **Garaje:** sincronizaciÃ³n privada de la foto de la bici con la cuenta.

### Mejorado
* **Sensores:** las muestras reales de potencia y frecuencia cardÃ­aca prevalecen sobre cualquier estimaciÃ³n; el FTP provisional de 2,5 W/kg se puede sustituir por uno configurado.

## [0.2.60] - 2026-11-26

### Seguridad
* **Borrado de cuenta:** se limitan a cinco los intentos fallidos de contraseÃ±a por cuenta en una ventana de 15 minutos.

### Corregido
* **Ubicaciones en vivo:** la limpieza compara el campo `updated` con fechas normalizadas por SQLite.

## [0.2.59] - 2026-11-26

### AÃ±adido
* **Rutas comunitarias:** perfil de elevaciÃ³n basado en las altitudes disponibles y bÃºsqueda por comunidad autÃ³noma o usuario.

### Mejorado
* **Rutas realizadas:** Â«Mis rutasÂ» permite cambiar el nombre o tipo de actividad; los borrados pasan a una papelera local de 30 dÃ­as con confirmaciÃ³n clara.
* **Rutas comunitarias:** el contador muestra el total publicado, la bÃºsqueda limita sus resultados a 20 y las favoritas no se recortan por ese lÃ­mite.
* **Rendimiento MTB:** seleccionar una actividad actualiza los indicadores, grÃ¡ficos y mÃ©tricas de sensores; estos bloques quedan dentro de la secciÃ³n.
* **Sensores:** la velocidad prioriza el velocÃ­metro Bluetooth y las lecturas caducan segÃºn su Ãºltima muestra vÃ¡lida.

### Corregido
* **Perfil comunitario:** la simplificaciÃ³n conserva los cambios de elevaciÃ³n y maneja eficientemente tracks sin datos de altitud.
* **EstadÃ­sticas:** se elimina la comparaciÃ³n de rutas de la secciÃ³n EvoluciÃ³n.

### Eliminado
* **Entreno virtual:** se retira esta actividad y la grabaciÃ³n basada Ãºnicamente en sensores Bluetooth.

## [0.2.57] - 2026-11-26

### AÃ±adido
* **Actividades:** selector para MTB, senderismo, carretera, caballo y correr; recuerda la Ãºltima actividad y clasifica las rutas para filtrarlas y sincronizarlas.

### Mejorado
* **Inicio:** indicadores semanales, mÃ©tricas de la Ãºltima ruta y selector de rendimiento semanal o mensual con un grÃ¡fico renovado.
* **Inicio:** se eliminan los accesos duplicados a rutas y la tarjeta de actividad reciente.

## [0.2.56] - 2026-11-26

### Seguridad
* **Sesiones PocketBase:** cerrar sesiÃ³n revoca los tokens de todos los dispositivos de la cuenta.
* **Rutas comunitarias:** el servidor rechaza publicaciones anÃ³nimas y de cuentas no verificadas.
* **Borrado de cuenta:** los errores internos se registran en servidor y se responden sin detalles al cliente.

### Mejorado
* **Splash Android:** la ilustraciÃ³n de inicio se ajusta a la pantalla sin recortarse.
* **GrabaciÃ³n:** mantener pulsado un segundo permite iniciar, pausar, reanudar o finalizar la actividad.

## [0.2.55] - 2026-11-26

### Mejorado
* **Splash Android:** se muestra la ilustraciÃ³n de inicio mientras carga la primera pÃ¡gina de la app.

## [0.2.54] - 2026-11-26

### Mejorado
* **Cierre seguro:** se coordinan el guardado del borrador, la parada de GPS y la retirada de la ubicaciÃ³n compartida antes de salir.
* **UbicaciÃ³n en grupos:** se espera al envÃ­o pendiente antes de retirar la ubicaciÃ³n y se evita solapar publicaciones.
* **Inicio:** la vista de relieve conserva una alternativa mientras carga el mapa 3D.

### DocumentaciÃ³n
* **Seguridad de sesiones web:** se documentan el almacenamiento del token en `localStorage`, los lÃ­mites de las mitigaciones cliente y los requisitos de backend para cookies HttpOnly o revocaciÃ³n global.

### Seguridad
* **Cuenta:** se aÃ±ade el borrado autenticado con contraseÃ±a de la cuenta y los datos sincronizados asociados. Las rutas y estadÃ­sticas locales se conservan; las cuentas que administran grupos deben transferir o eliminar esos grupos primero.

### Corregido
* **SincronizaciÃ³n de rutas:** una ruta que falta en una auditorÃ­a remota ya no se borra sin confirmaciÃ³n. Se puede exportar el lote a GPX y conservarlo 30 dÃ­as en una papelera local, con opciÃ³n de restaurar o eliminar definitivamente.

## [0.2.43] - 2026-11-24

### DocumentaciÃ³n
* **Arquitectura y datos:** se alinean `ARCHITECTURE.md` y `DATA_MODEL.md` con los lÃ­mites reales de la aplicaciÃ³n, los stores de IndexedDB y las colecciones de PocketBase.

## [0.2.42] - 2026-11-24

### Mejorado
* **Cockpit:** se amplÃ­an los indicadores de estado en mÃ³vil manteniendo la fila ordenada.

### Corregido
* **Estado de conexiÃ³n:** Inicio refleja la conexiÃ³n a internet; el Perfil comprueba PocketBase y se actualiza tambiÃ©n al recibir respuestas de sincronizaciÃ³n.

## [0.2.41] - 2026-11-24

### Seguridad
* **Rutas comunitarias:** se exige iniciar sesiÃ³n para explorar, guardar o descargar rutas; PocketBase protege tambiÃ©n los registros y datos relacionados.
* **Acceso a funciones:** se exige iniciar sesiÃ³n para descargar mapas offline e importar tracks. Las copias comunitarias locales se ocultan al cerrar sesiÃ³n y no se sincronizan sin una sesiÃ³n activa.

## [0.2.40] - 2026-11-24

### AÃ±adido
* **POI del mapa:** lÃ­mite de 500 puntos por propietario, protegido tambiÃ©n por un trigger atÃ³mico de PocketBase frente a creaciones concurrentes.

### Mejorado
* **SincronizaciÃ³n de rutas:** sincronizaciÃ³n de tracks privados y sus metadatos, incluidos descripciÃ³n, POI y fotos; se valida el tamaÃ±o de los tracks y se renuevan los tokens de descarga cuando hace falta.
* **GrabaciÃ³n:** los borradores se guardan en bloques y se validan al recuperar, mejorando la fiabilidad de recuperaciÃ³n y del guardado al salir.
* **Seguimiento y estabilidad:** mejoras en el control de pantalla activa, las estadÃ­sticas y el almacenamiento local.

## [0.2.37] - 2026-11-23

### AÃ±adido
* **Inicio:** la tarjeta Â«Ãšltima salidaÂ» dibuja una miniatura del trazado real de la ruta.

### Cambiado
* **Mapa:** al plegar el panel inferior, las mÃ©tricas de la salida permanecen visibles; se elimina el perfil de elevaciÃ³n en directo.
* **Cockpit:** se simplifica la pantalla, se integra el modo OLED en la fila de estado y el indicador GPS refleja la calidad de seÃ±al por color.

## [0.2.36] - 2026-11-23

### Cambiado
* **Grupos:** al revocar el acceso desde la sesiÃ³n o detectar el cambio de membresÃ­a, la interfaz desconecta inmediatamente el estado del grupo y muestra el flujo para volver a unirse.
* **Grupos:** la desconexiÃ³n se conserva aunque falle la recarga posterior del grupo.

## [0.2.34] - 2026-03-26

### AÃ±adido
* **Comunidad Â· Segmentos MTB:** catÃ¡logo cercano con la ruta asociada, podio de tres tiempos y mejor marca personal.
* **RÃ©cords de segmentos:** detecciÃ³n automÃ¡tica en las salidas guardadas no importadas; solo se publica el apodo y el tiempo, y el rÃ©cord histÃ³rico no puede empeorar.

### Cambiado
* **Mapa:** el indicador GPS distingue estados de seÃ±al y los indicadores de mÃ©tricas amplÃ­an su visualizaciÃ³n al pulsarlos.
* **Perfil:** los controles de servidor y sincronizaciÃ³n se apilan para no tapar el apodo.

## [0.2.33] - 2026-11-22

### AÃ±adido
* **Perfil:** avatar opcional durante el registro; si no se sube una foto, se usa el icono de senda-mtb.
* **SincronizaciÃ³n:** acceso manual desde el encabezado del perfil, con estado azul en reposo y naranja durante la sincronizaciÃ³n.

### Cambiado
* **Perfil:** el editor de datos fÃ­sicos deja de incluir la carga del avatar y se elimina el aviso de rutas locales sin sesiÃ³n.
* **Rutas comunitarias:** se retiran la clasificaciÃ³n y la publicaciÃ³n de marcas en las fichas de rutas; las funciones de segmentos se conservan.

## [0.2.32] - 2026-11-22

### Cambiado
* **Mapa horizontal:** se oculta el perfil en directo, se alinean los tres botones al grabar y se ajustan el banner superior y los controles laterales.

## [0.2.31] - 2026-11-22

### AÃ±adido
* **DesafÃ­os del grupo:** al finalizar, los miembros que alcanzaron la meta reciben una medalla en el palmarÃ©s; el desafÃ­o queda archivado.

### Cambiado
* **Perfil:** la localidad se integra en Â«Cuenta y sincronizaciÃ³nÂ» y el editor abre esa secciÃ³n cuando hace falta.
* **DesafÃ­os del grupo:** las metas ahora van de 10 a 20.000.
* **Mapa:** los controles laterales y el panel inferior se compactan en horizontal; los indicadores se distribuyen a ambos lados de los botones centrados.

## [0.2.30] - 2026-11-22

### Cambiado
* **Perfil:** Cuenta y sincronizaciÃ³n agrupa los datos de sesiÃ³n y perfil; el indicador del servidor queda junto al avatar y la secciÃ³n Social muestra iconos de muestra.
* **Mapa:** los controles laterales reaparecen al tocar el mapa despuÃ©s de ocultarse, sin un botÃ³n lateral.
* **Entrenamiento:** se elimina el acceso Â«Configurar en StatsÂ» de la tarjeta de perfil.

## [0.2.29] - 2026-11-20

### Cambiado
* **Mapa:** Distancia pasa al banner superior y Cadencia se incorpora al panel inferior.
* **Centro de control:** el panel de grabaciÃ³n permite ordenar y mostrar u ocultar Cadencia; las preferencias anteriores migran al nuevo conjunto de mÃ©tricas.

---

## [0.2.28] - 2026-11-20

### AÃ±adido
* **Mapa:** banner de actividad en directo y panel inferior rediseÃ±ado con mÃ©tricas, perfil de altitud y controles de grabaciÃ³n.
* **Seguimiento:** las rutas guardadas y comunitarias vuelven al mapa al seleccionarlas; las fotos de POI se cargan en segundo plano.
* **Rutas comunitarias:** el importador conserva las firmas de los ficheros en PocketBase para detectar cambios entre ejecuciones.

### Cambiado
* **Mapa:** al grabar sin seguir una ruta, el perfil de altitud aparece dentro del panel inferior y permanece visible al plegarlo. El panel y los controles laterales vuelven a plegarse 20 segundos despuÃ©s de desplegarlos durante una actividad.
* **NavegaciÃ³n:** las transiciones entre pÃ¡ginas usan un deslizamiento horizontal de 320 ms con desaceleraciÃ³n suave.
* **SincronizaciÃ³n de cuenta:** las subidas de avatar y las actualizaciones de datos fÃ­sicos conservan los cambios locales recientes y permiten borrar esos datos del perfil.
* **Recursos web:** se aÃ±aden verificaciones de integridad a dependencias externas y se ajusta la cachÃ© del service worker.

---

## [0.2.27] - 2026-11-20

### AÃ±adido
* **Perfil fÃ­sico:** campo de altura sincronizado con PocketBase y guardado localmente para futuras estimaciones.

### Cambiado
* **Inicio:** las estadÃ­sticas se refrescan tras cargar las rutas locales y recuperar un borrador de grabaciÃ³n.
* **Perfil:** la sincronizaciÃ³n actualiza los campos sin cambios locales y conserva ediciones y snapshots mÃ¡s recientes pendientes de subida.
* **Rutas comunitarias:** el importador de Galicia comprueba metadatos cada cinco minutos e importa solo ficheros nuevos o modificados.
* **CachÃ© sin conexiÃ³n:** cada versiÃ³n del service worker usa una cachÃ© identificada por el hash del propio worker; el build falla si deja marcadores sin sustituir.

## [0.2.24] - 2026-11-19

### AÃ±adido
* **Centro de control:** iconos de Facebook, Instagram y TikTok en Social, sin enlaces ni conexiones externas.

### Cambiado
* **Rutas comunitarias:** se retira el catÃ¡logo oficial de Galicia y se conserva el acceso a las rutas favoritas.
* **PocketBase:** la app recupera la configuraciÃ³n cuando el servidor guardado no es vÃ¡lido.

### Eliminado
* **Strava:** se retiran la integraciÃ³n, sus hooks y la dependencia del cliente. Se conserva la migraciÃ³n existente y los datos de PocketBase.

## [0.2.14] - 2026-11-18

### Cambiado
* **Inicio:** la cabecera del saludo se reorganiza: marca y estados de red/GPS arriba, avatar junto al saludo con un resumen de la Ãºltima salida y accesos a Centro de control y Cockpit con el mismo ancho.
* **NavegaciÃ³n:** el botÃ³n AtrÃ¡s Android cierra primero las ventanas abiertas del Centro de control y los diÃ¡logos antes de navegar hacia atrÃ¡s.
* **Salida:** al volver a Inicio se pide confirmaciÃ³n antes de cerrar la app y se informa claramente si hay una grabaciÃ³n activa.

## [0.2.13] - 2026-11-18

### AÃ±adido
* **Strava:** conexiÃ³n OAuth desde herramientas sociales, almacenamiento cifrado de credenciales en PocketBase y subida de salidas grabadas como GPX.
* **Rutas comunitarias de Galicia:** importaciÃ³n automÃ¡tica desde carpetas del servidor, incluyendo subcarpetas; se amplÃ­a la lectura de tracks y archivos GPX grandes.
* **Inicio:** vista de la Ãºltima ruta sobre terreno satÃ©lite con relieve 3D.

### Cambiado
* **Rutas:** las fichas se adaptan al ancho de la pantalla mÃ³vil.
* **ImportaciÃ³n:** el escaneo de rutas de Galicia se ejecuta desde una tarea programada y muestra diagnÃ³sticos en el registro.

### Corregido
* **Strava:** se valida correctamente la ausencia de la clave de cifrado y se escapa el mensaje del callback antes de mostrarlo en HTML.

## [0.2.9] - 2026-11-17

### Cambiado
* **Repositorio:** se actualizan el enlace de soporte de la app y la documentaciÃ³n a `emiliopousada-svg/senda-mtb`.

## [0.2.8] - 2026-11-17

### Cambiado
* **Icono de la app:** se adopta el emblema de montaÃ±a, sendero y rueda en Android, la PWA y el acceso de la barra lateral. Se aÃ±ade una variante con margen seguro para mÃ¡scaras adaptables y se renueva la cachÃ© web.

## [0.2.7] - 2026-11-17

### Cambiado
* **Consumo y sincronizaciÃ³n:** las ubicaciones de grupo se consultan cuando se abre el mapa o la comunidad; los puntos compartidos se sondean periÃ³dicamente solo con el mapa visible y se elimina el refresco global de Seguridad.
* **GPS:** tras descartar un salto imposible se reinicia el punto de referencia para recuperar una velocidad vÃ¡lida en la siguiente lectura.

## [0.2.6] - 2026-11-17

### AÃ±adido
* **Calendario:** vista mensual y creaciÃ³n local de eventos para rutas, quedadas y mantenimiento.
* **Perfil deportivo:** actividad histÃ³rica, bicicleta del Garaje, logros verificables, datos de rendimiento y localidad guardada en el dispositivo.
* **Centro de control:** espacio Social para futuras integraciones y acceso unificado a grabaciÃ³n, sensores, cartografÃ­a, mapas sin conexiÃ³n y ajustes.

### Cambiado
* **Seguridad:** los contactos se gestionan desde un formulario plegable y el primero guardado queda preseleccionado para preparar el SOS; la ubicaciÃ³n en directo se configura en Ajustes varios.
* **NavegaciÃ³n y comunidad:** se ajusta el carrusel entre pantallas y se muestran avatares con nombre para compaÃ±eros conectados.

## [0.2.5] - 2026-11-17

### AÃ±adido
* **Cockpit:** el velocÃ­metro cambia de color segÃºn la velocidad (azul, verde, amarillo, naranja y rojo), con transiciones suaves; los iconos de pulso, cadencia y potencia se iluminan al conectar sus sensores.
* **CompaÃ±eros cerca:** avatares con nombre; al pulsar uno, el mapa centra y abre la posiciÃ³n de ese compaÃ±ero.

### Cambiado
* **Cockpit:** encabezado rediseÃ±ado, estado de grabaciÃ³n visible en verde y controles de Inicio alineados con los indicadores.
* **Mapa:** panel de mÃ©tricas y perfil de altitud en directo mÃ¡s compactos; la atribuciÃ³n cartogrÃ¡fica permanece visible.
* **NavegaciÃ³n:** Inicio aparece primero al abrir la app y el orden del carrusel sigue el menÃº inferior.

## [0.2.4] - 2026-11-17

### AÃ±adido
* **Garaje:** en MÃ¡s herramientas, con la foto de tu bici arriba y su nombre. Registra revisiones y mantenimiento (revisiÃ³n general, cadena, frenos, neumÃ¡ticos, suspensiÃ³n, transmisiÃ³n, lÃ­quido tubeless, lavado y engrase u otro) con fecha, coste y notas. Cuenta los kilÃ³metros desde la Ãºltima revisiÃ³n general con las salidas grabadas, avisa cuando toca segÃºn el intervalo que elijas (1000 km por defecto) y muestra los kilÃ³metros desde el Ãºltimo cambio de cada pieza. Los datos se guardan en el mÃ³vil.
* **Relieve 3D en "Tu mapa":** la pantalla de inicio muestra la Ãºltima ruta como un relieve en 3D que se puede girar; si la ruta no tiene altitud, se mantiene el trazado en 2D.
* Pruebas `tests/garage.test.js`, `tests/route-relief.test.js`, `tests/status-bar.test.js` y `tests/dashboard-greeting.test.js`.

### Cambiado
* **Barra de estado:** una franja negra bajo la barra del telÃ©fono deja siempre visibles la hora, la cobertura y la baterÃ­a. El mapa y las pÃ¡ginas empiezan debajo, y en Android los iconos de la barra son siempre claros (SystemBars `DARK`).
* **CachÃ© sin conexiÃ³n:** el service worker incluye tambiÃ©n `recording-panel.js`, `cockpit.js`, `safety.js`, `route-relief.js`, `garage.js` y `tools.js`.
* **Cuenta:** el formulario de acceso funciona con Intro, evita envÃ­os dobles y tiene etiquetas y autocompletado.
* Se aÃ±ade el icono `icon-192.png` y `icon-512.png` pasa a medir 512 px.

### Eliminado
* **Senda AI:** se quitan la tarjeta y el panel de ejemplo de MÃ¡s herramientas.
* **Sitios de comida en el mapa:** ya no se pueden marcar. Los que ya estaban guardados se siguen viendo y se pueden borrar.

### Corregido
* **Saludo de inicio:** al arrancar la app ya no aparece el error Â«Cloud is not definedÂ». Mientras carga la sesiÃ³n, el saludo y la foto de perfil usan el apodo y la foto guardados. El error tambiÃ©n impedÃ­a activar el indicador de conexiÃ³n, que vuelve a funcionar.

## [0.2.3] - 2026-11-17

### AÃ±adido
* **ConfiguraciÃ³n por entorno:** `app/config.js` define los entornos `production`, `staging` y `development` (servidor PocketBase, uso de http local y modo depuraciÃ³n). `scripts/prepare-web.js` elige el entorno con `MTB_APP_ENV` y, opcionalmente, el servidor con `MTB_CLOUD_SERVER`; por defecto compila para producciÃ³n. Ver la secciÃ³n Entornos del README.
* La compilaciÃ³n rechaza entornos desconocidos, URLs no vÃ¡lidas y releases (`vX.Y.Z`) que no sean de producciÃ³n.
* Ajustes muestra el entorno junto a la versiÃ³n cuando no es producciÃ³n.
* Pruebas `tests/app-config.test.js`.
* **Sensores Bluetooth registrados:** pulsÃ³metro, cadencia, potenciÃ³metro y velocÃ­metro recuerdan el Ãºltimo dispositivo conectado. Mientras estÃ©n activados se conectan solos al abrir la app, al volver a ella, al empezar a grabar y tras perder la conexiÃ³n (reintentos cada 5-30 s, sin abrir el selector ni gastar baterÃ­a con la app en segundo plano sin grabar). Ajustes > Sensores muestra los registrados con la opciÃ³n Olvidar para elegir otro. El pulsÃ³metro guardado por versiones anteriores se conserva.
* Pruebas `tests/sensors.test.js`.

### Cambiado
* **Mapa: panel inferior Ãºnico.** Las mÃ©tricas (km/h, distancia, desnivel, pulso, tiempo en movimientoâ€¦) pasan de la parte superior a un panel abajo, encima de la navegaciÃ³n, que incluye tambiÃ©n Comenzar/Pausar ruta, Dejar de seguir ruta y Finalizar. En horizontal, mÃ©tricas y botones van en una sola fila.
* Hasta 5 mÃ©tricas se muestran en una fila; con mÃ¡s, en dos filas equilibradas.
* Los grÃ¡ficos de desnivel (perfil de la ruta seguida y perfil en directo) van justo encima del panel; los botones laterales y el zoom quedan arriba. La atribuciÃ³n del mapa se coloca siempre encima de todo lo apilado abajo.
* **Contactos de emergencia en la cuenta:** se guardan en tus preferencias privadas de PocketBase y se recuperan al iniciar sesiÃ³n en otro mÃ³vil. Los que ya tenÃ­as en el mÃ³vil se suben la primera vez; al cambiar de cuenta no se heredan los de otro usuario.
* El interruptor "Compartir ubicaciÃ³n en directo con mi grupo" pasa a la tarjeta "Durante la salida".
* **Grabar exige cuenta:** para comenzar una ruta hay que tener la sesiÃ³n iniciada y el apodo elegido; si falta, se ofrece ir directamente a Ajustes > Cuenta.
* En horizontal las columnas de iconos se compactan para no quedar bajo la barra de navegaciÃ³n.

### Eliminado
* **Aviso de salida (Seguridad):** se quitan la duraciÃ³n prevista, el margen de retraso, el temporizador, el aviso local programado y la casilla de detecciÃ³n de caÃ­das (no disponible). Una protecciÃ³n pendiente de versiones anteriores se cancela sola.
* **Botones de seguridad y SOS del mapa:** ya no aparecen al grabar. La seguridad de ruta sigue disponible en Herramientas.
* **Tiempo total en el mapa:** ya no se muestra ni se puede elegir en las mÃ©tricas del mapa (las preferencias guardadas con Ã©l se limpian solas). El Cockpit y las estadÃ­sticas siguen mostrando el tiempo total.

### Corregido
* **Rutas duplicadas en la comunidad:** una ruta ya publicada no se puede volver a publicar; la app actualiza la publicaciÃ³n existente y el hook `community_routes.pb.js` rechaza duplicados del mismo autor (mismo trazado, o misma distancia y tiempo en movimiento).
* **Inicio en mÃ³vil:** la tarjeta de bienvenida quedaba detrÃ¡s de la barra de estado del telÃ©fono (hora, baterÃ­a, notch). Ahora deja libre la altura real de la barra en cada dispositivo, usando `env(safe-area-inset-top)` y la variable `--safe-area-inset-top` que inyecta Capacitor.

---

## [0.2.2] - 2026-11-17

### AÃ±adido
* **Comunidad operativa:** las pestaÃ±as DesafÃ­os, Logros y Actividad ya funcionan con datos del servidor.
  * **DesafÃ­os de grupo:** cualquier miembro crea retos de distancia, desnivel, salidas o tiempo con fecha de fin; se muestra el progreso de cada miembro. El creador o el administrador del grupo pueden borrarlos.
  * **Temporada activa:** clasificaciÃ³n de la temporada de cuatro semanas con barra de progreso y dÃ­as restantes.
  * **TÃ­tulos y palmarÃ©s:** campeÃ³n, King of the Mountain, Fastest Rider, Climbing Beast y Most Consistent, historial de las Ãºltimas 12 temporadas y medallero.
  * **Actividad del grupo:** salidas compartidas, rÃ©cords del grupo y desafÃ­os creados o completados.
  * **Ranking de segmentos:** la categorÃ­a de segmentos muestra cuÃ¡ntos segmentos lidera cada miembro.
* Hook `pb_hooks/group_league.pb.js` y migraciÃ³n `1794836000_create_group_challenges.js` (ver POCKETBASE.md).

### Cambiado
* **Nombre senda-mtb en Android:** nombre de la app bajo el icono y tÃ­tulo de la actividad (`strings.xml`), diÃ¡logo de salida (`MainActivity.java`), notificaciones de grabaciÃ³n en segundo plano, baterÃ­a, SOS y aviso de ruta, encabezado de estadÃ­sticas, aviso de actualizaciÃ³n, creador de los GPX exportados y comentario del service worker.
* **Nombre senda-mtb en Android:** nombre visible de la app y textos de los permisos de ubicaciÃ³n, ubicaciÃ³n en segundo plano y Bluetooth en los recursos nativos.

### Corregido
* El ranking de temporada salÃ­a siempre a cero porque `mtb_group_ranking_entries` no tenÃ­a fecha de creaciÃ³n; ahora se usa la fecha de la salida.
* Crear un grupo sin icono fallaba en el servidor ("request Content-Type isn't multipart/form-data").
* `app/community-hub.js` no estaba en la cachÃ© offline del service worker.
* `POCKETBASE.md` indicaba que las colecciones de temporadas y desafÃ­os seguÃ­an pendientes de despliegue; ya estÃ¡n en producciÃ³n.

### Eliminado
* MigraciÃ³n pendiente `PENDING_1794836000_create_competition_collections.js`, sustituida por la nueva.

---

## [0.2.1] - 2026-11-17

Primera release publicada de la serie 0.2. Incluye todos los cambios de 0.2.0; la compilaciÃ³n de la etiqueta `v0.2.0` fallÃ³ en las pruebas por la codificaciÃ³n rota de `index.html` y el BOM de `package.json`, ya corregidos.

---

## [0.2.0] - 2026-11-17

### Cambiado
* **Renombrado de la app:** `senda-brava` / `MTBPro` â†’ **`senda-mtb`** en todos los archivos del proyecto (HTML, JS, CSS, JSON, Markdown, workflows de CI/CD).
* **AI renombrada:** `Camboya AI` â†’ `Senda AI` en interfaz, documentaciÃ³n y casos de prueba.
* **Workflows de GitHub Actions actualizados:** `mtbpro-checks.yml` renombrado a `senda-mtb-checks.yml`; artefactos y tÃ­tulos de release actualizados al nuevo nombre.
* **Identificador de la app:** `com.emiliopousada.mtbcamboyapro` â†’ `com.emiliopousada.sendamtb` en `android/app/build.gradle` (`namespace` y `applicationId`), `capacitor.config.json`, `strings.xml` y paquete Java. Android la trata como una app nueva: no actualiza la instalada con el identificador anterior ni conserva sus datos locales.

### AÃ±adido
* **Banner de servidor caÃ­do:** Al arrancar, la app comprueba la disponibilidad del servidor PocketBase (`/api/health`) y muestra un aviso rojo persistente si no hay conexiÃ³n, con reintento automÃ¡tico cada 30 s.
* **Mensajes de error mejorados en grupos:** Cuando los hooks de PocketBase (`/api/mtb/groups/*`) no estÃ¡n cargados (error 404), se muestra un mensaje claro pidiendo reiniciar PocketBase con `pb_hooks/` activos.
* **MigraciÃ³n esqueleto para retos/temporadas:** `pb_migrations/PENDING_1794836000_create_competition_collections.js` â€” colecciones `mtb_group_competitions`, `mtb_group_competition_entries`, `mtb_group_seasons` y `mtb_group_season_awards` listas para activar cuando el mÃ³dulo estÃ© implementado.

### Corregido
* **CodificaciÃ³n de `index.html`:** el renombrado guardÃ³ el archivo con doble codificaciÃ³n (textos como `Ã‚Â¡Hola`, `prÃƒÂ³xima` e iconos rotos); se restaura UTF-8 correcto.
* **Logo del menÃº lateral:** muestra `senda-mtb` en lugar de `senda-brava`.
* **Avatar en Inicio:** pasa a la esquina superior derecha de la tarjeta principal y crece de 64 a 84 px en mÃ³vil y de 68 a 96 px en pantallas grandes.
* **CI con la suite completa:** `senda-mtb checks` ejecuta `npm test` en cada push y PR, incluida la prueba de consistencia de versiÃ³n.
* **VersiÃ³n unificada en 0.2.0:** README, `app/config.js` y `package-lock.json` coinciden con `package.json`; se elimina el BOM de `package.json` que hacÃ­a fallar la prueba de consistencia de versiÃ³n.
* **SincronizaciÃ³n de preferencias:** El error cuando falta la colecciÃ³n `mtb_user_preferences` ya muestra un toast especÃ­fico en lugar de fallar silenciosamente.
* **Hooks de grupos:** Crear grupo, unirse, renovar cÃ³digo y eliminar grupo muestran mensajes de error claros y accionables ante cualquier fallo de red o de hooks del servidor.

---

## [0.1.0] - 2026-11-16

### AÃ±adido
* **Aislamiento Total de Proyecto:**
  * CreaciÃ³n del scaffold independiente para senda-mtb bajo el paquete Android `com.emiliopousada.sendamtb`.
  * Base de datos local aislada en IndexedDB (`mtb_camboya_pro_db`, esquema v2) y claves de almacenamiento con prefijo exclusivo `mtb_pro_*`.
  * ConfiguraciÃ³n de backend dedicada en `https://mtbpro.ddns.net` con hooks de PocketBase en `pb_hooks/`.
* **Identidad Visual Premium:**
  * Paleta oficial de colores: Fondo Negro grafito (`#101318`), Panel oscuro (`#202630`), Naranja deportivo (`#FF7417`) y Azul elÃ©ctrico (`#00B8FF`).
* **CanalizaciÃ³n de Build y Empaquetado:**
  * Script `scripts/prepare-web.js` para generaciÃ³n de `www/` con dependencias 100% locales (Leaflet, Leaflet-Rotate, Chart.js) para funcionamiento offline sin depender de CDNs externas.
  * CompilaciÃ³n con **esbuild** de mÃ³dulos ES (`src/ble.js`, `src/fit-parser.mjs`, `src/native-app.mjs`) a formato IIFE autÃ³nomo.
* **Motor MatemÃ¡tico y EstadÃ­stico (`app/statistics-engine.js`):**
  * CÃ¡lculo geodÃ©sico de distancias con la fÃ³rmula de Haversine.
  * Algoritmos de filtrado de ruido GPS (> 90 km/h) y suavizado altimÃ©trico con umbral mÃ­nimo de 3 metros.
  * CÃ¡lculo de VAM (Velocidad Ascensional Media en m/h) y clasificaciÃ³n automÃ¡tica de subidas y descensos.
  * DistribuciÃ³n del tiempo en 5 zonas de frecuencia cardÃ­aca y 7 zonas de potencia Coggan.
* **Parser Binario de Ficheros FIT (`src/fit-parser.mjs`):**
  * Soporte de importaciÃ³n de salidas grabadas con ciclocomputadores Garmin, Wahoo y Bryton.
* **TelemetrÃ­a Bluetooth Low Energy (`src/ble.js` y `app/sensors.js`):**
  * Soporte nativo multiplexado en Android/Capacitor para PulsÃ³metro (HRM `0x180D`), Sensores de Cadencia y Velocidad (CSC `0x1816`) y PotenciÃ³metros (Cycling Power `0x1818`).
* **GrabaciÃ³n GPS, Background y Resiliencia de Ciclo de Vida (Fase 2):**
  * Servicio en primer plano (*Foreground Service*) de tipo `location` en Android mediante `@capacitor-community/background-geolocation` para grabaciÃ³n continua con pantalla apagada.
  * Persistencia inmediata de borrador en IndexedDB en eventos `visibilitychange: hidden` y `pagehide` para evitar pÃ©rdida de datos ante cierres forzados por el sistema operativo o falta de baterÃ­a.
  * ReconstrucciÃ³n limpia de tramos de ruta (`buildSegments`) y marcado de salto (`resumeBreak`) al recuperar grabaciones interrumpidas sin dibujar lÃ­neas artificiales a travÃ©s del vacÃ­o.
  * Filtrado geodÃ©sico de precisiÃ³n GPS (`MAX_ACC_M = 30`), descarte de rebotes en parada (`MIN_STEP_M = 4`) y rechazo de velocidades imposibles (`MAX_SPEED_MS = 25`).
  * Filtrado baromÃ©trico y de altitud vertical (`isUsableAltitude`) con descarte de variaciones verticales anÃ³malas (> 5 m/s).
* **ConsolidaciÃ³n de Mapas Offline y Control de Cuotas (Fase 3):**
  * CatÃ¡logo unificado de 18 regiones con coordenadas geogrÃ¡ficas verificadas en `REGION_BOUNDS` (todas las CC.AA. de EspaÃ±a, Baleares, Canarias y Portugal continental).
  * FunciÃ³n de estimaciÃ³n previa de teselas y tamaÃ±o (`estimateRegionTileCount`) con aviso en la interfaz en tiempo real antes de descargar.
  * ProtecciÃ³n proactiva contra desbordamiento de cuota: bloqueo preventivo del botÃ³n de descarga si una combinaciÃ³n regiÃ³n/zoom supera las 25.000 teselas (`MAX_TILES_PER_DOWNLOAD`).
  * AplicaciÃ³n estricta de las polÃ­ticas de uso de proveedores (`ONLINE_TILE_OFFLINE_CACHE_ENABLED = false` para salvaguardar las directrices de la OpenStreetMap Foundation).
  * Control transaccional atÃ³mico de presupuesto en IndexedDB (256 MiB mÃ¡ximos con reserva de 128 MiB para el dispositivo).
* **Suite de Pruebas Automatizadas:**
  * 50 tests unitarios integrados con `node --test` verificando ciclo de vida GPS, telemetrÃ­a, mapas offline, importaciÃ³n de archivos, resistencia a cierres en IndexedDB y cachÃ© del Service Worker.
* **DocumentaciÃ³n Maestra del Proyecto:**
  * `PRODUCT_SPEC.md`: EspecificaciÃ³n funcional completa, pantallas y pilares del producto.
  * `ARCHITECTURE.md`: Capas del sistema, flujos unidireccionales y mÃ³dulos de dominio.
  * `DATA_MODEL.md`: Esquemas de persistencia local en IndexedDB y colecciones remotas en PocketBase.
  * `MAP_PROVIDERS.md`: CatÃ¡logo de capas cartogrÃ¡ficas, atribuciones y polÃ­ticas de uso offline.
  * `SECURITY_AND_PRIVACY.md`: PolÃ­tica de seguridad, permisos de Android y Guardian Mode.
  * `TEST_PLAN.md`: Matriz de pruebas por fases del roadmap y criterios de aceptaciÃ³n.
  * `CHANGELOG.md`: Historial de versiones y cambios.
