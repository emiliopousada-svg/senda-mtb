# Auditoría de continuidad GPS en segundo plano y sin conexión

**Fecha:** 2026-12-18  
**Rama:** `fix/gps-background-offline`  
**Base:** `main` actualizado en `429c5e927bdc0e6ba805e048e66972c2bcd64376`  
**Alcance:** auditoría estática, corrección y validación automatizada. No se ha probado aún en el Xiaomi Redmi Note 14 Pro.

## Conclusión previa a la implementación

Hay una causa de código confirmada que puede interrumpir una grabación larga cuando el WebView deja de ejecutar JavaScript: `SendaLocationService` pausa las actualizaciones nativas después de 15 minutos sin heartbeat JavaScript. Esa dependencia no es necesaria para recibir ni encolar posiciones: el servicio foreground escribe cada fix en SQLite y el puente puede consumir la cola al volver a ejecutarse.

Esto es incompatible con la continuidad independiente de la pantalla y puede afectar grabaciones largas. **No explica por sí solo el GPX fallido de unos 25 segundos**: la duración del archivo solo indica el intervalo entre sus puntos, no cuándo ni por qué se detuvo el servicio. El código actual no deja suficientes registros de recepción y escritura para determinar esa causa temprana. La causa concreta del caso de 25 segundos queda **sin confirmar** hasta repetir la prueba con diagnóstico y teléfono físico.

## Hallazgos por área

### 1. Servicio GPS nativo Android

- `android/app/src/main/AndroidManifest.xml` declara `SendaLocationService` con `android:foregroundServiceType="location"` y los permisos `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_LOCATION`, `ACCESS_FINE_LOCATION` y `WAKE_LOCK`.
- `SendaLocationPlugin.start()` valida permiso preciso y ubicación del sistema, registra una sesión en SQLite e inicia el servicio foreground.
- `SendaLocationService.onStartCommand()` publica la notificación foreground y devuelve `START_STICKY`. La solicitud usa Fused Location Provider con prioridad alta, intervalo de 1 s y distancia mínima 0 m; las escrituras se ejecutan en un `HandlerThread`.
- El servicio adquiere un `PARTIAL_WAKE_LOCK` mientras la sesión está activa. Esto ayuda a mantener la CPU despierta, pero no evita force-stop, revocaciones, apagado ni todas las políticas de fabricantes.
- Android puede recrear el servicio con `START_STICKY`; no es una garantía de recuperación frente a todas las terminaciones. `onDestroy()` retira callbacks y libera el wake lock. No hay `onTaskRemoved()` ni receptor de arranque; el código no demuestra recuperación tras force-stop ni tras un reinicio del dispositivo.
- **Diagnóstico insuficiente:** existen registros de inicio, cambios de disponibilidad, errores, silencio de 45 s y destrucción. No hay resumen periódico de fixes recibidos, intervalos entre fixes ni escrituras SQLite exitosas/fallidas.

### 2. Doze y Xiaomi HyperOS

- El servicio foreground de ubicación, la notificación persistente y el wake lock son mecanismos Android pertinentes para actividad continua con pantalla apagada.
- Ninguno de ellos demuestra que HyperOS mantenga el proceso o entregue callbacks indefinidamente. El repositorio no incluye una integración específica de Xiaomi ni una prueba de fabricante.
- No se propone desactivar permanentemente las protecciones del sistema como corrección de código. Si el fabricante impone una restricción que detiene la aplicación, deberá diagnosticarse y documentarse en el teléfono de prueba.

### 3. Funcionamiento sin Internet

- El servicio, el proveedor de ubicación y el almacén SQLite no llaman a HTTP ni dependen de sincronización, mapas o teselas para guardar un fix.
- El modo `PRIORITY_HIGH_ACCURACY` permite que Google Play Services use fuentes de ubicación disponibles; la conectividad puede mejorar ciertas fuentes, pero no es requisito para recibir GNSS cuando el dispositivo dispone de señal satelital.
- Por inspección estática, la conexión de datos no debería detener la captura nativa. No se ha hecho todavía una prueba de campo en modo avión.

### 4. Persistencia y recuperación

- `SendaLocationStore.insertLocation()` inserta cada posición y actualiza secuencia/último fix dentro de una transacción SQLite.
- Los bloqueos transitorios de SQLite tienen reintentos acotados; errores persistentes se guardan en la sesión y provocan un fallo visible. La cola tiene un límite de seguridad de 250.000 posiciones y no descarta silenciosamente filas ya guardadas.
- `app/native-gps.js` procesa por secuencia, persiste el checkpoint del borrador antes del ACK SQLite y conserva eventos cuando falla el checkpoint. La recuperación de eventos ya guardados no requiere red.
- No se observa una dependencia de red en el camino de persistencia. Sin embargo, la continuidad real de callbacks y la recuperación del proceso no pueden certificarse solo con pruebas de código.

### 5. Relación con JavaScript y causa confirmada

- JavaScript mantiene los filtros y el procesamiento deportivo; Android es propietario de la solicitud GPS y de la cola local mientras el servicio está activo.
- En `SendaLocationService`, `scheduleJavascriptHeartbeatWatchdog()` cambia la sesión a pausada, retira actualizaciones y libera el wake lock después de 15 minutos sin heartbeat. La explicación de esa regla es proteger el servicio cuando el WebView no confirma, pero la adquisición nativa no necesita que JavaScript consuma la cola en tiempo real.
- Si el WebView se suspende, los fixes pueden permanecer en SQLite; aun así, al vencer ese watchdog se deja de capturar nuevos puntos. Esta es una causa de código confirmada para una posible interrupción en grabaciones con pantalla apagada que duren más de 15 minutos.
- La pausa de heartbeat no basta para explicar un track de 25 segundos. Se necesitan registros nativos de intervalos, escritura y ciclo de vida para diferenciar falta de señal GNSS, error de SQLite, terminación del servicio o comportamiento de HyperOS.

## Cambios propuestos tras este registro

1. No pausar una sesión en modo `recording` solo porque el WebView no haya enviado heartbeat; mantener la cola SQLite como fuente duradera y acotada.
2. Conservar el comportamiento de protección del heartbeat para sesiones que solo siguen una ruta, salvo evidencia de que también deban continuar de forma independiente.
3. Añadir diagnósticos agregados sin coordenadas: recepción de fixes, intervalo máximo, escrituras exitosas/fallidas, errores de permisos y transiciones/destrucción del servicio.
4. Añadir pruebas nativas para la política de heartbeat y el cálculo de diagnósticos, además de ejecutar las pruebas JavaScript, las tareas Android disponibles y la compilación.

## Archivos y funciones inspeccionados

- `android/app/src/main/AndroidManifest.xml`: permisos y tipo de servicio.
- `android/app/src/main/java/com/emiliopousada/sendamtb/SendaLocationService.kt`: `onStartCommand()`, `startAsForeground()`, `startLocationUpdates()`, `insertLocationWithBusyRetry()`, `scheduleLocationWatchdog()`, `scheduleJavascriptHeartbeatWatchdog()`, `failSession()` y `onDestroy()`.
- `android/app/src/main/java/com/emiliopousada/sendamtb/SendaLocationPlugin.kt`: `start()`, `getStatus()`, `getPendingEvents()` y `acknowledgeEvents()`.
- `android/app/src/main/java/com/emiliopousada/sendamtb/SendaLocationStore.kt`: `activateSession()`, `insertLocation()`, `pendingEventsPage()` y `acknowledge()`.
- `android/app/src/main/java/com/emiliopousada/sendamtb/SendaCpuWakeLock.kt`: adquisición y liberación del wake lock.
- `app/native-gps.js`: `drain()`, `monitorService()`, `schedulePoll()` y recuperación de la cola.
- `app/recording.js` y `app/gps.js`: inicio del servicio y procesamiento de fixes.
- `tests/native-gps.test.js`, `tests/gps-background.test.js` y `android/app/src/androidTest/java/com/emiliopousada/sendamtb/SendaLocationStoreTest.kt`: cobertura previa existente.

## Implementación posterior a la auditoría

- En `SendaLocationService`, el watchdog de heartbeat JavaScript ya no se programa para sesiones `recording`. La captura permanece en el servicio foreground y los fixes continúan guardándose en la cola SQLite aunque el WebView no procese eventos. Se conserva el timeout para sesiones `following`.
- Se añadió `SendaGpsDiagnostics`, que agrega cantidad de fixes recibidos/guardados/no guardados, intervalo último y máximo, y tiempo transcurrido. El servicio informa el resumen cada 15 segundos con nuevos fixes, sin registrar coordenadas; los fallos de escritura y solicitudes/permisos se registran aparte.
- Se añadió una prueba JVM de la política de heartbeat y del resumen diagnóstico, y una prueba instrumentada con 1.800 posiciones sintéticas, paginación y recreación del almacén antes de recuperar la cola.
- Se actualizó `docs/GPS_NATIVE_CONTRACT.md` para reflejar que las grabaciones no se detienen por falta de heartbeat.

## Validación automatizada y riesgos pendientes

- `npm test`: **1.315 aprobadas, 0 fallidas**.
- `:app:testDebugUnitTest`: **3 pruebas nuevas aprobadas**.
- `:app:assembleDebug`: **BUILD SUCCESSFUL**.
- `:app:connectedDebugAndroidTest`: **16/16 aprobadas** en el AVD `mtb_test`, incluida la persistencia sintética de 30 minutos. Esta prueba no usa el GPS real ni valida modo avión, pantalla bloqueada, Doze o HyperOS.
- `git diff --check`: correcto.
- El primer intento instrumentado no encontró dispositivo. Se arrancó el AVD disponible, se ejecutó la batería correctamente y se cerró el emulador al terminar.
- La falta de heartbeat ya no debe pausar una grabación; sin embargo, el GPX de 25 segundos sigue sin causa determinada. La prueba automatizada no demuestra que el teléfono entregue fixes ni que HyperOS mantenga el proceso.
- `START_STICKY`, FGS y wake lock no garantizan continuidad frente a force-stop, revocación de permisos, apagado o terminación impuesta por el fabricante. El proveedor es Fused Location Provider; GNSS puede funcionar sin red si hay señal satelital, pero esta conclusión no sustituye la prueba del equipo.

## Procedimiento físico obligatorio — Xiaomi Redmi Note 14 Pro

1. Instalar la compilación Android con estos cambios. Registrar modelo, versión de Android/HyperOS, nivel de batería y ajustes de batería/autoinicio existentes; no desactivar permanentemente las protecciones como condición de la prueba.
2. Salir al exterior con vista suficiente del cielo y ubicación activada. Conceder a SENDA ubicación precisa y notificaciones. Abrir la app y esperar a que el indicador confirme señal antes de iniciar.
3. Iniciar una grabación outdoor nueva desde SENDA. Confirmar la notificación persistente «Grabando tu ruta» y que Logcat (`SendaLocation`) registre inicio del servicio, solicitud GPS y primer resumen con `received`/`stored`.
4. Activar modo avión; confirmar que Wi-Fi y datos móviles siguen desactivados. Bloquear la pantalla y mantener la grabación durante **al menos 30 minutos**, recorriendo una ruta segura y sin usar la aplicación.
5. Desbloquear, abrir SENDA y esperar a que termine de procesar la cola pendiente. Detener y guardar la actividad; exportar su GPX.
6. Revisar Logcat: continuidad de los resúmenes, `received` frente a `stored`, `lastIntervalMs`/`maxIntervalMs`, cambios de disponibilidad, errores de escritura, errores de permisos y ciclo de vida del servicio. No compartir coordenadas en los registros.
7. Revisar el GPX: timestamps ordenados, duración, puntos, tramos y huecos. Comparar con el intervalo observado en Logcat y explicar huecos por mala señal u otras condiciones verificables; no considerar el recuento de puntos sintéticos del AVD como prueba de campo.
8. Repetir si se observa una interrupción, conservar el GPX y el Logcat correspondiente y anotar si el proceso/servicio siguió activo. Solo tras una repetición satisfactoria en el dispositivo podrá afirmarse continuidad para este escenario.

**Estado final:** la causa de interrupción por heartbeat durante grabaciones largas está corregida en código y las pruebas automatizadas disponibles pasan. La causa del GPX de 25 segundos y la continuidad en pantalla bloqueada/modo avión siguen pendientes de la prueba física; no se declara resuelto el criterio de aceptación.

- No se ha iniciado una prueba con datos desconectados y pantalla bloqueada en el dispositivo indicado.
- Las pruebas automatizadas existentes verifican el puente, el ciclo de vida y la cola; no prueban Doze, el GNSS del teléfono ni las políticas de Xiaomi.
- La aceptación definitiva requiere repetir la grabación durante al menos 30 minutos en modo avión con la pantalla bloqueada y revisar los puntos/timestamps del GPX. No se declarará resuelta antes de esa prueba.
