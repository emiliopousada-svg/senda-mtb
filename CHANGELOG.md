# Changelog

Todas las novedades y cambios relevantes de **senda-mtb** se documentan en este archivo.
El formato se basa en [Keep a Changelog](https://keepachangelog.com/es-ES/1.0.0/) y este proyecto sigue [Semantic Versioning](https://semver.org/lang/es/).

---

## [0.2.154] - 2026-12-28

### Mejorado
- El objetivo semanal de Inicio se puede cambiar entre 5 y 1000 km y sincronizar con las preferencias de la cuenta.
- El Mapa indica cuando el dispositivo queda sin conexión; Rutas muestra las regiones con grafos offline instalados y dónde descargarlos.
- Comunidad ofrece un acceso directo a Mi grupo, y el retorno desde Cockpit abre el Mapa con los controles de actividad visibles.
- Se armonizan los rótulos de Estadísticas, Centro de control, planificador offline y mensajes SOS.
- Estadísticas comunica cuando el periodo seleccionado no contiene salidas.

### Documentación
- Se añade una revisión de pantallas con puntuaciones, correcciones aplicadas y pendientes de UX.

### Validación
- `npm test`: 1.354 pruebas aprobadas, 0 fallidas.
- `npm run test:browser`: smoke offline aprobado.
- `npm audit --audit-level=high`: 0 vulnerabilidades.
- `npm run prepare-web`: completado para producción.
- `npm run build`: la fase `npx cap sync` falló localmente en Node 26.15.1 al llamar a `os.userInfo()` (`uv_os_get_passwd: ENOMEM`). El workflow usa Node 22 y debe confirmar el build de release.
- La generación firmada y publicación del APK/AAB quedan a cargo del workflow de la etiqueta.
- No se ha realizado una prueba física Android ni validado hardware GPS/BLE.

## [0.2.153] - 2026-12-23

### Corregido
- BLE usa parsers compartidos entre la app y el núcleo para decodificar datos de sensores de forma coherente.
- El mapa inicial usa Santiago de Compostela como respaldo y solo restaura una ubicación guardada reciente y válida.
- Se incorpora `pb_public/.well-known/assetlinks.json` para el despliegue en la raíz pública de PocketBase; App Links sigue pendiente de despliegue y comprobación del certificado de Play.

### Validación
- `npm test`: 1.349 aprobadas, 0 fallidas.
- `npm run test:browser` y `npm run build`: completados correctamente.
- No se verificó el flujo de login con credenciales de una cuenta real ni se probó en dispositivo físico.
- La compilación firmada APK/AAB requiere los secretos Android del entorno de release; esta preparación local no los contiene.

## [0.2.152] - 2026-12-22

### Seguridad
- Se actualiza `@capacitor/cli` a 8.7.1 en el lockfile y se fija `plist` en 5.0.1 para eliminar las alertas altas del audit sin degradar Capacitor.

### Validación
- `npm audit --audit-level=high`: 0 vulnerabilidades.
- `npm test`: 1.342 aprobadas, 0 fallidas.
- `npm run test:browser` y `npm run build`: completados correctamente.
- No se ha generado APK/AAB firmado ni realizado prueba física BLE.

## [0.2.151] - 2026-12-22

### Corregido
- Las grabaciones iniciadas durante la restauración de sesión permanecen vinculadas al dispositivo en vez de asignarse al UID en caché.
- La reclamación incluye rutas activas y en papelera, pero excluye registros con cualquier vínculo remoto incompleto y advierte que la acción asigna todas las rutas elegibles en bloque.

### Documentación
- Se documentan la propiedad de rutas durante la restauración de sesión y las condiciones para reclamar datos locales.
- Se armoniza la documentación Play Store, el estado del borrado web y las instrucciones de migración PocketBase; se marcan informes históricos y se anonimizan identificadores de staging.

### Mejorado
- Los sensores BLE guardados se vuelven a intentar al iniciar o reanudar una grabación. Si falla la conexión GATT directa, la app escanea brevemente el servicio y solo conecta el identificador de dispositivo ya registrado.
- Las reconexiones automáticas comparten la inicialización BLE y preservan el reintento pendiente si una actividad comienza mientras hay una conexión en curso.

### Validación
- `npm test`: 1.342 aprobadas, 0 fallidas.
- `npm run test:browser` y `npm run build` completados correctamente.
- Pruebas JVM Android y `assembleDebug` completados correctamente con Gradle Wrapper 8.13.
- No se ha generado AAB firmado ni realizado prueba física BLE.

## [0.2.150] - 2026-12-20

### Mejorado
- El watchdog GPS permite hasta 120 segundos para recibir el primer fix antes de reconfigurar la solicitud y mantiene 45 segundos entre posiciones posteriores.
- Los diagnósticos GPS agregan la mejor precisión observada, sin incluir coordenadas.
- `android:aab` usa el Gradle Wrapper del proyecto, sin requerir Gradle instalado globalmente.

### Corregido
- Los callbacks GPS se asocian a la sesión que los creó, evitando que una respuesta tardía contamine la sesión siguiente o cambie su plazo de adquisición.

### Documentación
- Se documentan el umbral operativo «Aceptable», la diferencia entre el estado visible de GPS y un arranque frío GNSS, y los límites de verificación física.
- Se actualizan requisitos y pasos para compilar APK/AAB con el Gradle Wrapper.

### Validación
- `npm test`: 1.334 aprobadas, 0 fallidas.
- `npm audit --audit-level=high`: 0 vulnerabilidades.
- `npm run build` y `npm run test:browser`: completados correctamente.
- `node scripts/run-android-gradle.js :app:testDebugUnitTest assembleDebug`: `BUILD SUCCESSFUL`.
- No se realizó prueba física GPS ni se subió el AAB a Google Play Console.

## [0.2.149] - 2026-12-19

### Añadido
- El planificador muestra el perfil de elevación de las rutas calculadas con el grafo offline, consultando el DEM activo cuando hay conexión. Las cotas se conservan para mostrar el perfil también al seguir la ruta.

### Mejorado
- El enlace de Perfil abre la página pública de eliminación de cuenta en `www.senda-mtb.es`; los entornos de desarrollo y staging siguen usando sus propios servidores.
- El perfil de rutas planificadas limita los comandos SVG y conserva los extremos locales para evitar trazados excesivamente grandes.

### Documentación
- Se actualiza el estado del recurso web de eliminación y se documentan sus verificaciones pendientes de borrado real con cuenta QA.

### Validación
- `npm test` (1.334 aprobadas), `npm run build`, `npm run test:browser` y `gradlew :app:assembleDebug` completados correctamente; `git diff --check` sin errores.
- No se ejecutó una eliminación real de cuenta ni una prueba física del dispositivo.

## [0.2.148] - 2026-12-19

### Mejorado
- La auto-pausa automática conserva la reanudación, pero reduce GPS a fixes de alta precisión cada 5 segundos/distancia mínima de 5 m, libera el wake lock de CPU y baja el sondeo JS a 5 segundos.
- El perfil de elevación limita los nodos SVG al detalle visible por píxel y conserva los extremos locales de altura para rutas largas.
- Los borradores no vuelven a escribir chunks de sensores cuando sus muestras no han cambiado.

### Corregido
- El contador de posiciones GPS pendientes se mantiene transaccionalmente en SQLite, evitando contar toda la cola en cada fix; la migración v4 reconstruye el contador existente.

### Validación
- `npm test`: 1.329 pruebas aprobadas, 0 fallidas.
- `npm run test:browser`: smoke offline aprobado.
- `npm run build`: build web de producción y sincronización Capacitor completados.
- `:app:assembleDebug`: APK de depuración compilado correctamente; Kotlin y pruebas instrumentales compilan.
- No se ha medido el consumo real de batería ni se han realizado pruebas físicas de GPS.

## [0.2.147] - 2026-12-18

### Añadido
- El workflow manual de PocketBase staging puede ejecutar, bajo una opción explícita, un smoke de borrado de cuenta QA desechable y mostrar las verificaciones manuales pendientes.
- El smoke de borrado excluye las dos cuentas permanentes de staging, permite identificar la cuenta desechable mediante su apodo QA y solo usa grupos de observación activos marcados QA/test/staging.

### Corregido
- El respaldo IGN de un estilo online carga la tesela como imagen directa cuando falla el proveedor, evitando el `fetch` CORS que el navegador bloquea; esta ruta directa no guarda la tesela en caché offline.

## [0.2.146] - 2026-12-18

### Añadido
- En el primer inicio de Android se informa sobre los ajustes opcionales de batería para reducir el riesgo de interrupciones en segundo plano y se ofrece abrir los ajustes de SENDA MTB. La app no modifica esa opción automáticamente y no se garantiza continuidad.

### Mejorado
- Los controles del mapa distinguen visualmente el seguimiento GPS activo y la orientación según la ruta; ambos usan un estado cian accesible y un estado inactivo oscuro.
- Las acciones de grabación y seguimiento mantienen una jerarquía visual por función; «Finalizar» permanece visible pero deshabilitado sin actividad, y el acceso SOS conserva su énfasis.
- El enlace web para solicitar la eliminación de cuenta en Perfil se organiza en un bloque adaptable para evitar solapamientos en pantallas estrechas.

### Corregido
- Si Android no puede presentar el aviso de batería, no se marca como mostrado y puede volver a intentarse en el siguiente inicio.

### Validación
- `npm test`: 1.323 pruebas aprobadas.
- `npm run test:browser`: smoke offline aprobado.
- `npm audit --audit-level=high`: 0 vulnerabilidades.
- Build web de producción, sincronización Capacitor y `assembleDebug`: correctos.
- Android físico y continuidad con pantalla apagada/Doze siguen pendientes de validación.

## [0.2.145] - 2026-12-18

### Mejorado
- **GPS nativo:** las grabaciones continúan capturando y guardando posiciones en SQLite aunque el WebView deje de enviar heartbeats; se conserva el timeout para seguimiento sin grabación.
- **Diagnóstico GPS:** se registran resúmenes sin coordenadas de fixes recibidos/guardados, intervalos y errores de persistencia.

### Validación
- Suite JavaScript: 1.315 pruebas aprobadas; pruebas Android unitarias e instrumentadas y compilación debug aprobadas.
- La continuidad con modo avión y pantalla bloqueada sigue pendiente de prueba física en Xiaomi Redmi Note 14 Pro.

## [0.2.144] - 2026-12-18

### Mejorado
- **GPS nativo:** recuperación explícita de posiciones pendientes cuando se pierde el borrador local, conservando la cola si se pospone la recuperación.
- **Resiliencia GPS:** reintentos acotados ante bloqueos transitorios de SQLite y diagnóstico específico cuando se revoca el permiso de ubicación o se desactivan los servicios GPS.
- **Seguimiento de rutas:** se evita recalcular antes de alcanzar el trazado y mientras la grabación está pausada o inactiva.

### Corregido
- Se corrigen fixtures de pruebas de recálculo y se independiza la prueba de borrado de sensores que estaba anidada accidentalmente.
- La recuperación de una cola GPS huérfana guarda la fecha del primer punto antes de confirmar el lote y habilita la reconstrucción del tiempo de movimiento.
- Una nueva grabación reinicia el estado de alcance de la ruta seguida para no reutilizar el alcance de una actividad anterior.

### Validación
- Suite JavaScript, smoke offline de navegador, compilación Android debug, pruebas instrumentadas Android y CodeQL aprobados en CI.
- La validación física de GPS con pantalla apagada y recuperación en un dispositivo real sigue pendiente.


## [0.2.142] - 2026-12-17

### Añadido
- Expediente documental de Google Play en `docs/PLAY_STORE/`, con inventario funcional, checklist, pruebas, evidencias, seguridad, mapas/offline y lista de pendientes.
- Recuperación de contraseña de usuario con solicitud por correo, confirmación con token y soporte de enlaces Android.

### Mejorado
- La auditoría de mapas y grafos Valhalla distingue código comprobado de estimaciones, documenta descarga individual de los 92 archivos, SHA-256, reanudación, caché IGN y límites de concurrencia.
- La documentación de evidencias físicas incluye pasos, capturas, vídeos y datos que debe aportar el propietario.

### Corregido
- El consentimiento de ubicación se muestra antes de solicitar permisos GPS y declinarlo bloquea lecturas e inicio de grabación.
- Se añadió y vinculó desde Perfil el flujo web de eliminación de cuenta.

### Validación
- `npm test`: 1.246 pruebas aprobadas.
- `npm run test:browser`: smoke de navegador aprobado.
- `git diff --check`: sin errores.
- No se realizaron pruebas físicas ni se confirmó el servidor publicado en esta release.

## [0.2.141] - 2026-12-17

### Añadido
- El planificador offline permite marcar hasta tres puntos ordenados en rutas punto a punto; el último es el destino y la distancia se indica como aproximada.

### Mejorado
- Las rutas circulares prueban hasta seis órdenes de puntos, priorizan trazados con menos solapamiento y no generan el circuito si todas las alternativas superan el 5 % estimado; mantienen la salida y llegada en la ubicación GPS. La distancia es aproximada.
- El perfil refleja el estado de sincronización automática, los cambios pendientes y la falta de conexión; el botón queda para solicitar una sincronización manual.
- Al dejar de seguir una ruta offline, comunitaria o importada, desaparecen del mapa sus capas asociadas sin borrar otros trazados comunitarios.

### Corregido
- El service worker ya no sustituye una respuesta HTTP 5xx del grafo de rutas por una respuesta obsoleta en caché, y mantiene el fallback offline ante fallos reales de red.
- El retorno desde el panel de Seguridad del Centro de Control usa el desplazamiento compartido; se amplió la prueba de navegación con el panel de Puntos de interés.

### Validación
- `npm test`: 1.236 pruebas aprobadas; `npm run build` y `npm run test:browser` completados.
- `npm audit --audit-level=high`: 0 vulnerabilidades.

## [0.2.140] - 2026-12-16

### Corregido
- Las clasificaciones y mejores tiempos personales de segmentos muestran coincidencias calculadas desde rutas sincronizadas, etiquetadas claramente como no verificadas.
- El perfil mantiene alineados nombre, foto y kilometraje de la bicicleta principal, aunque el Garaje tenga seleccionada otra bicicleta; se corrigió el texto sobre kilometraje.
- Los comentarios comunitarios usan el apodo de la cuenta y las acciones comunitarias que lo requieren guían al usuario antes de enviar datos.

### Documentación y backend
- La migración `1797360001_allow_unverified_segment_effort_reads.js` permite leer tiempos de segmentos solo a cuentas autenticadas y en rutas publicadas; conserva cerrada la escritura directa y no modifica registros.
- El inventario del Garaje y el plan de pruebas de cadena reflejan el comportamiento actual.

### Validación
- `npm test`: 1.225 pruebas aprobadas; `npm run build` y `npm run test:browser` completados.
- La publicación de APK/AAB se ejecuta en GitHub Actions al publicar la etiqueta; la migración de PocketBase requiere despliegue y comprobación en staging antes de distribuir el cliente.

## [0.2.139] - 2026-12-16

### Mejorado
- Los controles del panel inferior de navegación se distribuyen en dos filas de dos botones, centrados y con mayor área táctil.
- Los sensores Bluetooth registrados se reconectan al iniciar una nueva actividad y los reintentos respetan el timeout GATT nativo.

### Corregido
- Al iniciar, se eliminan claves locales heredadas de avatares y ubicaciones pendientes que no identifican el servidor.
- Las reconexiones automáticas de sensores Bluetooth esperan el timeout nativo completo.

### Validación
- `npm test`: 1.217 pruebas aprobadas.
- `npm run build`: completado correctamente.
- `npm run test:browser`: completado correctamente.
- `npm audit --audit-level=high`: completado; 0 vulnerabilidades.

## [0.2.138] - 2026-12-16

### Añadido
- Descarga de POI regionales desde paquetes OSM publicados junto a los grafos Valhalla, con validación de manifiesto e integridad antes de sustituir datos locales.

### Corregido
- La inicialización de sensores BLE en Android 12+ ya no solicita ubicación para escanear dispositivos.
- Las ubicaciones pendientes se aíslan por servidor y usuario, también durante el borrado de una cuenta.
- Las ediciones y eliminaciones offline de contactos se conservan para sincronizarlas únicamente con su cuenta original.
- Las cachés de avatares se aíslan por servidor y usuario para evitar interferencias entre cuentas con el mismo UID.

### Validación
- `npm test`: 1.215 pruebas aprobadas; `npm run build` y `npm audit --audit-level=high` completados correctamente (0 vulnerabilidades).

## [0.2.137] - 2026-12-16

### Mejorado
- El planificador de rutas offline tiene un acceso más claro en Rutas realizadas y explica por separado los modos circular y punto a punto.
- La sincronización envía automáticamente los cambios encolados con conexión y sesión activa, y consulta cambios remotos cada dos minutos mientras la app está visible y conectada.

### Documentación
- Actualizados los documentos de producto, arquitectura, persistencia, mapas, GPS nativo y pruebas para reflejar la versión 0.2.136.
- Corregida la descripción del proxy Overpass y documentado el estado no operativo del dispatcher de Galicia en el NAS.

### Validación
- `npm test`: 1.191 pruebas aprobadas.
- `npm run build`, `npm run test:browser` y `npm audit --audit-level=high` completados correctamente; no se detectaron vulnerabilidades.

## [0.2.136] - 2026-12-15

### Añadido
- Descarga de puntos de interés de OpenStreetMap para mapas offline mediante un proxy Overpass con límites regionales.

### Mejorado
- Recuperación de grabaciones GPS interrumpidas y tratamiento coherente de tiempo y datos de sensores.
- Compatibilidad con datos locales históricos sin trazado GPS.
- Límites de consultas a servicios externos compartidos de forma atómica entre los runtimes de PocketBase.

### Corregido
- Las muestras BLE y los puntos GPS ya no duplican el tiempo de zonas ni el trabajo de potencia.
- Los máximos de potencia conservan las lecturas válidas aunque coincidan con cobertura GPS.
- La duración de las muestras de sensores no supera su intervalo real cuando el tiempo almacenado está redondeado.
- La ficha de ruta muestra la velocidad media calculada a partir de distancia y tiempo, no la media parcial del sensor.
- Los borradores locales sin trazado GPS se conservan hasta que el usuario confirme su eliminación.
- Las consultas Overpass con cuerpo malformado o sintaxis incompleta se rechazan antes de contactar al servicio.

### Validación
- `npm test`: 1.189 pruebas aprobadas; `npm run build`, `npm run test:browser` y `npm audit --audit-level=high` completados correctamente.

## [0.2.135] - 2026-12-15

### Validación
- `npm test`: 1.281 pruebas aprobadas; `npm run prepare-web` y `npm run test:browser` completados correctamente.
- Workflow firmado `Android signed APK and AAB`: compilación de APK/AAB release, auditoría npm y publicación de artefactos completados correctamente.
- Workflow `senda-mtb checks`: compilación web, smoke test offline y APK debug completados. Las pruebas instrumentadas no se ejecutaron por un fallo del emulador de GitHub Actions al desactivar animaciones (`settings...Broken pipe`, `adb exit 224`); no se atribuyó a una prueba concreta de la app.

## [0.2.134] - 2026-12-14

### Mejorado
- La descarga regional de mapas intenta instalar también el grafo de routing aunque la descarga de teselas sea parcial, salvo cancelación manual.

### Corregido
- Si falla la finalización de una descarga de mapas pausada, se conserva su estado de cancelación y no se inicia la descarga del grafo.

### Validación
- 1.276 pruebas JavaScript, smoke test offline del navegador, compilación web/Capacitor y `assembleDebug` completados correctamente.

## [0.2.133] - 2026-12-14

### Corregido
- El service worker ahora atiende las hojas de estilo con query de versión desde la caché offline y usa la copia precargada ante respuestas HTTP 5xx.
- El outbox propaga fallos al persistir el resultado de una sincronización; el reintento conserva la cola sin volver a ejecutar el trabajo completado.
- Los hooks de grupos distinguen errores internos (HTTP 500, registrados en servidor) de errores de entrada y autorización, en lugar de devolver fallos inesperados como HTTP 400.
- Android deriva `versionCode` de SemVer y reserva un desplazamiento de migración, evitando que reconstruir una etiqueta antigua produzca un código mayor que una versión posterior.
- Al restaurar una sesión al arrancar, también se reintenta la sincronización de puntos compartidos que antes podía ejecutarse antes de autenticar.
- El panel de routing sin conexión vuelve a consultar la caché al iniciar y muestra los grafos compatibles instalados.
- Los hooks de grupos responden con HTTP 400 ante cuerpos JSON inválidos, sin clasificar errores de petición como fallos internos.
- El outbox conserva el plazo de reintento más próximo si falla la persistencia final.
- El service worker devuelve la respuesta de red aunque falle su escritura opcional en caché.

### Pruebas
- `npm test`: 1.199 pruebas aprobadas.

## [0.2.132] - 2026-12-14

### Mejorado
- Las rutas outdoor reconstruyen el tiempo en movimiento/parada desde los timestamps y velocidades del track, recuperando los fixes procesados en ráfagas; intervalos mayores de 5 segundos siguen como desconocidos.
- Las pausas GPS nativas durante una grabación pausan y conservan el borrador, muestran una franja de estado y requieren reanudación explícita.
- El resumen al guardar informa el número y la duración de los huecos GPS, con causas conocidas conservadas en los metadatos de tiempo.

### Pruebas
- Añade pruebas de 60 fixes atrasados, intervalos GPS desconocidos, interrupción nativa y reanudación manual.

## [0.2.131] - 2026-12-13

### Corregido
- GPS nativo Android: reutiliza un único almacén SQLite por proceso y reduce las lecturas de estado y cola.
- Servicio GPS: inicia el modo foreground antes de procesar comandos, separa los avisos de error y añade una acción de detención en la notificación.
- Fiabilidad de grabación: limita las carreras de arranque/parada, reintenta bloqueos SQLite puntuales y evita dobles paradas o reanudaciones contradictorias.
- Ciclo de vida JavaScript: libera las transiciones de pausa en caso de error y reconcilia el estado nativo antes de continuar.

### Documentación y pruebas
- Documenta la migración SQLite v3, el heartbeat de 15 minutos, el timeout de reconfiguración y la acción de parada desde notificación.
- Amplía las pruebas instrumentadas de SQLite y las regresiones del puente GPS.
- Validación: `npm test` (1.175 pruebas aprobadas) y compilación de app/pruebas Android Kotlin aprobada. Las pruebas instrumentadas físicas esperan un dispositivo Android online.

## [0.2.130] - 2026-12-13

### Añadido
- Ubicación en directo: elección explícita por actividad, desactivada por defecto, con un único grupo destino desde el diálogo de inicio.

### Corregido
- Perfil de elevación: conecta visualmente las lecturas válidas cuando faltan altitudes, sin crear muestras ni cruzar tramos GPS distintos.
- Seguimiento de rutas: posiciona el perfil y el cursor según la distancia acumulada, no según el índice de los puntos, para evitar deformaciones cuando cambia la velocidad.
- Borrado de rutas: muestra y registra el motivo concreto si falla el movimiento a la papelera, en vez de ocultarlo con un aviso genérico.

### Documentación y pruebas
- Documenta el alcance por actividad de la ubicación compartida y el tratamiento visual de lecturas de altitud ausentes.
- Añade regresiones para la selección de grupo, el perfil con muestras ausentes y el eje de distancia del perfil de seguimiento.
- Validación: `npm test` (1.171 pruebas aprobadas), `npm run build` y `npm run test:browser`.

## [0.2.129] - 2026-12-13

### Corregido
- Cuentas: separa las rutas locales por servidor y usuario, mantiene las rutas sin cuenta solo en el dispositivo y oculta las rutas antiguas sin propietario hasta reclamarlas explícitamente.

### Pruebas
- Añade pruebas de aislamiento de rutas entre cuentas, ocultación de datos antiguos sin propietario y reclamación explícita.
- Suite completa: `npm test` (1.167 pruebas aprobadas).

## [0.2.128] - 2026-12-13

### Corregido
- Grabación GPS Android: confirma los eventos por lote solo después de persistir el checkpoint, reduciendo el tiempo de vaciado de colas pendientes.
- Borradores: añade puntos en fragmentos append-only para evitar reescribir repetidamente el bloque parcial; mantiene la recuperación de formatos anteriores.
- Finalización de rutas: informa del procesamiento GPS y muestra errores para permitir reintentar en lugar de dejar la acción sin respuesta.

### Pruebas
- Añade regresiones para el checkpoint por lote y la recuperación de borradores con fragmentos append-only.
- Suite completa: `npm test` (1.162 pruebas aprobadas).

## [0.2.127] - 2026-12-13

### Corregido
- GPS Android: mantiene la CPU activa durante grabación o navegación para que el servicio de ubicación y su watchdog sigan funcionando con la pantalla apagada; libera el wake lock al pausar o detener.
- Seguimiento de rutas: evita suprimir actualizaciones GPS por un umbral de desplazamiento de 6 m.
- Recuperación GPS: no intenta iniciar un servicio foreground de ubicación desde JavaScript cuando Android detuvo el servicio y la app está en segundo plano; conserva los puntos pendientes y reintenta al volver a primer plano.

### Pruebas
- Añade pruebas Android instrumentadas para el wake lock y la configuración GPS; CI ejecuta `connectedDebugAndroidTest` en emulador antes de fusionar.
- Añade una regresión para impedir reinicios del servicio GPS desde segundo plano.

## [0.2.126] - 2026-12-11

### Mejorado
- Planificador offline: en rutas punto a punto, el punto marcado en el mapa define el rumbo y la distancia objetivo se calcula desde la posición GPS de salida.
- Rutas circulares: fija la salida y llegada en la misma ubicación y compara variantes para reducir tramos repetidos.
- Perfil: espera a que se cargue el dominio del garaje antes de abrirlo.
- Grabación: informa de los fallos al limpiar el borrador después de guardar una actividad.

### Pruebas
- Añade regresiones para rumbo y distancia de rutas punto a punto, cierre de rutas circulares y reducción de solapamientos.
- Suite automatizada completa y sincronización Capacitor Android correctas.

## [0.2.125] - 2026-12-11

### Mejorado
- Android: comparte el proveedor GPS nativo entre grabación y seguimiento de rutas, con sesiones y modos independientes.
- Grabación: reactiva la pausa automática tras 20 segundos sin movimiento y la reanudación tras confirmar movimiento con señal GPS fresca.
- Pausa manual: mantiene la navegación activa cuando se sigue una ruta, sin añadir puntos a la grabación.

### Pruebas
- Amplía la cobertura de sesiones GPS nativas compartidas, recuperación durante pausa automática y selección de proveedor.
- Suite automatizada completa y sincronización Capacitor Android correctas.

## [0.2.124] - 2026-12-10

### Corregido
- Cierre Android: expone el puente nativo antes del bundle principal para que las APIs de Capacitor estén disponibles al inicializar la aplicación.

### Pruebas
- Añade una regresión para verificar el orden de carga y que el puente no se incluya dentro del bundle principal.

## [0.2.123] - 2026-12-10

### Corregido
- Cierre seguro de la aplicación: guarda el borrador antes de retirar la ubicación compartida y ofrece información y confirmación cuando falla la limpieza de recursos.
- GPS en segundo plano: evita iniciar el watcher cuando no hay grabación ni navegación que necesite ubicación.

### Pruebas
- Añade cobertura de regresión para el cierre seguro, los fallos de limpieza y el comportamiento del GPS en reposo.

## [0.2.122] - 2026-12-10

### Mejorado
- Imágenes principales: convierte los fondos de cabecera y el splash Android a WebP, reduciendo el tamaño de descarga y del paquete.
- Carga web: minifica bundles JavaScript y CSS y evita incluir en el paquete las fuentes JavaScript ya empaquetadas, conservando los archivos requeridos por el worker GPX.
- Inicio: elimina un render redundante del dashboard y reduce las consultas periódicas de salud del servidor de 30 a 120 segundos.

### Publicación
- Android: genera el APK firmado y el Android App Bundle (AAB) firmado como artefactos y los adjunta a la GitHub Release; la carga a Play Console sigue siendo manual.

## [0.2.121] - 2026-12-10

### Corregido
- Recuperación GPS en segundo plano: conserva el seguimiento de ubicación durante navegación giro a giro basada solo en ruta y recupera el watcher congelado sin bloquear la grabación.
- Restablecimiento de contraseña: vuelve al formulario de acceso después de confirmar la nueva contraseña.
- Sesiones offline: conserva una sesión local vigente cuando falla el auth-refresh por red o timeout, sin ejecutar sincronizaciones hasta validar de nuevo el token.
- Recuperación de cuenta: distingue timeout, red/certificado y almacenamiento seguro en los mensajes de autenticación.
- Registro OTP: explica claramente que la cuenta quedó creada cuando falla el envío inicial y mantiene disponible «Reenviar código».
- Rutas y sesiones: conserva el contexto de servidor y cuenta ante respuestas tardías o cambios concurrentes.

### Cambiado
- Producción: ignora servidores staging/antiguos guardados y usa siempre el servidor predeterminado compilado.
- Android debug: usa `com.emiliopousada.sendamtb.debug` y versión `-debug`, permitiendo coexistir con release.
- Android release: usa `proguard-android-optimize.txt` para optimización R8 adicional.
- Código crítico: `cloud.js` se empaqueta aislado con esbuild y conserva las APIs globales necesarias.
- Avatares: almacena caché y avatar pendiente en IndexedDB, dejando solo metadatos ligeros en `localStorage`.

### Seguridad y operación
- Android App Links: añade verificación HTTPS para `mtbpro.ddns.net` y publica `assetlinks.json` con la huella del certificado de release.
- PocketBase staging: amplía el smoke con solicitudes OTP y recuperación de contraseña, y documenta el checklist mensual de SMTP, SPF/DKIM/DMARC y rate limits.
- Cuenta: elimina referencias muertas al selector de servidor que ya no existe en la interfaz.

### Validación
- Pruebas automatizadas completas, build/sync de Capacitor, smoke browser offline y compilación release firmada con keystore temporal pasan.
- Las funciones nativas críticas quedan presentes en el mapping R8; la prueba física en dispositivo sigue pendiente.

## [0.2.120] - 2026-12-10

### Corregido
- Recuperación manual de rutas heredadas sin servidor de origen: solicita confirmación antes de desvincularlas y volver a subirlas como nuevas, sin borrar copias remotas desconocidas.
- Restauración de grupos: vuelve a retirar la posición compartida al restaurar una sesión sin grabación activa y reintenta la limpieza si falla.
- Migración de pulso máximo: conserva los valores heredados locales si falla la lectura o escritura de SecureStorage.

### Validación
- La batería completa de pruebas automatizadas pasa con los cambios de la release.

## [0.2.119] - 2026-12-09

### Añadido
- Verificación de las cuentas nuevas mediante un código OTP de seis cifras enviado por correo. La sesión y la sincronización comienzan solo después de que PocketBase confirme el correo como verificado.

### Cambiado
- El cierre de sesión normal afecta únicamente al dispositivo actual. Detener la compartición de grupo es una operación de mejor esfuerzo; los datos en PocketBase y las sesiones de otros dispositivos no se eliminan ni se revocan.

### Publicación
- Release Android firmada publicada en GitHub Releases como `senda-mtb-v0.2.119.apk`, tras superar las comprobaciones de CI y CodeQL.

## [0.2.118] - 2026-12-09

### Corregido
- Eliminado el limite artificial de 90 km/h en GPS y sensores Bluetooth; se mantienen los filtros de precision y los controles de discontinuidad de la grabacion.

## [0.2.117] - 2026-12-08

### Corregido
- Corregida la selección del destino en el planificador de rutas.


## [0.2.116] - 2026-12-08

### Corregido
* **Navegación giro a giro:** carga los auxiliares de geometría dentro del handler de PocketBase para respetar su ámbito aislado y evitar errores al calcular maniobras con Valhalla.

### Validación
* **Pruebas:** actualiza el entorno aislado de tests para cargar `navigation-utils.js`; pasan la batería completa, la compilación Android de depuración y CodeQL.
* **PocketBase:** hooks desplegados en producción y servidor reiniciado correctamente. Queda pendiente validar las instrucciones con una ruta GPX real desde la aplicación.

## [0.2.115] - 2026-12-08

### Corregido
* **Avatares privados:** descarga el avatar de la cuenta con el token de archivos de PocketBase, manteniendo protegido el campo `avatar`.
* **Desnivel MDT05:** ejecuta el proxy de elevación con sus constantes dentro del handler aislado y evita enviar lotes de una sola coordenada a Valhalla.

### Seguridad y privacidad
* **Avatares de grupo:** el endpoint expone explícitamente `publicAvatar` solo con consentimiento; la migración correctiva vuelve a proteger `avatar` y hacer público el campo consentido.

### Validación
* **Pruebas:** cubre handlers PocketBase aislados, descarga protegida y el límite de lotes con 1.501 muestras.

## [0.2.114] - 2026-12-07

### Mejorado
* **Desnivel de rutas:** calcula la corrección MDT05 primero a través del servicio Valhalla configurado en PocketBase y usa el MDT05 del IGN como alternativa si el servicio no está disponible o no cubre todo el trazado.
* **Proxy de elevación:** añade `/api/mtb/elevation/height` con validación de coordenadas, límites por solicitud, timeout, validación de cobertura y cuota por IP/trabajo.
* **Grabación:** inicia la corrección preferida después de guardar la actividad, sin bloquear el guardado ni alterar los puntos GPS.

### Validación
* **Pruebas:** cubre el proxy de PocketBase, los límites del resultado, el uso de Valhalla y el fallback a IGN.
* **CI:** pruebas completas, build Android de depuración y CodeQL pasaron para el cambio integrado en `main`.

## [0.2.113] - 2026-12-06

### Corregido
* **Pausa GPS:** impide que una pausa manual sin ruta seguida vuelva a iniciar el watcher de “Siguiendo tu ruta” y deja activos solo los modos necesarios mientras la grabación está activa o se mantiene una ruta seguida.
* **Velocidad derivada:** conserva hasta tres segundos la última velocidad derivada válida cuando nuevos fixes no superan el desplazamiento mínimo, evitando caídas intermitentes a cero sin velocidad nativa.
* **Posición conocida:** separa la ubicación utilizable para SOS de la precisión exigida por la grabación. Solo acepta para la posición conocida fixes con precisión declarada de hasta 500 m y conserva el último punto fiable; fixes peores no reemplazan la ubicación.
* **Rumbo:** exige precisión GPS válida antes de aplicar rumbo nativo o derivado y reutiliza la distancia de distancia compartida fuera del bundle global.
* **Ruido GPS:** aplica un paso dinámico mínimo basado en la precisión del fix, con un mínimo de 4 m, para reducir la incorporación de jitter mientras permanece detenido.
* **Desvío de ruta:** conserva los avisos y el chequeo de desvío al seguir una ruta aunque no exista una grabación activa.
* **Desnivel:** no reinicia el suavizado ni la referencia al recibir una altitud nula; el reinicio sigue reservado al cambio explícito de tramo.
* **Cálculo de velocidad:** reutiliza el valor derivado calculado para validar las muestras de velocidad enviadas al motor de grabación y añade la velocidad conservada a las pruebas.
* **Código muerto:** elimina el arranque residual del monitor de auto-pausa ya desactivado.

### Validación
* **Pruebas:** incorpora regresiones para pausa manual sin ruta, desvío durante seguimiento, continuidad de elevación y conservación breve de velocidad derivada.
* **Calidad:** incluye revisión CodeRabbit de los cambios pendientes y pruebas completas antes de publicar.

## [0.2.112] - 2026-12-06

### Corregido
* **Mapas offline:** busca teselas de respaldo en un solo lote de IndexedDB y propaga la cancelación a las descargas de grafos en curso.
* **Catálogo offline:** indica cuando el catálogo de grafos todavía no está publicado para el servidor configurado.

### Mejorado
* **Grafo offline independiente:** permite configurar una base URL separada mediante `MTB_GRAPH_SERVER`; por defecto conserva el PocketBase del entorno actual.

## [0.2.111] - 2026-12-06

### Añadido
* **Desnivel MDT05:** calcula de forma asíncrona el desnivel positivo y negativo de actividades exteriores guardadas con la cobertura MDT05 oficial del IGN a 5 m. Solo aplica el resultado con cobertura completa; conserva intactos el track GPS, las métricas originales y la compatibilidad con rutas antiguas.
* **Sincronización privada:** incluye `elevationCorrection` como metadata opcional del JSON de track format 2, sin cambios en el esquema ni en las métricas de PocketBase.

### Corregido
* **GPS en segundo plano:** detecta 45 segundos sin coordenadas válidas en una grabación exterior, invalida el watcher congelado e inicia la recuperación acotada existente. En primer plano conserva además el seguimiento web; la validación en dispositivos reales sigue pendiente.
* **Android:** habilita `android.useLegacyBridge` para evitar la interrupción de actualizaciones de ubicación en segundo plano documentada por el plugin.
* **Privacidad de estadísticas:** guarda la FC máxima personal en SecureStorage nativo y solo en memoria durante una sesión web; deja de sincronizarla en claro y depura valores heredados locales, pendientes y remotos.
* **Navegación offline:** permite servir `valhalla.json` además de `config.json`, nombres admitidos por los manifiestos del motor; evita respuestas 404 al instalar grafos.
* **Rutas comunitarias:** añade zonas privadas circulares locales para excluir partes del trazado y POI/fotos antes de publicar; los centros de las zonas no se envían al servidor.
* **Auditoría GPS, sensores y comunidad:** incorpora las correcciones contrastadas y conserva explícitamente las validaciones de campo y despliegue pendientes en [AUDIT-CONTRAST-2026-12-04.md](AUDIT-CONTRAST-2026-12-04.md).

## [0.2.110] - 2026-12-05

### Corregido
* **Zonas y calorías:** mantiene separadas las zonas medidas y estimadas y usa el trabajo mecánico fiable para calorías.
* **Sensores BLE:** expira pulso y potencia después de cinco segundos sin lecturas nuevas.
* **GPX/TCX:** preserva pulso, cadencia y potencia; rechaza coordenadas y altitudes fuera de rango.
* **Accesibilidad:** añade teclado a métricas ampliables, `aria-current` a navegación y objetivos táctiles mínimos de 44 px.
* **Mapas offline:** lee y guarda teselas en lotes, conserva las que caben ante cuota limitada, aísla fallos de lectura y evita anunciar progreso completo con teselas pendientes.

### Mejorado
* **Movimiento reducido:** aplica una política global CSS para animaciones y transiciones cuando el usuario lo solicita.
* **Sincronización de rutas:** extrae el guardado de rutas locales a `syncLocalRoutes()` para separar esa fase del flujo general de `syncRoutes()`.
* **Geometría:** `statistics-engine.js` y `community-route-geometry.js` reutilizan `geo-distance.js` para mantener una única fórmula de distancia en el cliente.
* **Auditoría:** incorpora el contraste documentado de los hallazgos verificables y separa claramente los pendientes de entorno real.

## [0.2.109] - 2026-12-05

### Corregido
* **Garaje:** vuelve a validar la cuenta y la flota local tras guardar la copia de un conflicto, evitando mezclar cuentas o sobrescribir ediciones concurrentes.
* **PocketBase:** mantiene el límite de snapshots dentro del handler para que siga disponible en el contexto aislado de cada petición.
* **Calorías:** excluye las pausas de la cobertura y el trabajo mecánico usados para estimar calorías con potencia medida.

## [0.2.108] - 2026-12-04

### Mejorado
* **Estadísticas:** calcula el trabajo mecánico a partir de intervalos válidos de potencia medida y lo usa para estimar calorías cuando cubre al menos el 80 % del tiempo en movimiento; conserva MET cuando faltan datos suficientes y mantiene el resultado aproximado.
* **Zonas de potencia:** muestra por separado las zonas medidas y estimadas, sin sumar ambas fuentes.

### Corregido
* **Garaje:** amplía el límite de snapshots a 10 MB y migra las colecciones ya existentes.
* **Identificadores:** usa aleatoriedad criptográfica en IDs de cliente y reservas de sincronización.

### Validación y despliegue
* **PocketBase:** aplica la migración `1796400002_increase_mtb_garage_snapshot_limit.js` junto con los hooks actualizados.

## [0.2.107] - 2026-12-04

### Añadido
* **Cuenta:** permite solicitar y completar la recuperación de contraseña mediante PocketBase.
* **Inicio y pruebas:** registra errores globales no capturados y añade una prueba headless que verifica el arranque offline sin errores del navegador.

### Mejorado
* **Sesiones web:** guarda token e identidad por pestaña en `sessionStorage` y migra los datos heredados de `localStorage`; las sesiones nativas siguen usando SecureStorage.
* **Documentación y CI:** documenta los módulos fuente y protege el orden crítico del bundle con pruebas automatizadas.

### Corregido
* **Cuenta:** usa el modal de la app para confirmar el borrado y conserva la sesión si no puede confirmar la revocación remota.
* **Privacidad:** aísla los metadatos de cuenta y el estado de sincronización por sesión, y limpia los valores anteriores al cerrar sesión.
* **Navegación:** elimina la actualización duplicada de posición del carrusel durante el arranque.

### Validación y despliegue
* **Web/PWA:** instala Chromium en CI para ejecutar el smoke offline. PocketBase necesita SMTP y una plantilla de recuperación dirigida al URL público de la app; consulta [POCKETBASE.md](POCKETBASE.md).

## [0.2.106] - 2026-12-04

### Mejorado
* **Grabación:** guarda de forma incremental los puntos, los POIs con fotos y las muestras de sensores de los borradores; evita volver a escribir los datos ya recuperados.
* **GPS:** añade puntos nuevos al trazado en curso y limita los redibujados al procesar tandas recuperadas. El temporizador deja de actualizar la interfaz mientras la app está oculta.

### Corregido
* **Grabación y sensores:** pausa la actividad mientras se confirma el final o se escribe el nombre de la ruta, y solo registra el pulso si la lectura tiene menos de cinco segundos.
* **Cockpit y perfil:** muestra correctamente el estado de conexión y abre el espacio de trabajo del garaje desde el perfil.
* **Comunidad:** limita los intentos fallidos de unión por código y rechaza JPEG con metadatos en los iconos de grupo; la validación compartida también protege las fotos de rutas comunitarias.
* **Navegación:** limita el trabajo total enviado a Valhalla además de las solicitudes por IP.

### Despliegue
* **PocketBase:** actualiza juntos los hooks indicados en [POCKETBASE.md](POCKETBASE.md), incluido `jpeg_metadata_utils.js`, y reinicia el servicio. No se añade ninguna migración; se requiere la tabla de cuotas de la migración `1794836015`. Mantén la configuración de proxy de confianza y los límites de tráfico externos.

## [0.2.105] - 2026-12-04

### Mejorado
* **Arquitectura y estado:** introduce el almacén reactivo de estado (`src/app-state.mjs`) y sustituye el `MutationObserver` del cockpit por suscripciones al store.
* **Sincronización:** añade un outbox único (`src/sync-outbox.mjs` y `app/sync-outbox.js`) con coalescencia por tipo/clave, prioridades, *backoff* exponencial y drenaje unificado en `cloud.js` para preferencias, rutas, garaje, avatar, grupos y POIs compartidos. El bootstrap fusiona operaciones tempranas con las ya persistidas, serializa escrituras y conserva cambios nuevos durante un handler en curso.
* **Garaje:** migra la flota activa, copias recientes y baselines por cuenta a IndexedDB (`kv`), manteniendo límites de tamaño y copias de conflicto.
* **Navegación y offline:** mejora el seguimiento de ruta y usa la caché de grafos de routing como respaldo ante respuestas 5xx del servidor.
* **Android:** habilita R8 (`minifyEnabled true`) en compilaciones `release`.

### Corregido
* **Sincronización:** migra IDs antiguos del outbox de forma transaccional, conserva trabajos aplazados o fallidos, exige éxito explícito de cada handler, persiste el lote antes de drenarlo y fusiona operaciones y reintentos entre pestañas; reserva cada operación atómicamente con expiración renovable, conserva tombstones de trabajos completados o sustituidos y reintenta automáticamente fallos transitorios de almacenamiento.
* **Fotos de bicicleta:** vincula los trabajos pendientes al servidor y UID de la cuenta; descarta señales antiguas con claves genéricas para evitar ejecutarlas con una identidad ambigua.
* **Cuenta y sensores:** vincula los avatares pendientes y sus trabajos de outbox al servidor y UID para evitar cruces entre servidores con IDs coincidentes, descarta señales antiguas de avatar sin propietario verificable, valida que la sesión no cambie durante el inicio de sesión ni mientras se prepara un avatar y publica al store reactivo las lecturas web del pulsómetro.

## [0.2.104] - 2026-12-04

### Mejorado
* **Grabación:** elimina la pausa automática en todas las actividades y conserva la pausa manual. Muestra los tiempos total, en movimiento, parado o en pausa y sin datos; sincroniza los contadores junto al track privado.
* **GPS:** separa saltos grandes tras periodos prolongados sin puntos guardados, sin inventar distancia ni recuperar el trazado omitido.
* **Inicio:** elimina el indicador duplicado del servidor; sigue disponible en el perfil.
* **Publicación:** desactiva temporalmente la fusión automática hasta configurar comprobaciones obligatorias en GitHub.

### Validación
* Los tiempos dependen de lecturas recientes de GPS o rueda; los intervalos sin señal y los huecos al recuperar borradores se muestran como tiempo sin datos. La pausa manual cuenta como parada o pausa, no como prueba de inmovilidad física.
* La continuidad del GPS en segundo plano y los tiempos con sensores reales requieren pruebas en un teléfono Android y con dispositivos Bluetooth.

## [0.2.103] - 2026-12-04

### Corregido
* **Privacidad:** protege los archivos de tracks existentes mediante una nueva migración de PocketBase y conserva las restricciones de borrado al revertir migraciones.
* **Sensores:** evita carreras al reconectar dispositivos Bluetooth y al compartir notificaciones entre sensores.
* **Android:** evita que la comprobación de ajustes de ubicación quede pendiente al pasar la actividad a segundo plano.
* **Migraciones y staging:** corrige la creación de la colección de importación en instalaciones nuevas, separa el servidor de producción del entorno de pruebas y evita incluir tokens en errores de red.

### Despliegue
* **PocketBase:** haz una copia de seguridad y aplica `1796400001_protect_existing_route_tracks.js`; reemplaza también las migraciones históricas corregidas para instalaciones nuevas y futuras reversiones. Consulta `POCKETBASE.md` y comprueba los permisos con cuentas de prueba. La migración se ha probado en PocketBase 0.40.6 aislado, no en el NAS.
* **Validación:** las carreras Bluetooth y el ciclo de vida Android se han comprobado con pruebas automatizadas y compilación, pero requieren pruebas con sensores y teléfono reales.

## [0.2.102] - 2026-12-03

### Añadido
* **Garaje:** varias bicicletas y mantenimiento sincronizado por cuenta, con detección de conflictos y avisos locales en Android.

### Mejorado
* **Privacidad y seguridad:** separa los kilómetros y rutas por cuenta y detecta cambios concurrentes en el garaje. Una actividad que deja de ser corta requiere confirmación adicional antes de descartarla.

### Despliegue
* **PocketBase:** instalar la migración `1796400000_create_mtb_garages.js` y el hook `garage.pb.js` antes de publicar el cliente; si se instalaron versiones previas durante las pruebas, sustituir ambos archivos por los definitivos y reiniciar el contenedor. Hacer copia de seguridad y comprobar dos cuentas. Las notificaciones requieren permiso y validación en un dispositivo Android.

## [0.2.101] - 2026-12-03

### Añadido
* **Puntos de interés:** nuevas categorías, aportaciones de usuarios, agrupación en el mapa y descarga regional de puntos de OpenStreetMap para uso offline.
* **Ubicación de grupo:** muestra si la posición se está compartiendo o está pendiente de enviarse.

### Mejorado
* **Perfil y navegación:** actualiza los totales del perfil y vuelve al inicio de cada pantalla al pulsar su acceso inferior.
* **Grabaciones y rutas:** diferencia los nombres de las salidas del mismo día; muestra cinco rutas recientes con acceso al listado completo y simplifica los filtros.
* **Conexión y cuenta:** muestra el estado real del servidor y permite cerrar la sesión localmente cuando no se puede revocar en el servidor.

### Corregido
* **Android:** corrige la apertura de la cámara al añadir fotografías a una ruta.
* **Exportación:** informa cuando una ruta no tiene tiempos válidos para TCX y permite compartir archivos aunque la carpeta temporal ya exista.

### Despliegue
* **PocketBase:** aplicar la migración `1796300000_expand_map_poi_types.js` o añadir sus tipos de POI a la colección existente.
* **POI offline:** configurar una instancia Overpass propia con HTTPS y CORS para descargar nuevos puntos de OpenStreetMap; consulta `MAP_PROVIDERS.md`. La versión se publica sin instancia configurada.
* **Validación:** comprobar la cámara en un dispositivo Android y la sincronización de las nuevas categorías contra PocketBase antes de dar por verificado su funcionamiento real.

## [0.2.100] - 2026-12-03

### Añadido
* **Rutas:** exportación TCX para rutas guardadas y realizadas.
* **Ubicación en directo:** permite elegir una frecuencia de publicación de 30 o 60 segundos.

### Mejorado
* **Cuenta y perfil:** simplifica el registro y reorganiza la sincronización, los datos personales y las medallas.
* **Sincronización:** permite recuperar manualmente rutas antiguas de origen remoto desconocido con confirmación.
* **Android:** habilita el bridge moderno de Capacitor con compatibilidad de respaldo.

## [0.2.99] - 2026-12-03

### Corregido
* **Ubicación en vivo:** limita la respuesta del grupo a miembros actuales y posiciones recientes, y restringe las lecturas directas de posiciones al propietario mediante migración.
* **Duelos comunitarios:** los tiempos derivados de GPX quedan como no verificados y no determinan un ganador automático.
* **Sincronización de rutas:** detecta cambios remotos concurrentes y conserva las ediciones locales ante conflictos.
* **Mapas offline:** reutiliza teselas guardadas de menor zoom y mantiene disponible el motor de routing tras actualizar el Service Worker.

### Despliegue
* **PocketBase:** aplicar la migración `1796240302_tighten_live_location_collection_access.js` para restringir la lectura directa de ubicaciones al propietario.

## [0.2.98] - 2026-12-02

### Corregido
* **Pruebas de sesión:** separa las pruebas anidadas de renovación para evitar cancelaciones en Linux y mantener la suite de CI fiable.

## [0.2.97] - 2026-12-02

### Añadido
* **Navegación giro a giro:** añade recálculo de rutas y soporte para grafos regionales offline con validación de integridad.
* **Competición comunitaria:** incorpora duelos entre miembros, rankings revisados y migraciones de PocketBase para las nuevas funciones.

### Mejorado
* **Seguridad de sesión:** acorta la duración de nuevos tokens y refuerza la renovación, el cierre y la revocación de sesiones.
* **Importación de rutas:** mejora la compatibilidad GPX/KML y mantiene la importación disponible sin conexión mediante Web Worker.
* **GPS y mapas offline:** endurece la recuperación del GPS, la descarga de grafos y la gestión de cancelaciones y almacenamiento.
* **Endpoints de navegación:** aplica un límite compartido de 20 solicitudes por IP cada 60 segundos.

### Despliegue
* **PocketBase:** aplicar las migraciones incluidas y actualizar los hooks para habilitar las funciones comunitarias y de navegación.

## [0.2.96] - 2026-12-02

### Añadido
* **Navegación giro a giro:** usa map matching de Valhalla para dar instrucciones de calles/senderos en línea, con respaldo geométrico local.

### Corregido
* **GPS en segundo plano:** reintenta de forma acotada recuperar el watcher tras un fallo y mantiene el GPS de primer plano mientras sea posible.
* **Grabación offline:** permite iniciar actividades locales sin iniciar sesión; el permiso GPS sigue siendo obligatorio para grabaciones con trazado.
* **Ubicación en directo:** renueva una vez la sesión ante errores 401/403 antes de detener los reintentos.
* **Importación GPX/KML:** mueve el parseo pesado a un Web Worker y evita búsquedas globales por cada punto.
* **Sensores BLE:** acorta a cuatro segundos el timeout de reconexión automática y declara que el escaneo no se usa para ubicación.
* **Calendario:** elimina eventos de ejemplo que podían parecer citas reales.
* **Documentación de seguridad:** corrige los plazos de retención y aclara que TLS depende de la configuración desplegada.
* **Build Android:** alinea el wrapper de Gradle 8.13 con AGP y el flujo de CI.
* **Arquitectura GPS:** encapsula el watcher nativo y sus reintentos en un servicio con estado privado y dependencias explícitas.

### Eliminado
* **Calendario:** se retira la función y su acceso desde el centro de control; los eventos locales existentes no se borran.

## [0.2.95] - 2026-12-02

### Corregido
* **GPS offline:** separa los tramos tras interrupciones de fixes fiables y usa actualizaciones nativas frecuentes durante la grabación para distinguirlas de la quietud.
* **Permisos GPS:** verifica y solicita ubicación precisa antes de iniciar una grabación; permite abrir los ajustes si se deniega.
* **Navegación:** descarta fixes imprecisos para progreso y avisos, y acelera el reemparejamiento en rutas largas mediante un índice espacial.
* **Mapas offline:** limita las descargas de teselas a 8 segundos y cancela las peticiones de capas que ya no están visibles.

## [0.2.94] - 2026-12-02

### Corregido
* **Mapas offline:** inicializa las estadísticas descargadas cuando se guarda manualmente una tesela sin metadatos previos.
* **Fotos de ruta:** deja que el plugin nativo gestione los permisos de almacenamiento en Android, evitando bloquear la copia a Documentos por `publicStorage`.
* **Android:** migra el botón Atrás al `OnBackPressedDispatcher` y libera comprobaciones JS que no responden.

## [0.2.93] - 2026-12-02

### Corregido
* **GPS en segundo plano:** cambia a seguimiento nativo cuando el watcher devuelve un ID válido, sin esperar al primer fix preciso; avisa con una notificación local si el seguimiento falla con la app oculta.
* **Borradores:** aísla los guardados asíncronos por sesión para que una escritura antigua no altere los contadores de puntos de una grabación nueva.

## [0.2.92] - 2026-12-02

### Corregido
* **Navegación GPS:** el seguimiento de rutas conserva el GPS en segundo plano al apagar la pantalla y se detiene al dejar de seguir una ruta sin grabar.
* **Pausa automática:** acepta fixes GPS válidos de hasta 30 m y los usa de forma coherente para pausar y reanudar grabaciones.

## [0.2.91] - 2026-12-01

### Mejorado
* **Perfil y estadísticas:** tarjetas de métricas más compactas, medallero destacado e indicadores del mapa con iconos SVG.
* **Panel del mapa:** pulsaciones y cadencia a ambos lados de la velocidad media; siguen visibles aunque el sensor no esté activo.

### Corregido
* **GPX:** el archivo se comparte como adjunto nativo y se informa al usuario al iniciar la exportación.
* **Dependencias:** actualiza `tar` transitivo de Capacitor CLI para resolver una vulnerabilidad alta detectada por `npm audit`.

## [0.2.90] - 2026-12-01

### Mejorado
* **Perfil:** medallas conseguidas justo debajo de las métricas históricas.
* **Estadísticas:** encabezado y controles más elevados para aprovechar mejor la imagen de fondo.

## [0.2.89] - 2026-12-01

### Añadido
* **Publicación comunitaria:** dificultad obligatoria y búsqueda mejorada de rutas.

### Mejorado
* **Perfil:** cabecera visual y tarjetas de distancia, desnivel y tiempo con ilustraciones individuales.
* **Inicio, Comunidad y Estadísticas:** fondos visuales en los encabezados.
* **Cuenta:** localidad integrada en los ajustes de cuenta y sincronización.

### Corregido
* **Rutas:** exportación GPX y acciones de rutas realizadas.
* **Grabación y sensores:** estabilidad del ciclo de grabación y menor frecuencia de actualizaciones visuales.
* **Dependencias:** actualizada `minimatch` para corregir vulnerabilidades de seguridad.

## [0.2.88] - 2026-12-01

### Corregido
* **Mapas de rutas:** actualizar el catálogo comunitario ya no desconecta las vistas previas de las rutas guardadas.
* **Inicio:** la vista previa de la última ruta se conserva si su ficha no puede abrirse por falta de trazado.

## [0.2.87] - 2026-12-01

### Mejorado
* **Arranque y rendimiento:** MapLibre y el parser FIT se cargan bajo demanda; las tarjetas de rutas limitan geometría y renderizado, y liberan mapas y URLs al salir.
* **Inicio:** Exploración conserva el mapa satélite sin el panel de relieve 3D y muestra la distancia recorrida; los indicadores semanales usan datos del periodo.
* **Comunidad:** los mapas diferidos de detalle y segmento se cancelan al cerrar el diálogo.

### Corregido
* **Mapas offline:** las teselas online esperan a que Leaflet registre la solicitud antes de comprobar si sigue activa.

## [0.2.86] - 2026-12-01

### Corregido
* **Arranque:** la inicialización de la app y los módulos que dependen de la nube, el perfil o los sensores esperan a que todo el bundle esté cargado, evitando errores de orden que dejaban la interfaz sin respuesta.

## [0.2.85] - 2026-12-01

### Corregido
* **Mapas de rutas comunitarias:** el clic del mapa ya no accede al selector de segmentos antes de que se cargue su módulo diferido.
* **Rutas en horizontal:** cabecera y pestañas compactas; el fondo se reencuadra y queda más espacio para desplazarse por la lista.

## [0.2.84] - 2026-12-01

### Corregido
* **Comunidad:** el núcleo ya puede inicializarse antes de cargar el módulo diferido de segmentos.
* **Mapas de rutas:** las vistas previas y la distancia desde la posición vuelven a usar la API compartida de geometría.
* **Pruebas de staging:** las comprobaciones de ubicaciones solicitan los campos que validan y el mock respeta la proyección `fields` de PocketBase.

## [0.2.83] - 2026-12-01

### Añadido
* **Comunidad:** módulo dedicado para geometría de rutas, separado de las responsabilidades de interfaz y sincronización.
* **Pruebas de staging:** verificaciones ampliadas de permisos entre cuentas, miembros, ubicaciones en vivo y archivos privados.

### Mejorado
* **Rendimiento:** carga diferida de dominios, cancelación/coalescencia de trabajos obsoletos y limpieza de recursos de rutas.
* **Marcas comunitarias:** las marcas antiguas no verificadas pueden recalcularse desde tracks privados, con validaciones adicionales para segmentos cortos.
* **Dependencias:** actualizadas `cross-spawn` y `glob`; `npm audit` ya no reporta vulnerabilidades.
* **Release Android:** la preparación de versiones se hace mediante PR para respetar la protección de `main`.

---

## [0.2.82] - 2026-11-30

### Mejorado
* **Tarjetas de rutas:** diseño unificado en Realizadas, Guardadas, Comunidad y Papelera, conservando las acciones de cada sección, abriendo el detalle al tocar la ficha y permitiendo editar la descripción junto al nombre y la actividad.
* **Rutas guardadas:** distancia, tiempo y desnivel alineados en tres métricas.
* **Página Rutas:** el encabezado adhesivo cubre hasta el borde superior para ocultar las fichas al desplazarse.

---

## [0.2.79] - 2026-11-29

### Mejorado
* **Perfil:** se elimina el bloque inferior de zonas de rendimiento.
* **Página Rutas:** nuevo encabezado con fondo panorámico, bloque fijo integrado, pestañas compactas y botones de acción alineados.
* **Tarjetas de rutas:** indicadores centrados con iconos, datos legibles y acciones visibles de publicación, edición, descripción, eliminación y grupo.
* **Botones de actividad:** las opciones dejan una sola selección activa y utilizan las ilustraciones proporcionadas.

---

## [0.2.78] - 2026-11-29

### Mejorado

---

## [0.2.77] - 2026-11-29

### Añadido

### Mejorado
* **Panel del mapa:** los indicadores de pulsaciones y cadencia vuelven a mostrarse tras actualizar las preferencias y siguen siendo configurables.
* **Controles del mapa:** iconos SVG modernos y coherentes para centrar, cambiar la capa y volver al cockpit.

---

## [0.2.76] - 2026-11-29

### Añadido

### Mejorado

---

## [0.2.74] - 2026-11-29

### Añadido
* **Centro de control:** configuración y orden de las métricas del resumen y del panel de grabación; el panel se adapta a los sensores activados y colorea las pulsaciones según la zona.
* **Rutas realizadas:** perfil de elevación, zonas de frecuencia cardíaca y potencia media estimada con aviso de fiabilidad.

### Mejorado
* **Sensores Bluetooth:** conexión inicial al abrir la app, reintentos durante la actividad y conexión mantenida durante las pausas; se desconectan al finalizar.
* **Potencia estimada:** se excluyen estimaciones con cobertura GPS/altitud insuficiente o valores incoherentes.

### Corregido
* **GPS:** se solicita activar la ubicación al iniciar cuando el teléfono la tiene desactivada.

---

## [0.2.73] - 2026-11-29

### Seguridad
* **Rutas comunitarias:** solo los superusuarios de PocketBase pueden eliminar rutas publicadas; la restricción también se aplica a instalaciones existentes mediante migración.

### Mejorado
* **Mapa horizontal:** la navegación inferior se oculta inicialmente y se revela temporalmente al tocar el mapa; el panel de indicadores queda más compacto, centrado y con botones separados.

### Corregido
* **Seguimiento de rutas:** se oculta el perfil de elevación cuando la ruta no tiene suficientes altitudes válidas.

---

## [0.2.72] - 2026-11-28

### Corregido
* **Grabación:** el selector de tipo de actividad queda centrado en la pantalla, también en orientación horizontal.

---

## [0.2.71] - 2026-11-28

### Corregido
* **Inicio Android:** se evita un cierre al finalizar la carga del WebView retirando el listener fuera de la iteración de Capacitor.
* **Splash Android:** el indicador de carga se anima sobre el aro de la ilustración, ocultando el aro estático y manteniendo su posición centrada en distintas proporciones de pantalla.

---

## [0.2.70] - 2026-11-28

### Mejorado
* **Inicio:** se usa una única pantalla de carga con la ilustración de Senda-MTB y su spinner integrado.
* **Mapa horizontal:** el panel inferior de grabación ocupa menos altura y los controles laterales secundarios quedan fuera del mapa.

---

## [0.2.66] - 2026-11-28

### Corregido
* **Garaje:** la subida de la foto evita la política CSP al convertir localmente el JPEG antes de sincronizarlo con PocketBase.

## [0.2.65] - 2026-11-28

### Añadido
* **Estadísticas:** potencia estimada desde GPS, pendiente y masa para rutas ciclistas sin muestras de potenciómetro; las zonas y el esfuerzo equivalente derivado se identifican como estimados.
* **Garaje:** sincronización privada de la foto de la bici con la cuenta.

### Mejorado
* **Sensores:** las muestras reales de potencia y frecuencia cardíaca prevalecen sobre cualquier estimación; el FTP provisional de 2,5 W/kg se puede sustituir por uno configurado.

## [0.2.60] - 2026-11-26

### Seguridad
* **Borrado de cuenta:** se limitan a cinco los intentos fallidos de contraseña por cuenta en una ventana de 15 minutos.

### Corregido
* **Ubicaciones en vivo:** la limpieza compara el campo `updated` con fechas normalizadas por SQLite.

## [0.2.59] - 2026-11-26

### Añadido
* **Rutas comunitarias:** perfil de elevación basado en las altitudes disponibles y búsqueda por comunidad autónoma o usuario.

### Mejorado
* **Rutas realizadas:** «Mis rutas» permite cambiar el nombre o tipo de actividad; los borrados pasan a una papelera local de 30 días con confirmación clara.
* **Rutas comunitarias:** el contador muestra el total publicado, la búsqueda limita sus resultados a 20 y las favoritas no se recortan por ese límite.
* **Rendimiento MTB:** seleccionar una actividad actualiza los indicadores, gráficos y métricas de sensores; estos bloques quedan dentro de la sección.
* **Sensores:** la velocidad prioriza el velocímetro Bluetooth y las lecturas caducan según su última muestra válida.

### Corregido
* **Perfil comunitario:** la simplificación conserva los cambios de elevación y maneja eficientemente tracks sin datos de altitud.
* **Estadísticas:** se elimina la comparación de rutas de la sección Evolución.

### Eliminado

## [0.2.57] - 2026-11-26

### Añadido
* **Actividades:** selector para MTB, senderismo, carretera, caballo y correr; recuerda la última actividad y clasifica las rutas para filtrarlas y sincronizarlas.

### Mejorado
* **Inicio:** indicadores semanales, métricas de la última ruta y selector de rendimiento semanal o mensual con un gráfico renovado.
* **Inicio:** se eliminan los accesos duplicados a rutas y la tarjeta de actividad reciente.

## [0.2.56] - 2026-11-26

### Seguridad
* **Sesiones PocketBase:** cerrar sesión revoca los tokens de todos los dispositivos de la cuenta.
* **Rutas comunitarias:** el servidor rechaza publicaciones anónimas y de cuentas no verificadas.
* **Borrado de cuenta:** los errores internos se registran en servidor y se responden sin detalles al cliente.

### Mejorado
* **Splash Android:** la ilustración de inicio se ajusta a la pantalla sin recortarse.
* **Grabación:** mantener pulsado un segundo permite iniciar, pausar, reanudar o finalizar la actividad.

## [0.2.55] - 2026-11-26

### Mejorado
* **Splash Android:** se muestra la ilustración de inicio mientras carga la primera página de la app.

## [0.2.54] - 2026-11-26

### Mejorado
* **Cierre seguro:** se coordinan el guardado del borrador, la parada de GPS y la retirada de la ubicación compartida antes de salir.
* **Ubicación en grupos:** se espera al envío pendiente antes de retirar la ubicación y se evita solapar publicaciones.
* **Inicio:** la vista de relieve conserva una alternativa mientras carga el mapa 3D.

### Documentación
* **Seguridad de sesiones web:** se documentan el almacenamiento del token en `localStorage`, los límites de las mitigaciones cliente y los requisitos de backend para cookies HttpOnly o revocación global.

### Seguridad
* **Cuenta:** se añade el borrado autenticado con contraseña de la cuenta y los datos sincronizados asociados. Las rutas y estadísticas locales se conservan; las cuentas que administran grupos deben transferir o eliminar esos grupos primero.

### Corregido
* **Sincronización de rutas:** una ruta que falta en una auditoría remota ya no se borra sin confirmación. Se puede exportar el lote a GPX y conservarlo 30 días en una papelera local, con opción de restaurar o eliminar definitivamente.

## [0.2.43] - 2026-11-24

### Documentación
* **Arquitectura y datos:** se alinean `ARCHITECTURE.md` y `DATA_MODEL.md` con los límites reales de la aplicación, los stores de IndexedDB y las colecciones de PocketBase.

## [0.2.42] - 2026-11-24

### Mejorado
* **Cockpit:** se amplían los indicadores de estado en móvil manteniendo la fila ordenada.

### Corregido
* **Estado de conexión:** Inicio refleja la conexión a internet; el Perfil comprueba PocketBase y se actualiza también al recibir respuestas de sincronización.

## [0.2.41] - 2026-11-24

### Seguridad
* **Rutas comunitarias:** se exige iniciar sesión para explorar, guardar o descargar rutas; PocketBase protege también los registros y datos relacionados.
* **Acceso a funciones:** se exige iniciar sesión para descargar mapas offline e importar tracks. Las copias comunitarias locales se ocultan al cerrar sesión y no se sincronizan sin una sesión activa.

## [0.2.40] - 2026-11-24

### Añadido
* **POI del mapa:** límite de 500 puntos por propietario, protegido también por un trigger atómico de PocketBase frente a creaciones concurrentes.

### Mejorado
* **Sincronización de rutas:** sincronización de tracks privados y sus metadatos, incluidos descripción, POI y fotos; se valida el tamaño de los tracks y se renuevan los tokens de descarga cuando hace falta.
* **Grabación:** los borradores se guardan en bloques y se validan al recuperar, mejorando la fiabilidad de recuperación y del guardado al salir.
* **Seguimiento y estabilidad:** mejoras en el control de pantalla activa, las estadísticas y el almacenamiento local.

## [0.2.37] - 2026-11-23

### Añadido
* **Inicio:** la tarjeta «Última salida» dibuja una miniatura del trazado real de la ruta.

### Cambiado
* **Mapa:** al plegar el panel inferior, las métricas de la salida permanecen visibles; se elimina el perfil de elevación en directo.
* **Cockpit:** se simplifica la pantalla, se integra el modo OLED en la fila de estado y el indicador GPS refleja la calidad de señal por color.

## [0.2.36] - 2026-11-23

### Cambiado
* **Grupos:** al revocar el acceso desde la sesión o detectar el cambio de membresía, la interfaz desconecta inmediatamente el estado del grupo y muestra el flujo para volver a unirse.
* **Grupos:** la desconexión se conserva aunque falle la recarga posterior del grupo.

## [0.2.34] - 2026-03-26

### Añadido
* **Comunidad · Segmentos MTB:** catálogo cercano con la ruta asociada, podio de tres tiempos y mejor marca personal.
* **Récords de segmentos:** detección automática en las salidas guardadas no importadas; solo se publica el apodo y el tiempo, y el récord histórico no puede empeorar.

### Cambiado
* **Mapa:** el indicador GPS distingue estados de señal y los indicadores de métricas amplían su visualización al pulsarlos.
* **Perfil:** los controles de servidor y sincronización se apilan para no tapar el apodo.

## [0.2.33] - 2026-11-22

### Añadido
* **Perfil:** avatar opcional durante el registro; si no se sube una foto, se usa el icono de senda-mtb.
* **Sincronización:** acceso manual desde el encabezado del perfil, con estado azul en reposo y naranja durante la sincronización.

### Cambiado
* **Perfil:** el editor de datos físicos deja de incluir la carga del avatar y se elimina el aviso de rutas locales sin sesión.
* **Rutas comunitarias:** se retiran la clasificación y la publicación de marcas en las fichas de rutas; las funciones de segmentos se conservan.

## [0.2.32] - 2026-11-22

### Cambiado
* **Mapa horizontal:** se oculta el perfil en directo, se alinean los tres botones al grabar y se ajustan el banner superior y los controles laterales.

## [0.2.31] - 2026-11-22

### Añadido
* **Desafíos del grupo:** al finalizar, los miembros que alcanzaron la meta reciben una medalla en el palmarés; el desafío queda archivado.

### Cambiado
* **Perfil:** la localidad se integra en «Cuenta y sincronización» y el editor abre esa sección cuando hace falta.
* **Desafíos del grupo:** las metas ahora van de 10 a 20.000.
* **Mapa:** los controles laterales y el panel inferior se compactan en horizontal; los indicadores se distribuyen a ambos lados de los botones centrados.

## [0.2.30] - 2026-11-22

### Cambiado
* **Perfil:** Cuenta y sincronización agrupa los datos de sesión y perfil; el indicador del servidor queda junto al avatar y la sección Social muestra iconos de muestra.
* **Mapa:** los controles laterales reaparecen al tocar el mapa después de ocultarse, sin un botón lateral.
* **Entrenamiento:** se elimina el acceso «Configurar en Stats» de la tarjeta de perfil.

## [0.2.29] - 2026-11-20

### Cambiado
* **Mapa:** Distancia pasa al banner superior y Cadencia se incorpora al panel inferior.
* **Centro de control:** el panel de grabación permite ordenar y mostrar u ocultar Cadencia; las preferencias anteriores migran al nuevo conjunto de métricas.

---

## [0.2.28] - 2026-11-20

### Añadido
* **Mapa:** banner de actividad en directo y panel inferior rediseñado con métricas, perfil de altitud y controles de grabación.
* **Seguimiento:** las rutas guardadas y comunitarias vuelven al mapa al seleccionarlas; las fotos de POI se cargan en segundo plano.
* **Rutas comunitarias:** el importador conserva las firmas de los ficheros en PocketBase para detectar cambios entre ejecuciones.

### Cambiado
* **Mapa:** al grabar sin seguir una ruta, el perfil de altitud aparece dentro del panel inferior y permanece visible al plegarlo. El panel y los controles laterales vuelven a plegarse 20 segundos después de desplegarlos durante una actividad.
* **Navegación:** las transiciones entre páginas usan un deslizamiento horizontal de 320 ms con desaceleración suave.
* **Sincronización de cuenta:** las subidas de avatar y las actualizaciones de datos físicos conservan los cambios locales recientes y permiten borrar esos datos del perfil.
* **Recursos web:** se añaden verificaciones de integridad a dependencias externas y se ajusta la caché del service worker.

---

## [0.2.27] - 2026-11-20

### Añadido
* **Perfil físico:** campo de altura sincronizado con PocketBase y guardado localmente para futuras estimaciones.

### Cambiado
* **Inicio:** las estadísticas se refrescan tras cargar las rutas locales y recuperar un borrador de grabación.
* **Perfil:** la sincronización actualiza los campos sin cambios locales y conserva ediciones y snapshots más recientes pendientes de subida.
* **Rutas comunitarias:** el importador de Galicia comprueba metadatos cada cinco minutos e importa solo ficheros nuevos o modificados.
* **Caché sin conexión:** cada versión del service worker usa una caché identificada por el hash del propio worker; el build falla si deja marcadores sin sustituir.

## [0.2.24] - 2026-11-19

### Añadido
* **Centro de control:** iconos de Facebook, Instagram y TikTok en Social, sin enlaces ni conexiones externas.

### Cambiado
* **Rutas comunitarias:** se retira el catálogo oficial de Galicia y se conserva el acceso a las rutas favoritas.
* **PocketBase:** la app recupera la configuración cuando el servidor guardado no es válido.

### Eliminado
* **Strava:** se retiran la integración, sus hooks y la dependencia del cliente. Se conserva la migración existente y los datos de PocketBase.

## [0.2.14] - 2026-11-18

### Cambiado
* **Inicio:** la cabecera del saludo se reorganiza: marca y estados de red/GPS arriba, avatar junto al saludo con un resumen de la última salida y accesos a Centro de control y Cockpit con el mismo ancho.
* **Navegación:** el botón Atrás Android cierra primero las ventanas abiertas del Centro de control y los diálogos antes de navegar hacia atrás.
* **Salida:** al volver a Inicio se pide confirmación antes de cerrar la app y se informa claramente si hay una grabación activa.

## [0.2.13] - 2026-11-18

### Añadido
* **Strava:** conexión OAuth desde herramientas sociales, almacenamiento cifrado de credenciales en PocketBase y subida de salidas grabadas como GPX.
* **Rutas comunitarias de Galicia:** importación automática desde carpetas del servidor, incluyendo subcarpetas; se amplía la lectura de tracks y archivos GPX grandes.
* **Inicio:** vista de la última ruta sobre terreno satélite con relieve 3D.

### Cambiado
* **Rutas:** las fichas se adaptan al ancho de la pantalla móvil.
* **Importación:** el escaneo de rutas de Galicia se ejecuta desde una tarea programada y muestra diagnósticos en el registro.

### Corregido
* **Strava:** se valida correctamente la ausencia de la clave de cifrado y se escapa el mensaje del callback antes de mostrarlo en HTML.

## [0.2.9] - 2026-11-17

### Cambiado
* **Repositorio:** se actualizan el enlace de soporte de la app y la documentación a `emiliopousada-svg/senda-mtb`.

## [0.2.8] - 2026-11-17

### Cambiado
* **Icono de la app:** se adopta el emblema de montaña, sendero y rueda en Android, la PWA y el acceso de la barra lateral. Se añade una variante con margen seguro para máscaras adaptables y se renueva la caché web.

## [0.2.7] - 2026-11-17

### Cambiado
* **Consumo y sincronización:** las ubicaciones de grupo se consultan cuando se abre el mapa o la comunidad; los puntos compartidos se sondean periódicamente solo con el mapa visible y se elimina el refresco global de Seguridad.
* **GPS:** tras descartar un salto imposible se reinicia el punto de referencia para recuperar una velocidad válida en la siguiente lectura.

## [0.2.6] - 2026-11-17

### Añadido
* **Calendario:** vista mensual y creación local de eventos para rutas, quedadas y mantenimiento.
* **Perfil deportivo:** actividad histórica, bicicleta del Garaje, logros verificables, datos de rendimiento y localidad guardada en el dispositivo.
* **Centro de control:** espacio Social para futuras integraciones y acceso unificado a grabación, sensores, cartografía, mapas sin conexión y ajustes.

### Cambiado
* **Seguridad:** los contactos se gestionan desde un formulario plegable y el primero guardado queda preseleccionado para preparar el SOS; la ubicación en directo se configura en Ajustes varios.
* **Navegación y comunidad:** se ajusta el carrusel entre pantallas y se muestran avatares con nombre para compañeros conectados.

## [0.2.5] - 2026-11-17

### Añadido
* **Cockpit:** el velocímetro cambia de color según la velocidad (azul, verde, amarillo, naranja y rojo), con transiciones suaves; los iconos de pulso, cadencia y potencia se iluminan al conectar sus sensores.
* **Compañeros cerca:** avatares con nombre; al pulsar uno, el mapa centra y abre la posición de ese compañero.

### Cambiado
* **Cockpit:** encabezado rediseñado, estado de grabación visible en verde y controles de Inicio alineados con los indicadores.
* **Mapa:** panel de métricas y perfil de altitud en directo más compactos; la atribución cartográfica permanece visible.
* **Navegación:** Inicio aparece primero al abrir la app y el orden del carrusel sigue el menú inferior.

## [0.2.4] - 2026-11-17

### Añadido
* **Garaje:** en Más herramientas, con la foto de tu bici arriba y su nombre. Registra revisiones y mantenimiento (revisión general, cadena, frenos, neumáticos, suspensión, transmisión, líquido tubeless, lavado y engrase u otro) con fecha, coste y notas. Cuenta los kilómetros desde la última revisión general con las salidas grabadas, avisa cuando toca según el intervalo que elijas (1000 km por defecto) y muestra los kilómetros desde el último cambio de cada pieza. Los datos se guardan en el móvil.
* **Relieve 3D en "Tu mapa":** la pantalla de inicio muestra la última ruta como un relieve en 3D que se puede girar; si la ruta no tiene altitud, se mantiene el trazado en 2D.
* Pruebas `tests/garage.test.js`, `tests/route-relief.test.js`, `tests/status-bar.test.js` y `tests/dashboard-greeting.test.js`.

### Cambiado
* **Barra de estado:** una franja negra bajo la barra del teléfono deja siempre visibles la hora, la cobertura y la batería. El mapa y las páginas empiezan debajo, y en Android los iconos de la barra son siempre claros (SystemBars `DARK`).
* **Caché sin conexión:** el service worker incluye también `recording-panel.js`, `cockpit.js`, `safety.js`, `route-relief.js`, `garage.js` y `tools.js`.
* **Cuenta:** el formulario de acceso funciona con Intro, evita envíos dobles y tiene etiquetas y autocompletado.
* Se añade el icono `icon-192.png` y `icon-512.png` pasa a medir 512 px.

### Eliminado
* **Senda AI:** se quitan la tarjeta y el panel de ejemplo de Más herramientas.
* **Sitios de comida en el mapa:** ya no se pueden marcar. Los que ya estaban guardados se siguen viendo y se pueden borrar.

### Corregido
* **Saludo de inicio:** al arrancar la app ya no aparece el error «Cloud is not defined». Mientras carga la sesión, el saludo y la foto de perfil usan el apodo y la foto guardados. El error también impedía activar el indicador de conexión, que vuelve a funcionar.

## [0.2.3] - 2026-11-17

### Añadido
* **Configuración por entorno:** `app/config.js` define los entornos `production`, `staging` y `development` (servidor PocketBase, uso de http local y modo depuración). `scripts/prepare-web.js` elige el entorno con `MTB_APP_ENV` y, opcionalmente, el servidor con `MTB_CLOUD_SERVER`; por defecto compila para producción. Ver la sección Entornos del README.
* La compilación rechaza entornos desconocidos, URLs no válidas y releases (`vX.Y.Z`) que no sean de producción.
* Ajustes muestra el entorno junto a la versión cuando no es producción.
* Pruebas `tests/app-config.test.js`.
* **Sensores Bluetooth registrados:** pulsómetro, cadencia, potenciómetro y velocímetro recuerdan el último dispositivo conectado. Mientras estén activados se conectan solos al abrir la app, al volver a ella, al empezar a grabar y tras perder la conexión (reintentos cada 5-30 s, sin abrir el selector ni gastar batería con la app en segundo plano sin grabar). Ajustes > Sensores muestra los registrados con la opción Olvidar para elegir otro. El pulsómetro guardado por versiones anteriores se conserva.
* Pruebas `tests/sensors.test.js`.

### Cambiado
* **Mapa: panel inferior único.** Las métricas (km/h, distancia, desnivel, pulso, tiempo en movimiento…) pasan de la parte superior a un panel abajo, encima de la navegación, que incluye también Comenzar/Pausar ruta, Dejar de seguir ruta y Finalizar. En horizontal, métricas y botones van en una sola fila.
* Hasta 5 métricas se muestran en una fila; con más, en dos filas equilibradas.
* Los gráficos de desnivel (perfil de la ruta seguida y perfil en directo) van justo encima del panel; los botones laterales y el zoom quedan arriba. La atribución del mapa se coloca siempre encima de todo lo apilado abajo.
* **Contactos de emergencia en la cuenta:** se guardan en tus preferencias privadas de PocketBase y se recuperan al iniciar sesión en otro móvil. Los que ya tenías en el móvil se suben la primera vez; al cambiar de cuenta no se heredan los de otro usuario.
* El interruptor "Compartir ubicación en directo con mi grupo" pasa a la tarjeta "Durante la salida".
* **Grabar exige cuenta:** para comenzar una ruta hay que tener la sesión iniciada y el apodo elegido; si falta, se ofrece ir directamente a Ajustes > Cuenta.
* En horizontal las columnas de iconos se compactan para no quedar bajo la barra de navegación.

### Eliminado
* **Aviso de salida (Seguridad):** se quitan la duración prevista, el margen de retraso, el temporizador, el aviso local programado y la casilla de detección de caídas (no disponible). Una protección pendiente de versiones anteriores se cancela sola.
* **Botones de seguridad y SOS del mapa:** ya no aparecen al grabar. La seguridad de ruta sigue disponible en Herramientas.
* **Tiempo total en el mapa:** ya no se muestra ni se puede elegir en las métricas del mapa (las preferencias guardadas con él se limpian solas). El Cockpit y las estadísticas siguen mostrando el tiempo total.

### Corregido
* **Rutas duplicadas en la comunidad:** una ruta ya publicada no se puede volver a publicar; la app actualiza la publicación existente y el hook `community_routes.pb.js` rechaza duplicados del mismo autor (mismo trazado, o misma distancia y tiempo en movimiento).
* **Inicio en móvil:** la tarjeta de bienvenida quedaba detrás de la barra de estado del teléfono (hora, batería, notch). Ahora deja libre la altura real de la barra en cada dispositivo, usando `env(safe-area-inset-top)` y la variable `--safe-area-inset-top` que inyecta Capacitor.

---

## [0.2.2] - 2026-11-17

### Añadido
* **Comunidad operativa:** las pestañas Desafíos, Logros y Actividad ya funcionan con datos del servidor.
  * **Desafíos de grupo:** cualquier miembro crea retos de distancia, desnivel, salidas o tiempo con fecha de fin; se muestra el progreso de cada miembro. El creador o el administrador del grupo pueden borrarlos.
  * **Temporada activa:** clasificación de la temporada de cuatro semanas con barra de progreso y días restantes.
  * **Títulos y palmarés:** campeón, King of the Mountain, Fastest Rider, Climbing Beast y Most Consistent, historial de las últimas 12 temporadas y medallero.
  * **Actividad del grupo:** salidas compartidas, récords del grupo y desafíos creados o completados.
  * **Ranking de segmentos:** la categoría de segmentos muestra cuántos segmentos lidera cada miembro.
* Hook `pb_hooks/group_league.pb.js` y migración `1794836000_create_group_challenges.js` (ver POCKETBASE.md).

### Cambiado
* **Nombre senda-mtb en Android:** nombre de la app bajo el icono y título de la actividad (`strings.xml`), diálogo de salida (`MainActivity.java`), notificaciones de grabación en segundo plano, batería, SOS y aviso de ruta, encabezado de estadísticas, aviso de actualización, creador de los GPX exportados y comentario del service worker.
* **Nombre senda-mtb en Android:** nombre visible de la app y textos de los permisos de ubicación, ubicación en segundo plano y Bluetooth en los recursos nativos.

### Corregido
* El ranking de temporada salía siempre a cero porque `mtb_group_ranking_entries` no tenía fecha de creación; ahora se usa la fecha de la salida.
* Crear un grupo sin icono fallaba en el servidor ("request Content-Type isn't multipart/form-data").
* `app/community-hub.js` no estaba en la caché offline del service worker.
* `POCKETBASE.md` indicaba que las colecciones de temporadas y desafíos seguían pendientes de despliegue; ya están en producción.

### Eliminado
* Migración pendiente `PENDING_1794836000_create_competition_collections.js`, sustituida por la nueva.

---

## [0.2.1] - 2026-11-17

Primera release publicada de la serie 0.2. Incluye todos los cambios de 0.2.0; la compilación de la etiqueta `v0.2.0` falló en las pruebas por la codificación rota de `index.html` y el BOM de `package.json`, ya corregidos.

---

## [0.2.0] - 2026-11-17

### Cambiado
* **Renombrado de la app:** `senda-brava` / `MTBPro` → **`senda-mtb`** en todos los archivos del proyecto (HTML, JS, CSS, JSON, Markdown, workflows de CI/CD).
* **AI renombrada:** `Camboya AI` → `Senda AI` en interfaz, documentación y casos de prueba.
* **Workflows de GitHub Actions actualizados:** `mtbpro-checks.yml` renombrado a `senda-mtb-checks.yml`; artefactos y títulos de release actualizados al nuevo nombre.
* **Identificador de la app:** `com.emiliopousada.mtbcamboyapro` → `com.emiliopousada.sendamtb` en `android/app/build.gradle` (`namespace` y `applicationId`), `capacitor.config.json`, `strings.xml` y paquete Java. Android la trata como una app nueva: no actualiza la instalada con el identificador anterior ni conserva sus datos locales.

### Añadido
* **Banner de servidor caído:** Al arrancar, la app comprueba la disponibilidad del servidor PocketBase (`/api/health`) y muestra un aviso rojo persistente si no hay conexión, con reintento automático cada 30 s.
* **Mensajes de error mejorados en grupos:** Cuando los hooks de PocketBase (`/api/mtb/groups/*`) no están cargados (error 404), se muestra un mensaje claro pidiendo reiniciar PocketBase con `pb_hooks/` activos.
* **Migración esqueleto para retos/temporadas:** `pb_migrations/PENDING_1794836000_create_competition_collections.js` — colecciones `mtb_group_competitions`, `mtb_group_competition_entries`, `mtb_group_seasons` y `mtb_group_season_awards` listas para activar cuando el módulo esté implementado.

### Corregido
* **Codificación de `index.html`:** el renombrado guardó el archivo con doble codificación (textos como `Â¡Hola`, `prÃ³xima` e iconos rotos); se restaura UTF-8 correcto.
* **Logo del menú lateral:** muestra `senda-mtb` en lugar de `senda-brava`.
* **Avatar en Inicio:** pasa a la esquina superior derecha de la tarjeta principal y crece de 64 a 84 px en móvil y de 68 a 96 px en pantallas grandes.
* **CI con la suite completa:** `senda-mtb checks` ejecuta `npm test` en cada push y PR, incluida la prueba de consistencia de versión.
* **Versión unificada en 0.2.0:** README, `app/config.js` y `package-lock.json` coinciden con `package.json`; se elimina el BOM de `package.json` que hacía fallar la prueba de consistencia de versión.
* **Sincronización de preferencias:** El error cuando falta la colección `mtb_user_preferences` ya muestra un toast específico en lugar de fallar silenciosamente.
* **Hooks de grupos:** Crear grupo, unirse, renovar código y eliminar grupo muestran mensajes de error claros y accionables ante cualquier fallo de red o de hooks del servidor.

---

## [0.1.0] - 2026-11-16

### Añadido
* **Aislamiento Total de Proyecto:**
  * Creación del scaffold independiente para senda-mtb bajo el paquete Android `com.emiliopousada.sendamtb`.
  * Base de datos local aislada en IndexedDB (`mtb_camboya_pro_db`, esquema v2) y claves de almacenamiento con prefijo exclusivo `mtb_pro_*`.
  * Configuración de backend dedicada en `https://mtbpro.ddns.net` con hooks de PocketBase en `pb_hooks/`.
* **Identidad Visual Premium:**
  * Paleta oficial de colores: Fondo Negro grafito (`#101318`), Panel oscuro (`#202630`), Naranja deportivo (`#FF7417`) y Azul eléctrico (`#00B8FF`).
* **Canalización de Build y Empaquetado:**
  * Script `scripts/prepare-web.js` para generación de `www/` con dependencias 100% locales (Leaflet, Leaflet-Rotate, Chart.js) para funcionamiento offline sin depender de CDNs externas.
  * Compilación con **esbuild** de módulos ES (`src/ble.js`, `src/fit-parser.mjs`, `src/native-app.mjs`) a formato IIFE autónomo.
* **Motor Matemático y Estadístico (`app/statistics-engine.js`):**
  * Cálculo geodésico de distancias con la fórmula de Haversine.
  * Algoritmos de filtrado de ruido GPS (> 90 km/h) y suavizado altimétrico con umbral mínimo de 3 metros.
  * Cálculo de VAM (Velocidad Ascensional Media en m/h) y clasificación automática de subidas y descensos.
  * Distribución del tiempo en 5 zonas de frecuencia cardíaca y 7 zonas de potencia Coggan.
* **Parser Binario de Ficheros FIT (`src/fit-parser.mjs`):**
  * Soporte de importación de salidas grabadas con ciclocomputadores Garmin, Wahoo y Bryton.
* **Telemetría Bluetooth Low Energy (`src/ble.js` y `app/sensors.js`):**
  * Soporte nativo multiplexado en Android/Capacitor para Pulsómetro (HRM `0x180D`), Sensores de Cadencia y Velocidad (CSC `0x1816`) y Potenciómetros (Cycling Power `0x1818`).
* **Grabación GPS, Background y Resiliencia de Ciclo de Vida (Fase 2):**
  * Servicio en primer plano (*Foreground Service*) de tipo `location` en Android mediante `@capacitor-community/background-geolocation` para grabación continua con pantalla apagada.
  * Persistencia inmediata de borrador en IndexedDB en eventos `visibilitychange: hidden` y `pagehide` para evitar pérdida de datos ante cierres forzados por el sistema operativo o falta de batería.
  * Reconstrucción limpia de tramos de ruta (`buildSegments`) y marcado de salto (`resumeBreak`) al recuperar grabaciones interrumpidas sin dibujar líneas artificiales a través del vacío.
  * Filtrado geodésico de precisión GPS (`MAX_ACC_M = 30`), descarte de rebotes en parada (`MIN_STEP_M = 4`) y rechazo de velocidades imposibles (`MAX_SPEED_MS = 25`).
  * Filtrado barométrico y de altitud vertical (`isUsableAltitude`) con descarte de variaciones verticales anómalas (> 5 m/s).
* **Consolidación de Mapas Offline y Control de Cuotas (Fase 3):**
  * Catálogo unificado de 18 regiones con coordenadas geográficas verificadas en `REGION_BOUNDS` (todas las CC.AA. de España, Baleares, Canarias y Portugal continental).
  * Función de estimación previa de teselas y tamaño (`estimateRegionTileCount`) con aviso en la interfaz en tiempo real antes de descargar.
  * Protección proactiva contra desbordamiento de cuota: bloqueo preventivo del botón de descarga si una combinación región/zoom supera las 25.000 teselas (`MAX_TILES_PER_DOWNLOAD`).
  * Aplicación estricta de las políticas de uso de proveedores (`ONLINE_TILE_OFFLINE_CACHE_ENABLED = false` para salvaguardar las directrices de la OpenStreetMap Foundation).
  * Control transaccional atómico de presupuesto en IndexedDB (256 MiB máximos con reserva de 128 MiB para el dispositivo).
* **Suite de Pruebas Automatizadas:**
  * 50 tests unitarios integrados con `node --test` verificando ciclo de vida GPS, telemetría, mapas offline, importación de archivos, resistencia a cierres en IndexedDB y caché del Service Worker.
* **Documentación Maestra del Proyecto:**
  * `PRODUCT_SPEC.md`: Especificación funcional completa, pantallas y pilares del producto.
  * `ARCHITECTURE.md`: Capas del sistema, flujos unidireccionales y módulos de dominio.
  * `DATA_MODEL.md`: Esquemas de persistencia local en IndexedDB y colecciones remotas en PocketBase.
  * `MAP_PROVIDERS.md`: Catálogo de capas cartográficas, atribuciones y políticas de uso offline.
  * `SECURITY_AND_PRIVACY.md`: Política de seguridad, permisos de Android y Guardian Mode.
  * `TEST_PLAN.md`: Matriz de pruebas por fases del roadmap y criterios de aceptación.
  * `CHANGELOG.md`: Historial de versiones y cambios.

