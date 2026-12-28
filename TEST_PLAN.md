# senda-mtb — Plan de Pruebas y Criterios de Aceptación (TEST_PLAN.md)

**Versión del documento:** 1.1 · **Fecha de creación:** 24 de noviembre de 2026
**Última revisión:** 25 de diciembre de 2026 · aplicación `0.2.153`
**Referencia:** Plan de pruebas de senda-mtb

> Plan base revisado inicialmente para `0.2.141` y actualizado documentalmente el 25 de diciembre de 2026 para la aplicación `0.2.153`. Los resultados de la suite cambian con el código; consultar `CHANGELOG.md` y `docs/PLAY_STORE/PRUEBAS_FUNCIONALES.md` para la evidencia registrada. Este plan no acredita pruebas físicas pendientes.

---

## 1. Estrategia de Pruebas

Para asegurar la máxima robustez en una aplicación orientada a actividades al aire libre con condiciones adversas, la suite de pruebas combina:

1. **Pruebas Unitarias Automatizadas:** Ejecutadas en Node.js sin dependencias pesadas mediante el runner nativo `node --test`.
2. **Pruebas de Integración de Dominio:** Validación de algoritmos matemáticos y procesamiento de telemetría GPS/sensores con conjuntos de datos reales (ficheros FIT y GPX anonimizados).
3. **Pruebas de Hardware y Dispositivo (Android / Web):** Validación de permisos en tiempo de ejecución, desconexiones BLE, pérdida y recuperación de señal GPS y comportamiento en segundo plano con pantalla apagada.
4. **Pruebas de Aislamiento:** Verificación de que la app original y la versión PRO pueden convivir en el mismo terminal sin colisiones de base de datos ni interferencias en la caché.

---

## 2. Cobertura de Pruebas Unitarias (`npm test`)

Las pruebas se descubren automáticamente desde `tests/` mediante `node --test`. La suite debe completarse con éxito (`npm test`) antes de cada commit o versión; el número de casos no es un criterio fijo.

La validación de la versión `0.2.141` completó **1.236 pruebas aprobadas**, `npm run prepare-web`, `npm run test:browser` y `npm audit --audit-level=high` (0 vulnerabilidades). El recuento es una referencia de esa ejecución, no un número fijo exigible en futuras versiones. La prueba de reconexión entre actividades es automatizada; no sustituye la validación con sensores físicos.

### 2.1. Motor Estadístico y Telemetría (`tests/statistics-engine.test.js`)
* Cálculo de distancia geodésica mediante la fórmula de Haversine.
* Exclusión de velocidades fuera de rango (`maxRecordedSpeedKmh = 90`) de las métricas estadísticas derivadas, sin confundir ese filtro con el almacenamiento del track GPS original.
* Exclusión de saltos temporales y paradas de grabación en el cálculo de distancia y tiempo transcurrido.
* Suavizado de ruido barométrico y altimétrico para cálculo de desnivel positivo/negativo acumulado y VAM (Velocidad Ascensional Media).
* Clasificación de descensos sostenidos y prevención de invención de VAM sin tiempo de subida real.
* Distribución del tiempo en zonas cardíacas (Z1–Z5) y zonas de potencia Coggan (Z1–Z7).
* Rechazo explícito de entradas de actividad malformadas o inconsistentes.

### 2.2. Grabación GPS, Ciclo de Vida y Recuperación ante Cierre (`tests/recording-lifecycle.test.js`)
* Validación de borradores recuperables (`isDraftRecoverable`) tras cierre forzado de la app.
* Reconstrucción exacta de tramos (`buildSegments`) garantizando que una pausa manual o caída no dibuje líneas rectas erróneas entre los puntos de corte.
* Cálculo de velocidad geodésica (`gpsSpeedFromFix`) y admisión de velocidades altas cuando el fix, la precisión y las marcas de tiempo son válidos; la grabación no aplica un corte fijo de 25 m/s.
* Separación offline de saltos de más de 100 m tras más de dos minutos sin puntos guardados, incluso si llegan posiciones repetidas; no se suma la distancia desconocida y una parada normal no divide el tramo. Es una heurística, no recupera el recorrido omitido.
* Filtrado de altitud barométrica/vertical (`isUsableAltitude`) descartando lecturas con precisión deficiente (> 15 m) o variaciones irreales (> 5 m/s).
* Las altitudes que el dispositivo no proporcione o que se descarten quedan sin dato; los mapas offline no aportan por sí mismos un modelo de elevación para rellenarlas.
* El perfil suaviza las lecturas con una mediana de cinco muestras y coloca los puntos según distancia acumulada, no según velocidad o índice.
* El gráfico de detalle conecta visualmente muestras válidas dentro del mismo tramo GPS cuando faltan altitudes; no genera ni guarda valores interpolados y conserva los cortes reales del track.
* Cálculo de rumbo geodésico (`bearingBetween`) en los 4 cuadrantes cardinales.
* Auto-pausa tras 20 segundos sin movimiento confirmado (`AUTO_PAUSE_AFTER_MS = 20000`), con umbrales de pausa y reanudación adaptados a la precisión GPS; la pausa manual sigue disponible.
* Tiempo total, movimiento, parada o pausa y tiempo sin datos: GPS o rueda deben aportar lecturas recientes; la falta de señal y el tiempo entre un borrador y su recuperación quedan como desconocidos. Las rutas antiguas no convierten sus huecos en paradas confirmadas.
* Al finalizar una grabación outdoor nueva, reconstruir movimiento/parada con los timestamps y velocidades guardados; probar 60 fixes reproducidos en una ráfaga, conservar como desconocidos los intervalos mayores de 5 s y no duplicar el tiempo de pausas explícitas.
* Si el servicio nativo informa parada desde la notificación, pausa por heartbeat o error durante una grabación, verificar que se pause el registro, se guarde el borrador, se muestre el aviso y no se reactive el GPS hasta una acción explícita de reanudación.
* Resumen de huecos GPS en la ruta guardada: número, duración acumulada y causas conocidas (pausa manual/automática, parada desde notificación, heartbeat o error del servicio).
* Configuración de alta precisión GPS en marcha y bajo consumo en parada.

### 2.3. Mapas Offline y Control de Cuotas (`tests/offline-maps.test.js`)
* Validación de límites geográficos (`REGION_BOUNDS`) de las 18 regiones soportadas (España y Portugal continental).
* Estimación previa de número de teselas (`estimateRegionTileCount`) sin descargas innecesarias.
* Control del límite de seguridad (`MAX_TILES_PER_DOWNLOAD = 25000`) para prevenir bloqueos por desbordamiento.
* Generación de coordenadas TMS invertidas para el servidor del Instituto Geográfico Nacional (IGN).
* Cumplimiento estricto de la directiva de la OpenStreetMap Foundation (`ONLINE_TILE_OFFLINE_CACHE_ENABLED = false`).
* Verificación de constantes de almacenamiento (presupuesto de 256 MiB y reserva local de 128 MiB).
* Formateo localizado de bytes y tamaños en MiB.

### 2.4. Parser de Archivos Binarios FIT (`tests/fit-parser.test.js`)
* Extracción precisa de marcas de tiempo, coordenadas, altitud y pulsaciones desde streams binarios FIT estándar.
* Detección y división de tracks en discontinuidades largas de grabación.
* Tratamiento de archivos corruptos o truncados con emisión de mensajes de error legibles.

### 2.5. Resiliencia de Persistencia Local (`tests/storage-upgrade.test.js`)
* Cierre ordenado de conexiones IndexedDB activas (`onversionchange`) cuando otra pestaña o worker solicita una subida de versión de esquema.
* Detección y aviso cuando una pestaña antigua bloquea la migración (`onblocked`).
* Limpieza de claves legacy de avatar y ubicación pendiente sin servidor; conservación de claves con identidad completa.

### 2.6. Service Worker y Caché Offline (`tests/service-worker.test.js`)
* Validación de intercepción segura de rutas del App Shell (`index.html`, estilos, scripts locales).
* Exclusión estricta de caché para respuestas privadas, cabeceras `no-store` o respuestas variables con `Vary: *`.
* Una respuesta HTTP 5xx del grafo no se sustituye por una copia obsoleta en caché; el fallback local se conserva ante fallos reales de red.

### 2.7. Planificador y seguimiento de rutas (`tests/route-planner.test.js`, `tests/route-following.test.js`, `tests/community-route-search.test.js`)
* Selección de hasta tres puntos de paso en orden para una ruta punto a punto y uso del último punto como destino.
* Rutas circulares cerradas en el GPS, distancia aproximada, selección de alternativas con menor solapamiento y rechazo si todas exceden el umbral estimado.
* Al dejar de seguir, limpieza de la capa activa y de la vista previa correspondiente; los overlays comunitarios no relacionados se conservan.

### 2.8. Rendimiento Comunitario y Segmentos (`tests/community-performance.test.js`)
* Coincidencia precisa de un track GPS contra un trazado de ruta de referencia (incluso recorrido en sentido inverso).
* Identificación de esfuerzos en segmentos personales dentro de una actividad más larga.
* Rechazo de tracks que no cubren el recorrido completo o que se desvían de la tolerancia geográfica permitida.
* Rechazo de tracks sin marcas de tiempo (evitando estimaciones falsas de tiempo en esfuerzo).

### 2.9. Consistencia de Versión (`tests/version-consistency.test.js`)
* Comprobación automática de que la versión declarada en `package.json` coincide exactamente con `app/config.js` y `README.md`.

---

### 2.10. Cuenta, verificación y sesión local (`tests/cloud-auth-sessions.test.js`)
* El alta solicita un OTP de seis cifras y no crea una sesión autenticada ni sincroniza hasta que `auth-with-otp` devuelve el usuario con `verified = true`.
* Las llamadas OTP no adjuntan ni renuevan una sesión anterior.
* El cierre de sesión limpia solo la sesión del dispositivo actual y no depende de la disponibilidad del servidor de revocación.
* Un fallo al detener la compartición del grupo no impide cerrar la sesión local; los datos remotos y otras sesiones permanecen intactos.

### 2.11. Ubicación en directo por actividad (`tests/groups-live.test.js`, `tests/recording-lifecycle.test.js`)
* La transmisión empieza desactivada en cada actividad y requiere una selección explícita.
* Solo se transmite a un grupo; seleccionar otro también actualiza el grupo activo de la aplicación.
* No se transmite si cambió el grupo activo respecto al seleccionado al iniciar.

### 2.12. Sensores Bluetooth (`tests/sensors.test.js`)
* Reconexión de un sensor registrado al iniciar una actividad después de desconectarlo al finalizar la anterior.
* La conexión de reintento conserva el ID registrado y usa el timeout GATT nativo de 10 segundos.

## 3. Matriz de Pruebas por Fase del Roadmap

| Fase | Área | Prueba / Criterio de Aceptación | Método |
| :--- | :--- | :--- | :--- |
| **0** | **Build & Aislamiento** | Compilación de `www/` limpia, sustitución de CDN por ficheros locales, empaquetado de módulos ES con esbuild. Convivencia con app original sin colisión de DB. | Automatizado (`npm run build`) y manual en Android. |
| **1** | **Persistencia** | Guardado de actividad en IndexedDB tras corte forzado de energía o cierre de app. Recuperación íntegra de la sesión. | Manual / Test de stress en navegador y emulador. |
| **2** | **GPS & Grabación** | Salida en bicicleta de varias horas con pantalla apagada en Android: comprobar continuidad, interrupción y reanudación manual, tiempos reconstruidos y resumen de huecos; repetir con pérdida de señal y ahorro de batería. | Prueba de campo real en Pixel y un dispositivo Samsung o Xiaomi. |
| **3** | **Mapas & Offline** | Carga de mapa sin conexión a internet en zona previamente descargada (IGN); bloqueo de descargas masivas sobre OSM estándar. | Prueba en modo avión. |
| **4** | **Rutas & Seguimiento** | Importación de fichero GPX externo de >100 km; perfil altimétrico según distancia, visualmente continuo ante altitudes ausentes sin cruzar cortes GPS; aviso acústico y visual de desvío al separarse >60 m. | Emulador GPS / Ruta simulada. |
| **5** | **Sensores BLE** | Emparejamiento simultáneo de banda cardíaca y sensor de cadencia; comprobar reconexión al iniciar una actividad nueva y tras alternar Bluetooth. La app permite hasta 10 s para completar cada conexión GATT. | Dispositivos BLE reales (Polar/Garmin); la regresión entre actividades también tiene prueba automatizada. |
| **6** | **Competición** | Creación de grupo, publicación de temporada de 4 semanas, cálculo de ranking y exclusión de actividades duplicadas o con velocidades inverosímiles. | Backend PocketBase de pruebas. |
| **7** | **Guardian Mode** | Disparo de botón SOS con generación de enlace universal de coordenadas; aviso por superación de tiempo previsto; comprobar que la ubicación en directo se activa solo para la actividad y el grupo elegidos. | Validación funcional con contactos de prueba. |
| **8** | **Garaje** | Imputación automática de km y horas de salidas grabadas a la bicicleta activa al iniciar la actividad; comprobar avisos al acercarse y alcanzar el umbral de cadena de 1.500 km, además de historial, sincronización y aislamiento por bicicleta y cuenta. | Pruebas de integración de datos. |
| **9** | **Comunidad & Eventos**| Creación de evento de salida; inscripción de participantes; visualización de punto de encuentro en el mapa con navegación. | Interfaz web y Android. |
| **10** | **QA & Publicación** | Generación de APK Release firmado, análisis de seguridad estático, consumo de batería en grabación continua <8% por hora. | Profiler Android Studio. |

---

## 4. Criterio de Salida de Fase

Ninguna fase del desarrollo se considerará completada si:
1. `npm test` falla o se desactivan pruebas sin justificación.
2. Existen llamadas directas no autorizadas entre la capa de presentación y el almacenamiento o backend.
3. Se detecta cualquier fuga de datos, clave o reutilización de caché respecto a la aplicación original.

