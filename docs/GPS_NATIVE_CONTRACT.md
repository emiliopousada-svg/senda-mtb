# Contrato de GPS nativo — SENDA MTB

**Rama:** `feature/native-device-architecture`  
**Estado:** diseño previo a implementación; no modifica el proveedor GPS actual.

## 1. Objetivo y límites

Trasladar a Android/Kotlin la propiedad del proveedor de ubicación y la conservación temporal de sus eventos, manteniendo en JavaScript la lógica deportiva y de rutas que hoy ejecuta `onPos()`.

En esta primera fase no se cambia:
- `navigator.geolocation`, `MtbGpsBackground` ni `app/gps-background.js`.
- El formato de puntos de ruta, filtros, pausas automáticas, distancia, elevación, desvíos, velocidad o estadísticas.
- IndexedDB, borradores, PocketBase, ubicación compartida, permisos o BLE.
- El comportamiento web/PWA.

El servicio nuevo no se activa automáticamente ni se convierte todavía en proveedor de SENDA. Se implementará primero como capacidad nativa aislada y solo se conectará a la grabación después de validar el contrato y el APK.

## 2. Componentes propuestos

- **`SendaLocationPlugin`**: plugin Capacitor que expone operaciones al WebView.
- **`SendaLocationService`**: servicio Android foreground de tipo `location`, responsable de solicitar posiciones a Fused Location Provider.
- **`SendaLocationStore`**: persistencia SQLite local de sesión, estado y cola de posiciones.
- **Adaptador JavaScript (fase posterior)**: consume eventos pendientes en orden, los convierte al objeto `Position` compatible con `onPos()` y confirma su procesamiento.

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
- `recording` usa precisión alta y distancia mínima 0 m, equivalente al modo actual de grabación.
- `following` usa el filtro de distancia acordado para seguimiento sin grabación.
- El servicio valida permisos y disponibilidad del proveedor antes de confirmar el inicio.
- El servicio publica la notificación foreground antes de solicitar actualizaciones de ubicación.

### Cambio de modo y pausa

```js
await SendaLocation.setMode({
  sessionId,
  mode: 'recording', // o 'following'
  paused: false
});
```

La operación actualiza precisión/filtro sin abrir un segundo cliente de ubicación. La pausa suspende la adquisición de puntos de grabación; la decisión de mantener seguimiento de una ruta debe expresarse como modo `following`, no inferirse de variables internas de Android.

### Estado

```js
const status = await SendaLocation.getStatus();
```

Devuelve como mínimo:
- `active`, `sessionId`, `mode`, `paused`.
- `lastSequence`, `pendingCount`.
- `lastFixAt`, `lastError` y estado de permisos/proveedor cuando esté disponible.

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

La lectura no elimina ni confirma nada. Se limita el tamaño de lote para evitar bloquear el WebView.

### Confirmación de procesamiento

```js
await SendaLocation.acknowledgeEvents({
  sessionId,
  throughSequence
});
```

JavaScript solo confirma después de haber procesado correctamente cada evento anterior o igual a `throughSequence`. La confirmación es idempotente y nunca puede borrar eventos de otra sesión. Si el WebView se cierra antes de confirmar, los eventos siguen pendientes para la siguiente lectura.

## 4. Modelo de datos y durabilidad

- SQLite es la fuente de verdad de la cola nativa; no se depende de memoria del servicio ni de callbacks Capacitor para conservar posiciones.
- Cada posición recibe una secuencia creciente y única, además del timestamp original del proveedor.
- La inserción de cada evento se confirma en base de datos antes de considerarlo entregable.
- La sesión activa y su modo se guardan de forma persistente para que el servicio pueda reconstruirse tras la muerte del proceso.
- El servicio usa reinicio del sistema (`START_STICKY`) como mecanismo de recuperación cuando Android recrea un servicio terminado por presión de memoria. No garantiza recuperación tras un force-stop explícito del usuario, revocación de permisos ni apagado del dispositivo.
- La cola no descarta silenciosamente eventos no confirmados. Se establece un límite de seguridad de 250.000 eventos pendientes; si se alcanza, el servicio registra un error de capacidad, deja de aceptar nuevas posiciones y conserva los datos existentes. Se debe comunicar el error a la interfaz.
- Los eventos se conservan hasta confirmación; al cerrar una sesión correctamente se exige que la capa JavaScript haya procesado/confirmado la cola antes de borrar su metadato.

## 5. Ciclo de vida y errores

Estados observables: `idle`, `starting`, `active`, `paused`, `stopping`, `error`.

- **Inicio:** comprobar sesión, permiso preciso y proveedor habilitado; iniciar foreground service; solicitar actualizaciones; confirmar estado activo.
- **Pantalla apagada:** el servicio foreground sigue siendo propietario de las actualizaciones. No depende del ciclo de vida del WebView.
- **WebView recreado:** JavaScript consulta `getStatus()`, recupera primero el borrador IndexedDB y después solicita la cola pendiente.
- **Proceso de la app recreado por Android:** el servicio intenta restaurar la sesión persistida y reanudar el proveedor. Los eventos ya almacenados sobreviven.
- **Pausa:** detener/suspender adquisición según el modo solicitado, sin borrar cola ni cambiar el ID de sesión.
- **Parada:** retirar actualizaciones, detener el servicio y confirmar que ya no está activo. No borrar eventos pendientes.
- **Cierre definitivo de sesión:** solo después de procesar y confirmar todos los eventos, guardar el borrador y detener el servicio.
- **Error de permiso/proveedor:** devolver error estructurado; no informar éxito ni ocultar la causa.

El cierre seguro existente (`prepareAppExit()`) seguirá usando el proveedor antiguo hasta que el adaptador nativo esté integrado y probado. En la futura integración, el cierre deberá esperar parada confirmada y cola procesada antes de dar éxito.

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

La restauración del borrador debe completarse antes de reproducir eventos pendientes, para evitar que posiciones antiguas se añadan a un estado vacío o a una sesión distinta. La deduplicación se apoyará en `sessionId + sequence`; no se usará únicamente el timestamp, que puede repetirse o llegar desordenado.

## 7. Permisos Android

- Reutilizar `ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION`, `FOREGROUND_SERVICE` y `FOREGROUND_SERVICE_LOCATION` ya declarados y presentes en el manifiesto fusionado de debug.
- Declarar el servicio con `android:foregroundServiceType="location"`.
- No añadir `ACCESS_BACKGROUND_LOCATION` automáticamente. El inicio se realizará desde una actividad visible, cumpliendo las restricciones de inicio de FGS de ubicación.
- No añadir `FOREGROUND_SERVICE_CONNECTED_DEVICE`: corresponde a una posible fase BLE, no al servicio GPS.
- El servicio no solicita permisos runtime por su cuenta; el flujo de permisos existente de SENDA debe completarse antes de invocar `start`.

## 8. Estrategia de validación

1. Compilar plugin y servicio sin conectarlos a la grabación actual.
2. Probar inicio, estado, pausa, reanudación, parada y errores de permisos.
3. Generar posiciones de prueba y verificar orden, persistencia, lectura repetida y ACK idempotente.
4. Forzar recreación del WebView y comprobar que la cola permanece.
5. Probar en móvil real con pantalla bloqueada, pérdida/restauración de señal, GPS desactivado, permiso revocado y proceso recreado.
6. Solo entonces crear el adaptador JS detrás de una activación de desarrollo y hacer pruebas A/B en salidas separadas. No mantener dos proveedores GPS activos en paralelo.
7. Comparar distancia, timestamps, precisión, tramos, altitud, pausa automática, velocidad y borradores antes de permitir que el servicio nuevo sea el proveedor único.

## 9. Criterios para retirar el proveedor antiguo

No se elimina `navigator.geolocation`, `MtbGpsBackground` ni el plugin actual hasta cumplir todos estos puntos:
- Paridad funcional en pruebas existentes y nuevas.
- Cola recuperable y ACK sin pérdida ni duplicación.
- Cierre seguro con parada confirmada.
- Pruebas físicas satisfactorias en rutas reales y pantalla bloqueada.
- Validación de APK debug y revisión de permisos release.
- Aprobación explícita antes de cualquier retirada o integración en `main`.

**Resultado de este documento:** contrato propuesto para implementar el módulo nativo aislado. No se han cambiado archivos funcionales, dependencias, permisos, configuración, backend ni comportamiento de SENDA.
