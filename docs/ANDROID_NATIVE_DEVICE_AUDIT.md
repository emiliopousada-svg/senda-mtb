# Auditoría de arquitectura Android nativa — SENDA MTB

**Fecha de revisión:** 16 de diciembre de 2026  
**Rama de referencia:** `main`  
**Versión de la aplicación:** `0.2.139`
**Actualización documental:** 2026-12-25 · **Versión actual contrastada:** `0.2.153`
**Estado:** GPS nativo Android integrado; quedan validaciones físicas prolongadas y por fabricante.

## Seguimiento — 2026-12-20

Este informe conserva su descripción histórica de `0.2.139`. En el `main` de `v0.2.150`, el usuario reporta continuidad offline con pantalla apagada si espera cobertura GPS antes de salir; salir inmediatamente puede fallar. El código comienza cronómetro/sesión antes de un fix fiable y el filtro JavaScript descarta precisión peor que 30 m. Se amplió el margen de silencio antes del primer fix a 120 s y se registra `bestAccuracyM` agregado. No se aportó GPX/Logcat ni se reproduce aquí la prueba física. Véase [GPS_BACKGROUND_OFFLINE_ANALYSIS.md](GPS_BACKGROUND_OFFLINE_ANALYSIS.md).

## 1. Alcance

Esta auditoría describe la arquitectura Android presente en la versión indicada. La interfaz y las reglas deportivas continúan en la aplicación híbrida (HTML/CSS/JavaScript + Capacitor). Los servicios nativos gestionan la adquisición GPS y las integraciones con el dispositivo.

Este documento es una fotografía técnica de `main`; no autoriza cambios funcionales ni sustituye las pruebas físicas.

## 2. GPS nativo Android

### 2.1 Componentes implementados

- **`SendaLocationPlugin`**: plugin Capacitor que expone inicio, cambio de modo, pausa, parada, estado, lectura de eventos y confirmación.
- **`SendaLocationService`**: servicio Android foreground de tipo `location`, responsable de solicitar posiciones mediante Fused Location Provider.
- **`SendaLocationStore`**: persistencia SQLite local de sesión, estado y cola de posiciones.
- **`app/native-gps.js`**: puente JavaScript que consume los eventos por secuencia y los entrega al flujo existente de `onPos()`.
- **`app/recording.js`**: conserva la lógica de grabación, seguimiento, filtros, métricas y recuperación del borrador.

En grabaciones outdoor Android, `SendaLocation` es el proveedor de posiciones. No se debe iniciar en paralelo otro watcher GPS para la misma sesión.

### 2.2 Durabilidad y recuperación

- Cada evento nativo conserva su secuencia, sesión, timestamp original y coordenadas.
- La cola SQLite mantiene los eventos hasta que JavaScript confirma su procesamiento.
- El puente persiste el punto y el checkpoint del borrador IndexedDB antes de confirmar el lote en SQLite.
- Los borradores guardan `nativeGpsSessionId` y `nativeGpsLastSequence`; el formato append-only evita reescribir el bloque parcial de puntos en cada fix.
- Si se recrea el WebView entre la persistencia del borrador y el ACK SQLite, el puente puede reconciliar el checkpoint antes de volver a leer la cola.
- La restauración del borrador precede a la reproducción de eventos pendientes. Una parada explícita desde la notificación no debe provocar un reinicio silencioso.
- Si Android detiene el servicio o se detecta una interrupción durante la grabación, se conserva el borrador y se informa del estado. La reanudación que requiere acción del usuario es explícita.

### 2.3 Pantalla apagada y límites del sistema

El servicio foreground y la notificación persistente permiten mantener la adquisición GPS durante el uso con pantalla apagada. El servicio utiliza un `PARTIAL_WAKE_LOCK` y un watchdog, pero esto no garantiza que cada callback se ejecute puntualmente durante Doze ni que todos los fabricantes mantengan el mismo comportamiento.

No se puede garantizar continuidad tras force-stop, revocación de permisos, apagado del dispositivo o restricciones específicas del fabricante. Tampoco se deben inventar posiciones durante huecos de señal. La aplicación debe conservar los segmentos reales y señalar los intervalos desconocidos.

El reinicio de un servicio de ubicación desde segundo plano está sujeto a las restricciones de Android para foreground services. El retorno de la aplicación al primer plano permite reconciliar el estado y ofrecer la recuperación que corresponda.

## 3. Bluetooth LE

- Dependencia de transporte: `@capacitor-community/bluetooth-le` (versión resuelta en el lockfile: 8.4.0).
- `src/ble.js` adapta el plugin Capacitor y expone la interfaz usada por la aplicación.
- `app/sensors.js` gestiona selección de dispositivos, sesiones, estados, caducidad de lecturas y reconexión.
- Al terminar una actividad, los sensores registrados pueden desconectarse para ahorrar recursos y se reconectan al iniciar la siguiente; los intentos disponen del timeout GATT nativo de 10 segundos.
- Perfiles contemplados: Heart Rate, Cycling Speed and Cadence y Cycling Power.
- La interpretación de muestras y las métricas deportivas permanecen en JavaScript.
- No hay que crear una segunda conexión GATT paralela al plugin actual.

### Reconexión automática

- Los sensores registrados se intentan conectar al iniciar la app. Al comenzar o reanudar una grabación se solicita otra reconexión; si ya hay una conexión en curso, se conserva un reintento rápido para cuando termine.
- La reconexión intenta primero GATT con un timeout de 10 segundos. Si falla durante una actividad, busca el servicio BLE durante un máximo de 4 segundos y solo acepta el `deviceId` registrado; no abre el selector de dispositivos.
- La inicialización de BLE se comparte entre operaciones simultáneas. Si falla la consulta de estado del adaptador, se permite inicializar de nuevo en el siguiente intento.
- Las pruebas de `tests/sensors.test.js`, `tests/ble.test.js` y `tests/recording-lifecycle.test.js` cubren reintentos, descubrimiento por ID exacto, inicialización concurrente y reanudación. No sustituyen la validación con sensores físicos.

La continuidad BLE con pantalla apagada, la recuperación tras apagar/encender Bluetooth y la compatibilidad con distintos sensores requieren validación en dispositivos físicos. El comportamiento de un sensor concreto no debe generalizarse a todos los dispositivos compatibles.

## 4. Permisos y manifiesto Android

La configuración debe conservar, según el flujo y la versión Android:

- `ACCESS_FINE_LOCATION` y `ACCESS_COARSE_LOCATION`.
- `FOREGROUND_SERVICE` y `FOREGROUND_SERVICE_LOCATION`.
- `POST_NOTIFICATIONS` para la notificación del servicio cuando la versión Android lo requiere.
- `WAKE_LOCK` para el bloqueo parcial de CPU.
- Permisos Bluetooth según API Android y funciones utilizadas.

El servicio GPS debe declarar `android:foregroundServiceType="location"`. No se debe añadir `ACCESS_BACKGROUND_LOCATION` ni permisos de foreground service de dispositivos conectados sin una necesidad demostrada, revisión de las restricciones de Android y evaluación de las políticas de Google Play.

La inspección de manifiesto debe repetirse sobre la variante release cuando cambien plugins, SDK o configuración.

## 5. Validación registrada

Validación automatizada de `main` basada en la versión `0.2.139`:

| Comprobación | Resultado registrado |
|---|---|
| `npm test` | 1.217 pruebas aprobadas. |
| `npm run build` | Completado correctamente. |
| `npm run test:browser` | Completado correctamente. |
| `npm audit --audit-level=high` | 0 vulnerabilidades. |

Estas comprobaciones automatizadas no certifican el comportamiento físico del GPS o BLE durante varias horas, Doze ni las restricciones particulares de cada fabricante.

## 6. Matriz de validación física pendiente

1. Grabación outdoor durante 30 minutos y 2 horas con pantalla bloqueada.
2. Cambios entre primer plano y segundo plano, alternancia de aplicaciones y recreación del WebView.
3. Pérdida y recuperación de señal GPS, túneles, paradas prolongadas y huecos temporales.
4. Pausa y reanudación manual y automática; seguimiento de ruta durante una pausa de grabación.
5. Cierre del proceso, recuperación del borrador y deduplicación de eventos pendientes.
6. Detención desde la notificación, revocación de permisos y prueba de los límites de reinicio de foreground services.
7. Ahorro de batería, Doze y distintos fabricantes Android.
8. Sensores BLE reales: pulso, velocidad/cadencia y potencia; desconexión, reconexión y apagado/encendido de Bluetooth.
9. Revisión del manifiesto y permisos en APK release.

Registrar para cada prueba el modelo del dispositivo, versión Android, configuración de batería, duración, incidencias y resultado. No declarar cobertura física completa hasta ejecutar y documentar esta matriz.

## 7. Referencias internas

- [Contrato de GPS nativo](GPS_NATIVE_CONTRACT.md): API, secuencias, cola SQLite, checkpoint, recuperación y permisos.
- [Plan de pruebas](../TEST_PLAN.md): cobertura automatizada y criterios de aceptación.
- [Seguridad y privacidad](../SECURITY_AND_PRIVACY.md): permisos, datos de ubicación y tratamiento de cuenta.
- [Arquitectura](../ARCHITECTURE.md): capas, persistencia y servicios de la aplicación.
