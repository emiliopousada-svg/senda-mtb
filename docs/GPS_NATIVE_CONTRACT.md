# Contrato de GPS nativo — SENDA MTB

**Rama:** `feature/native-gps-integration`  
**Estado:** implementación nativa aislada en revisión; todavía no conectada al GPS de grabación actual.

## 1. Objetivo y límites

Trasladar a Android/Kotlin la propiedad del proveedor de ubicación y la conservación temporal de sus eventos, manteniendo en JavaScript la lógica deportiva y de rutas que hoy ejecuta `onPos()`.

En esta fase no se cambia:
- `navigator.geolocation`, `MtbGpsBackground` ni `app/gps-background.js`.
- El formato de puntos de ruta, filtros, pausas automáticas, distancia, elevación, desvíos, velocidad o estadísticas.
- IndexedDB, borradores, PocketBase, ubicación compartida, permisos o BLE.
- El comportamiento web/PWA.

El servicio nuevo no se activa automáticamente ni se convierte todavía en proveedor de SENDA. Se está validando como capacidad nativa aislada.

## 2. Componentes

- **`SendaLocationPlugin`**: plugin Capacitor que expone operaciones al WebView.
- **`SendaLocationService`**: servicio Android foreground de tipo `location`, responsable de solicitar posiciones a Fused Location Provider.
- **`SendaLocationStore`**: persistencia SQLite local de sesión, estado y cola de posiciones.
- **Adaptador JavaScript (pendiente):** consume eventos pendientes en orden, los convierte al objeto `Position` compatible con `onPos()` y confirma su procesamiento.

No se añadirá otra conexión GPS de JavaScript ni se creará un segundo watcher en paralelo al proveedor activo.

## 3. API Capacitor

Nombre del plugin: `SendaLocation`.

### Inicio

```js
await SendaLocation.start({
  sessionId: 'identificador-estable-de-la-grabacion',
  mode: 'recording' // o 'following'
});
```

- `sessionId` lo genera y conserva la capa JavaScript asociada al borrador.
- Una sesión activa es exclusiva. Repetir `start` con el mismo ID es idempotente; intentar iniciar otro ID mientras existe una sesión activa se rechaza.
- `recording` usa precisión alta y distancia mínima 0 m.
- `following` usa precisión alta y distancia mínima 6 m.
- El plugin comprueba permiso preciso y proveedor habilitado antes de aceptar la orden.
- La respuesta `accepted` confirma que Android ha aceptado la orden de inicio, no que ya haya llegado la primera posición. El estado real se consulta con `getStatus()`.

### Cambio de modo y pausa

```js
await SendaLocation.setMode({
  sessionId,
  mode: 'recording', // o 'following'
  paused: false
});
```

El servicio serializa la retirada del callback anterior y la aplicación de la nueva configuración. Si llegan varios cambios durante una retirada, aplica la configuración más reciente. La pausa detiene la adquisición de posiciones sin borrar la cola ni cambiar el ID de sesión.

### Estado

```js
const status = await SendaLocation.getStatus();
```

Devuelve:
- `active`, `sessionId`, `mode`, `paused`.
- `lastSequence`, `pendingCount`.
- `lastFixAt`, `lastError`.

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
- Un índice único parcial impide que existan dos sesiones con `active = 1`. La migración conserva activa la sesión más recientemente actualizada si encuentra datos antiguos inconsistentes.
- La cola no descarta silenciosamente eventos no confirmados. Límite: 250.000 eventos pendientes por sesión. Al alcanzarlo se registra un error y se conservan los eventos existentes.
- Los eventos se conservan hasta confirmación; cerrar una sesión no debe borrar eventos pendientes.
- El servicio usa `START_STICKY` para que Android pueda recrearlo tras determinadas muertes del proceso. No garantiza recuperación tras un force-stop explícito del usuario, revocación de permisos ni apagado del dispositivo.

## 5. Ciclo de vida y errores

Estados observables: `idle`, `starting`, `active`, `paused`, `stopping`, `error`.

- **Inicio:** comprobar sesión, permiso preciso y proveedor habilitado; iniciar foreground service; solicitar actualizaciones. La respuesta inmediata del plugin es aceptación, no confirmación de primera posición.
- **Pantalla apagada:** el servicio foreground mantiene la solicitud nativa y un `PARTIAL_WAKE_LOCK` mientras grabación o navegación estén activas. La CPU puede permanecer despierta y consumir más batería; se libera al pausar, detener, fallar o destruir el servicio.
- **WebView recreado:** JavaScript consulta `getStatus()`, recupera primero el borrador IndexedDB y después solicita la cola pendiente.
- **Proceso recreado por Android:** el servicio intenta restaurar la sesión persistida. Los eventos ya almacenados sobreviven.
- **Pausa:** suspender adquisición sin borrar cola ni cambiar el ID de sesión.
- **Parada:** retirar actualizaciones y detener el servicio. No borrar eventos pendientes.
- **Cierre definitivo de sesión:** solo después de procesar y confirmar todos los eventos, guardar el borrador y detener el servicio.
- **Error de permiso/proveedor:** conservar el error en el estado de sesión; no informar éxito operativo.

El cierre seguro existente (`prepareAppExit()`) seguirá usando el proveedor antiguo hasta que el adaptador nativo esté integrado y probado.

## 6. Compatibilidad con el procesamiento actual

El adaptador convertirá cada evento nativo a la estructura que ya consume `onPos()`:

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

Se respetará el timestamp del fix, no el momento de lectura desde SQLite. El procesamiento se realizará secuencialmente y en orden de secuencia. No se confirmará un lote si falla el procesamiento de un evento anterior.

La restauración del borrador debe completarse antes de reproducir eventos pendientes. La deduplicación se apoyará en `sessionId + sequence`, no únicamente en el timestamp.

## 7. Permisos Android

- Reutilizar `ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION`, `FOREGROUND_SERVICE` y `FOREGROUND_SERVICE_LOCATION` ya declarados.
- Declarar el servicio con `android:foregroundServiceType="location"`.
- No añadir `ACCESS_BACKGROUND_LOCATION` automáticamente. El inicio se realizará desde una actividad visible, cumpliendo las restricciones de inicio de FGS de ubicación.
- No añadir `FOREGROUND_SERVICE_CONNECTED_DEVICE`: corresponde a una posible fase BLE, no al servicio GPS.
- El flujo de permisos existente de SENDA debe completarse antes de invocar `start`.

## 8. Estrategia de validación

**Pruebas automatizadas y validación CI — 11 de diciembre de 2026:**
1. La suite completa `npm test`: **1135 pruebas aprobadas, 0 fallidas**.
2. `npm run build`: preparación web y sincronización Capacitor correctas.
3. `npm run test:browser`: smoke de navegador offline correcto.
4. `assembleDebug`: compilación APK Android correcta.
5. El APK debug se publicó como artefacto `senda-mtb-debug-apk` en la ejecución [GitHub Actions #48826125899](https://github.com/emiliopousada-svg/senda-mtb/actions/runs/48826125899).

El artefacto generado es una APK **debug** de `0.2.124-debug`, con identificador Android diferenciado (`.debug`) y configuración del workflow apuntando a *staging*. No es una APK release firmada ni debe sustituir la versión de producción.

**Validación todavía pendiente:**
1. Ejecutar `connectedDebugAndroidTest`; los tests instrumentados SQLite están en el repositorio, pero el workflow CI actual no los ejecuta.
2. Probar en móvil real la continuidad con pantalla bloqueada, silencio GPS de 45 segundos y recuperación, pausa/reanudación, seguimiento de ruta durante pausa, cierre seguro y recreación de WebView/proceso.
3. Comparar distancia, timestamps, precisión, tramos, altitud y borrador restaurado frente al flujo anterior.
4. Revisar el manifiesto release y las restricciones de los fabricantes. `START_STICKY` no garantiza continuidad tras force-stop, revocación del permiso o apagado del dispositivo.

La CI valida la compilación y el comportamiento automatizado, pero no sustituye las pruebas físicas de GPS ni certifica la continuidad bajo todas las políticas de batería de Android.

## 9. Criterios para retirar el proveedor antiguo

No se elimina `navigator.geolocation`, `MtbGpsBackground` ni el plugin actual hasta cumplir:
- Paridad funcional en pruebas existentes y nuevas.
- Cola recuperable y ACK sin pérdida ni duplicación.
- Cierre seguro con parada confirmada.
- Pruebas físicas satisfactorias en rutas reales y pantalla bloqueada.
- Validación de APK debug y revisión de permisos release.
- Aprobación explícita antes de cualquier retirada o integración en `main`.

**Resultado actual:** base GPS nativa aislada, endurecimiento transaccional y pruebas instrumentadas añadidas. No se ha conectado a la grabación ni se ha modificado la lógica GPS actual.

## 11. Integración de GPS nativo y robustez de grabación — 11 de diciembre de 2026

La rama `feature/native-gps-integration` incorpora la integración entre `SendaLocation` y la grabación habitual:

- En Android, una grabación outdoor crea un `nativeGpsSessionId` y utiliza `SendaLocation` como proveedor de posición. El servicio anterior de Background Geolocation y `navigator.geolocation` permanecen para web/PWA, indoor y los estados Android que no pertenecen a la grabación outdoor.
- El puente `app/native-gps.js` lee la cola SQLite por secuencia y entrega cada evento al `onPos()` existente. No traslada a Kotlin los filtros, el cálculo de distancia/desnivel, la pausa automática, el seguimiento de rutas ni las métricas.
- El borrador IndexedDB guarda `nativeGpsSessionId` y `nativeGpsLastSequence`. Cada evento se procesa, se guarda con su checkpoint en el borrador y solo después recibe ACK en SQLite. Si la escritura del borrador falla, el evento permanece pendiente.
- Si Android o el WebView se recrean después de persistir el borrador pero antes del ACK SQLite, el puente reenvía el ACK a partir del cursor duradero antes de volver a leer la cola. Así evita añadir otra vez un punto ya guardado.
- El inicio, pausa, seguimiento y parada se serializan. Al pausar manualmente, el servicio deja de recibir nuevas posiciones y vacía las que llegaron antes de la pausa. El seguimiento de una ruta puede continuar mientras la grabación está pausada, sin añadir esos fixes al track grabado.
- Al restaurar un borrador, el servicio se pausa antes de mostrar la decisión de recuperación. Si se recupera, se reproducen las posiciones pendientes; si se descarta, se detiene y elimina la sesión local. También se limpian sesiones huérfanas cuando no existe borrador.
- Los métodos operativos del plugin `SendaLocation` funcionan en APK release; el panel de diagnóstico conserva su restricción a builds debug.
- Si el servicio nativo no consigue iniciarse, la aplicación no arranca simultáneamente el watcher antiguo: mantiene el borrador y pausa la grabación para evitar una falsa sensación de seguimiento.
- `SendaLocationService` mantiene un watchdog nativo de 45 segundos. El `PARTIAL_WAKE_LOCK` permite que el `Handler` del servicio siga ejecutándose durante el sueño profundo mientras hay seguimiento activo. Al no haber posiciones, vuelve a solicitar actualizaciones en el mismo servicio y sesión; no crea un segundo proveedor.
- Grabación y navegación no aplican distancia mínima entre actualizaciones, evitando que el umbral de 6 m de navegación se interprete como pérdida de señal cuando el usuario está quieto.
- El puente JavaScript no intenta iniciar un FGS de ubicación cuando detecta que Android lo detuvo y la app está en segundo plano. Conserva los eventos nativos y reintenta al volver al foreground; el reinicio espontáneo del servicio queda a cargo del sistema (`START_STICKY`) y está sujeto a las políticas del dispositivo.

### Validación pendiente antes de considerar estable la integración

- Suite completa `npm test`, smoke de navegador offline, `npm run build` y `assembleDebug`.
- Pruebas instrumentadas SQLite: persistencia, límites de ACK, bloqueo de sesiones concurrentes y eliminación segura.
- CI ejecuta `connectedDebugAndroidTest` en emulador para validar el wake lock Android, el filtro de distancia del proveedor y la persistencia SQLite. Esto no reproduce ahorro de batería ni las políticas específicas de fabricantes.
- En APK real: pantalla bloqueada, pérdida/restauración de señal, pausa/reanudación manual y automática, seguimiento de ruta durante pausa, cierre seguro y recreación de WebView/proceso.
- Comparar distancia, timestamps, precisión, tramos, altitud y borrador restaurado frente al flujo anterior.
- Revisar el manifiesto release y las restricciones del fabricante. `START_STICKY` no permite garantizar continuidad tras force-stop, revocación del permiso o apagado del dispositivo.

La integración permanece en esta rama. No se ha eliminado el proveedor anterior ni se ha modificado `main`.

