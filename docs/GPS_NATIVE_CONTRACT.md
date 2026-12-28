# Contrato de GPS nativo — SENDA MTB

**Base:** `main`
**Estado actualizado:** revisión documental el 2026-12-25 contra `main` en `v0.2.153`. La integración Android incluye cola SQLite, diagnóstico agregado de precisión y una ventana ampliada para el primer fix. No equivale a certificar GNSS, Doze, modo avión ni políticas de fabricantes; ver [auditoría de continuidad GPS](GPS_BACKGROUND_OFFLINE_ANALYSIS.md).

## 1. Objetivo y límites

En Android, trasladar al servicio Kotlin la propiedad del proveedor de ubicación y la conservación temporal de sus eventos, manteniendo en JavaScript la lógica deportiva y de rutas que ejecuta `onPos()`.

La integración nativa se utiliza para grabación y seguimiento outdoor en Android. La lógica de puntos, filtros y métricas continúa en JavaScript. Web/PWA mantiene su flujo existente y el proveedor legado sigue disponible para ese escenario.

## 2. Componentes

- **`SendaLocationPlugin`**: plugin Capacitor que expone operaciones al WebView.
- **`SendaLocationService`**: servicio Android foreground de tipo `location`, responsable de solicitar posiciones a Fused Location Provider.
- **`SendaLocationStore`**: persistencia SQLite local de sesión, estado y cola de posiciones.
- **Puente JavaScript:** consume eventos pendientes en orden, los convierte al objeto `Position` compatible con `onPos()` y confirma cada lote después de persistir su checkpoint.

El plugin y el servicio obtienen el mismo `SendaLocationStore` de ámbito de proceso mediante `getInstance(applicationContext)`. Sus métodos sincronizados comparten así el mismo bloqueo y reutilizan el helper SQLite; el servicio no lo cierra en `onDestroy`, porque el plugin puede seguir utilizándolo. `getStatus()` obtiene sesión, secuencia y contador de pendientes en una única consulta. El contador pendiente se mantiene en `sessions` dentro de las mismas transacciones que insertan y confirman eventos; la migración v4 lo inicializa desde las filas existentes. `getPendingEvents()` obtiene los eventos y `hasMore` con una consulta limitada a `limit + 1`, evitando la consulta adicional que antes comprobaba si quedaban filas. La base v3 registra también si el GPS se detuvo desde la notificación; la v4 añade el estado de bajo consumo.

No se añadirá otra conexión GPS de JavaScript ni se creará un segundo watcher en paralelo al proveedor activo.

## 3. API Capacitor

Nombre del plugin: `SendaLocation`.

### Inicio

```js
await SendaLocation.start({
  sessionId: 'identificador-estable-de-la-grabacion',
  mode: 'recording', // o 'following'
  lowPower: false
});
```

- `sessionId` lo genera y conserva la capa JavaScript asociada al borrador.
- Una sesión activa es exclusiva. Repetir `start` con el mismo ID es idempotente; intentar iniciar otro ID mientras existe una sesión activa se rechaza.
- `recording` usa precisión alta y distancia mínima 0 m.
- `following` usa precisión alta y distancia mínima 0 m.
- `lowPower: true` se usa durante auto-pausa automática de una grabación; conserva precisión alta y aumenta el intervalo a 5 segundos con distancia mínima de 5 m. No equivale a una pausa manual.
- El plugin comprueba permiso preciso y proveedor habilitado antes de aceptar la orden.
- La respuesta `accepted` confirma que Android ha aceptado la orden de inicio, no que ya haya llegado la primera posición. El estado real se consulta con `getStatus()`.

### Cambio de modo y pausa

```js
await SendaLocation.setMode({
  sessionId,
  mode: 'recording', // o 'following'
  paused: false,
  lowPower: false
});
```

El servicio serializa la retirada del callback anterior y la aplicación de la nueva configuración. Si llegan varios cambios durante una retirada, aplica la configuración más reciente. La pausa detiene la adquisición de posiciones sin borrar la cola ni cambiar el ID de sesión.

### Estado

```js
const status = await SendaLocation.getStatus();
```

Devuelve:
- `active`, `sessionId`, `mode`, `paused`.
- `lastSequence`, `pendingCount`, `stoppedByUser`.
- `lowPower`, que indica si la adquisición está en el modo de auto-pausa de bajo consumo.
- `lastFixAt`, `lastError`, `serviceRunning`.

`stoppedByUser` evita que la recuperación automática vuelva a arrancar una sesión detenida explícitamente desde la notificación. Un inicio solicitado por la app limpia la marca.

### Lectura de eventos pendientes

```js
const batch = await SendaLocation.getPendingEvents({
  sessionId,
  afterSequence: 0,
  limit: 250
});
```

Respuesta:
- `sessionId`.
- `events[]`, ordenados por `sequence` ascendente.
- Cada evento contiene `sequence`, `sessionId`, `timestamp` (epoch ms original del fix) y `coords`: `latitude`, `longitude`, `accuracy`, `altitude`, `altitudeAccuracy`, `speed`, `heading`.
- Los valores ausentes se devuelven como `null`, nunca como cero inventado.
- `hasMore` indica si quedan eventos.

La lectura no elimina ni confirma nada. El tamaño de lote está limitado a 1.000 posiciones.

### Confirmación de procesamiento

```js
await SendaLocation.acknowledgeEvents({
  sessionId,
  throughSequence
});
```

JavaScript solo confirma después de haber procesado correctamente cada evento anterior o igual a `throughSequence`. La confirmación es idempotente y nunca borra eventos de otra sesión. Si el WebView se cierra antes de confirmar, los eventos siguen pendientes para la siguiente lectura.

## 4. Modelo de datos y durabilidad

- SQLite es la fuente de verdad de la cola nativa; no se depende de memoria del servicio ni de callbacks Capacitor para conservar posiciones.
- Cada posición recibe una secuencia creciente y única, además del timestamp original del proveedor.
- La inserción del evento y la actualización de `last_fix_at` / `last_sequence` se ejecutan en una única transacción SQLite.
- `pending_count` se incrementa al insertar y se decrementa al confirmar dentro de transacciones; la migración v4 reconstruye su valor para colas preexistentes.
- Un índice único parcial impide que existan dos sesiones con `active = 1`. La migración conserva activa la sesión más recientemente actualizada si encuentra datos antiguos inconsistentes.
- La cola no descarta silenciosamente eventos no confirmados. Límite: 250.000 eventos pendientes por sesión. Al alcanzarlo se registra un error y se conservan los eventos existentes.
- Los eventos se conservan hasta confirmación; cerrar una sesión no debe borrar eventos pendientes.
- El servicio usa `START_STICKY` para que Android pueda recrearlo tras determinadas muertes del proceso. No garantiza recuperación tras un force-stop explícito del usuario, revocación de permisos ni apagado del dispositivo.

## 5. Ciclo de vida y errores

Estados observables: `idle`, `starting`, `active`, `paused`, `stopping`, `error`.

- **Inicio:** comprobar sesión, permiso preciso y proveedor habilitado; iniciar foreground service; solicitar actualizaciones. La respuesta inmediata del plugin es aceptación, no confirmación de primera posición.
- **Adquisición inicial:** si todavía no ha llegado ningún fix, el watchdog permite hasta 120 s antes de reconfigurar la solicitud; tras recibir una posición, el límite de silencio vuelve a 45 s. La grabación y su cronómetro empiezan antes de ese primer fix. `onPos()` solo incorpora puntos con precisión de 30 m o mejor, así que las posiciones iniciales imprecisas pueden quedar fuera del track.
- **Arranque Android:** `onStartCommand()` publica primero la notificación foreground y después procesa SQLite en el `HandlerThread`; las decisiones de watchdog usan la instantánea de estado en memoria para no consultar la base desde el hilo principal.
- **Pantalla apagada:** el servicio foreground mantiene la solicitud nativa. El `PARTIAL_WAKE_LOCK` se libera durante pausa manual y auto-pausa de bajo consumo; en grabación activa y seguimiento puede mantener la CPU despierta y consumir más batería. Una grabación no se pausa por falta de heartbeat JavaScript.
- **Auto-pausa de bajo consumo:** la grabación automática mantiene el GPS para detectar movimiento y reanudar, pero solicita fixes de alta precisión cada 5 segundos, con distancia mínima de 5 m, libera el wake lock de CPU y reduce el sondeo del puente JS a 5 segundos. Al reanudar, vuelve a 1 segundo y distancia mínima 0 m. La detección puede tardar algunos segundos más; la precisión sigue sujeta al proveedor Android y al dispositivo.
- **Confirmación JS ausente:** una grabación en modo `recording` no depende del heartbeat del WebView: el servicio continúa capturando y guardando posiciones en SQLite aunque JavaScript esté suspendido. La cola, limitada a 250.000 eventos, se drena y confirma al volver a ejecutarse la interfaz. El modo `following` sin grabación mantiene el watchdog de heartbeat de 15 minutos; si vence, pausa las actualizaciones y conserva la cola.
- **Notificación GPS:** su contenido abre SENDA y la acción `Detener GPS` detiene la adquisición y conserva los eventos pendientes para recuperarlos al volver a abrir la app. La marca de parada explícita evita que el puente la reinicie automáticamente.
- **Error nativo:** el fallo se publica en una notificación separada de la notificación foreground, que se retira al detener el servicio; así el aviso no desaparece con él.
- **Diagnóstico:** el servicio registra creación, inicio y destrucción, petición de actualizaciones, cambios de disponibilidad, errores de permisos y errores de escritura. Cada 15 segundos con fixes recibidos emite un resumen agregado de posiciones recibidas/guardadas, intervalos, mejor precisión observada y tiempo transcurrido, sin guardar coordenadas en Logcat. `stored` significa persistido en SQLite, no aceptado necesariamente por el filtro JS del track.
- **Sin datos:** el camino de captura y almacenamiento no necesita HTTP. GNSS puede funcionar sin datos si hay señal satelital suficiente, pero Fused Location Provider puede tardar más en adquisición fría; la conectividad y el hardware pueden afectar el tiempo hasta el primer fix.
- **Transiciones:** retirar un callback anterior tiene un límite de 10 segundos; si Android no confirma la operación, la sesión falla explícitamente. Escrituras SQLite bloqueadas se reintentan una vez antes de detenerla.
- **WebView recreado:** JavaScript consulta `getStatus()`, recupera primero el borrador IndexedDB y después solicita la cola pendiente.
- **Proceso recreado por Android:** el servicio intenta restaurar la sesión persistida. Los eventos ya almacenados sobreviven.
- **Pausa:** suspender adquisición sin borrar cola ni cambiar el ID de sesión.
- **Parada:** retirar actualizaciones y detener el servicio. No borrar eventos pendientes.
- **Cierre definitivo de sesión:** solo después de procesar y confirmar todos los eventos, guardar el borrador y detener el servicio.
- **Error de permiso/proveedor:** conservar el error en el estado de sesión; no informar éxito operativo.

Las transiciones JS que pausan, detienen o descartan la sesión liberan `pauseTransition` en `finally`, incluso si falla el drenaje o una llamada al plugin. Los llamadores del ciclo de vida también pueden cerrar explícitamente la transición si falla una operación anterior a `pause()`.

La grabación outdoor Android usa el servicio nativo. `prepareAppExit()` y el escenario web/PWA conservan sus flujos existentes.

## 6. Compatibilidad con el procesamiento actual

El puente convierte cada evento nativo a la estructura que ya consume `onPos()`:

```js
{
  coords: {
    latitude,
    longitude,
    accuracy,
    altitude,
    altitudeAccuracy,
    speed,
    heading
  },
  timestamp
}
```

Se respetará el timestamp del fix, no el momento de lectura desde SQLite. El procesamiento se realizará secuencialmente y en orden de secuencia. Al terminar el lote se guardará su último checkpoint y se confirmarán juntos sus eventos; si falla un evento o el guardado, no se confirmará el lote.

La restauración del borrador debe completarse antes de reproducir eventos pendientes. La deduplicación se apoyará en `sessionId + sequence`, no únicamente en el timestamp.

## 7. Permisos Android

- Reutilizar `ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION`, `FOREGROUND_SERVICE` y `FOREGROUND_SERVICE_LOCATION` ya declarados.
- Declarar el servicio con `android:foregroundServiceType="location"`.
- No añadir `ACCESS_BACKGROUND_LOCATION` automáticamente. El inicio se realizará desde una actividad visible, cumpliendo las restricciones de inicio de FGS de ubicación.
- No añadir `FOREGROUND_SERVICE_CONNECTED_DEVICE`: corresponde a una posible fase BLE, no al servicio GPS.
- El flujo de permisos existente de SENDA debe completarse antes de invocar `start`.
- Al iniciar GPS nativo, la aplicación comprueba y solicita el permiso de notificaciones. Si se deniega, intenta continuar el inicio del servicio; Android puede limitar la visibilidad de la notificación según versión y estado de permisos.

## 8. Estrategia de validación

**Validación histórica registrada para `main` (`0.2.139`):**
- `npm test`: 1.217 pruebas aprobadas.
- `npm run build` y `npm run test:browser`: completados correctamente.
- `npm audit --audit-level=high`: completado sin vulnerabilidades de nivel alto.
- Estas comprobaciones no certifican continuidad bajo Doze, ahorro de batería ni las políticas específicas de cada fabricante.

**Validación todavía pendiente en dispositivos físicos:**
1. Probar continuidad con pantalla bloqueada durante 30 minutos y 2 horas, pérdida/restauración de señal y alternancia de aplicaciones.
2. Probar pausa/reanudación manual y automática, seguimiento de ruta durante pausa, cierre de interfaz y recreación de WebView/proceso.
3. Comparar distancia, timestamps, precisión, tramos, altitud y restauración del borrador frente al flujo anterior.
4. Verificar los comportamientos de inicio de FGS, permisos y batería en distintas versiones Android y fabricantes. `START_STICKY` no garantiza continuidad tras force-stop, revocación del permiso o apagado del dispositivo.

La CI valida la compilación y el comportamiento automatizado, pero no sustituye las pruebas físicas de GPS ni certifica la continuidad bajo todas las políticas de batería de Android.

**Seguimiento 2026-12-20:** el usuario informa que la grabación offline/pantalla apagada funciona si espera primero a que el GPS tenga buena cobertura; salir inmediatamente puede fallar. El código confirma el filtro de 30 m y el inicio de cronómetro antes del primer fix; se amplió la espera del watchdog inicial a 120 s y se añadió `bestAccuracyM` a los diagnósticos. No se ha reproducido la observación con el mismo dispositivo ni se ha adjuntado GPX/Logcat. El detalle está en [GPS_BACKGROUND_OFFLINE_ANALYSIS.md](GPS_BACKGROUND_OFFLINE_ANALYSIS.md).

## 9. Criterios para retirar el proveedor antiguo

No se elimina `navigator.geolocation`, `MtbGpsBackground` ni el plugin actual hasta cumplir:
- Paridad funcional en pruebas existentes y nuevas.
- Cola recuperable y ACK sin pérdida ni duplicación.
- Cierre seguro con parada confirmada.
- Pruebas físicas satisfactorias en rutas reales y pantalla bloqueada.
- Validación de APK debug y revisión de permisos release.
- Aprobación explícita antes de retirar el proveedor legado de los escenarios que aún lo utilizan.

**Resultado actual:** GPS nativo integrado para Android outdoor, con cola SQLite, puente secuencial y checkpoint en el borrador. La lógica deportiva permanece en JavaScript y el proveedor legado sigue presente para web/PWA.

## 11. Integración de GPS nativo y robustez de grabación — base histórica `0.2.139`

Esta sección describe la integración y los límites observados en la base `0.2.139`; no debe usarse como descripción completa del watchdog actual. Para `0.2.150`, el watchdog da hasta 120 segundos para el primer fix y vuelve a usar 45 segundos entre posiciones posteriores; los callbacks quedan ligados a su sesión y los diagnósticos incluyen la mejor precisión observada sin coordenadas. Véanse [GPS_BACKGROUND_OFFLINE_ANALYSIS.md](GPS_BACKGROUND_OFFLINE_ANALYSIS.md) y [RELEASE_NOTES_0.2.150.md](RELEASE_NOTES_0.2.150.md). La base histórica conserva la integración entre `SendaLocation` y la grabación habitual, con recuperación de borradores y reconstrucción del tiempo de actividad:

- En Android, una grabación outdoor crea un `nativeGpsSessionId` y utiliza `SendaLocation` como proveedor de posición. El servicio anterior de Background Geolocation y `navigator.geolocation` permanecen para web/PWA y los estados Android que no pertenecen a la grabación outdoor.
- El puente `app/native-gps.js` lee la cola SQLite por secuencia y entrega cada evento al `onPos()` existente. No traslada a Kotlin los filtros, el cálculo de distancia/desnivel, la pausa automática, el seguimiento de rutas ni las métricas.
- El borrador IndexedDB guarda `nativeGpsSessionId` y `nativeGpsLastSequence`. Los eventos se procesan secuencialmente; al completar cada lote, se persiste un checkpoint y solo después se confirman juntos en SQLite. Si la escritura del borrador falla, el lote permanece pendiente.
- El formato 4 del borrador añade puntos en fragmentos append-only de hasta 500 puntos, sin reescribir el fragmento parcial en cada fix. Los formatos 2 y 3 siguen siendo recuperables.
- Si Android o el WebView se recrean después de persistir el borrador pero antes del ACK SQLite, el puente reenvía el ACK a partir del cursor duradero antes de volver a leer la cola. Así evita añadir otra vez un punto ya guardado.
- El inicio, pausa, seguimiento y parada se serializan. Al pausar manualmente, el servicio deja de recibir nuevas posiciones y vacía las que llegaron antes de la pausa. El seguimiento de una ruta puede continuar mientras la grabación está pausada, sin añadir esos fixes al track grabado.
- Al restaurar un borrador, el servicio se pausa antes de mostrar la decisión de recuperación. Si se recupera, las posiciones pendientes se procesan según el estado de pausa guardado; los fixes capturados durante pausa automática no se añaden al track. Si se descarta, se detiene y elimina la sesión local. También se limpian sesiones huérfanas cuando no existe borrador.
- Los métodos operativos del plugin `SendaLocation` funcionan en APK release; el panel de diagnóstico conserva su restricción a builds debug.
- Si el servicio nativo no consigue iniciarse, la aplicación no arranca simultáneamente el watcher antiguo: mantiene el borrador y pausa la grabación para evitar una falsa sensación de seguimiento.
- En la base histórica `0.2.139`, `SendaLocationService` usaba un watchdog de 45 segundos basado en `Handler` y tiempo transcurrido. En `0.2.150`, el margen es de hasta 120 segundos antes del primer fix y vuelve a 45 segundos tras recibir posiciones. El `PARTIAL_WAKE_LOCK` mantiene la CPU activa durante parte del uso, pero no garantiza que el callback del `Handler` se ejecute puntualmente durante Doze. Cuando se ejecuta y no hay posiciones, vuelve a solicitar actualizaciones en el mismo servicio y sesión; no crea un segundo proveedor.
- `getStatus()` expone si Android informa que el servicio está en ejecución. El puente usa este dato para intentar recuperar una sesión persistida mientras la app está visible; Android puede rechazar un inicio de FGS de ubicación desde segundo plano.
- La grabación activa y navegación no aplican distancia mínima entre actualizaciones. La auto-pausa de bajo consumo sí usa distancia mínima de 5 m; el watchdog de silencio no debe interpretarse como prueba de pérdida de señal cuando el usuario permanece quieto.
- El puente JavaScript no intenta iniciar un FGS de ubicación cuando detecta que Android lo detuvo y la app está en segundo plano. Conserva los eventos nativos y reintenta al volver al foreground; el reinicio espontáneo del servicio queda a cargo del sistema (`START_STICKY`) y está sujeto a las políticas del dispositivo.

### Verificación restante

- Validar en un teléfono físico los escenarios de pantalla apagada, Doze, pérdida de señal y recuperación durante periodos prolongados.
- Comprobar la continuidad después de destrucción del proceso y las restricciones de batería específicas del fabricante.
- No se ha eliminado el proveedor anterior; la integración de `main` conserva el escenario web/PWA.

## 12. Interrupciones y contabilidad de tiempo en rutas largas

- Si el puente detecta que Android ha pausado o detenido el servicio durante una grabación outdoor, actualiza la sesión a pausada, conserva el borrador y muestra una franja con la causa conocida. El reinicio al volver al primer plano no es automático; `Reanudar grabación` (o el control habitual de reanudación) es una acción explícita del piloto.
- La parada desde la notificación, la pausa por falta de heartbeat en seguimiento sin grabación y un error que deja inactivo el servicio requieren reanudación manual. Una grabación activa no se pausa por falta de heartbeat. El estado se persiste en el borrador para que la pantalla de recuperación no reactive el GPS silenciosamente.
- Al guardar, las grabaciones outdoor nuevas reconstruyen `movingMs`, `stoppedMs` y `unknownMs` con los timestamps y velocidades del track. Se clasifican intervalos de hasta 5 segundos; intervalos mayores quedan desconocidos. Las pausas que el tracker registró explícitamente se conservan como tiempo parado.
- Los borradores anteriores que no guardaron `timeReconstructionReady` mantienen sus estadísticas históricas: no se reconstruyen con información incompleta de pausas. Los tracks registran el número y la duración acumulada de huecos y, cuando se conoce, la causa (pausa manual/automática, parada desde notificación, heartbeat o error del servicio).
- La validación automatizada cubre ráfagas de fixes, huecos largos, pausas e interrupciones. Aún se necesita una prueba física con pantalla bloqueada y políticas de batería de fabricantes distintos para determinar el comportamiento real del WebView y Android.

