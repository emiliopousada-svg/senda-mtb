# Auditoría de arquitectura Android nativa — SENDA MTB

**Fecha:** 11 de diciembre de 2026  
**Rama:** `feature/native-device-architecture`  
**Base:** `main`, versión 0.2.135, revisada después de retirar la modalidad virtual.
**Estado:** auditoría estática y baseline local completados.

## 1. Alcance y garantías

El objetivo es mantener la interfaz y las funciones generales en la aplicación híbrida (HTML/CSS/JavaScript + Capacitor) y trasladar progresivamente a Android/Kotlin la adquisición y gestión de dispositivos: GPS, sensores BLE y su ciclo de vida en segundo plano.

Fuera de alcance: rediseño visual, cambios de producto, PocketBase, autenticación, privacidad, pagos, mapas y lógica de comunidad. No se debe cambiar ni integrar nada en `main`. No eliminar las implementaciones actuales hasta que exista sustitución probada y comparada.

La rama se creó desde `main`. Posteriormente se añadieron únicamente cambios documentales de auditoría y validación; no hay cambios funcionales en esta fase.

## 2. Arquitectura actual verificada

### 2.1 GPS

- En primer plano, `app/gps.js` usa `navigator.geolocation.watchPosition()` y `getCurrentPosition()`. Es geolocalización del WebView, no una API Kotlin propia.
- En grabación o seguimiento de ruta, `app/recording.js` crea `MtbGpsBackground` y utiliza el plugin `@capacitor-community/background-geolocation`.
- `app/gps-background.js` coordina el watcher nativo, el cambio de modo, el watchdog de silencio (45 s), recuperación con esperas de 2/5/15 s, limpieza de watchers y avisos.
- El plugin Android usa `FusedLocationProviderClient` y un servicio foreground con notificación. Su servicio actual está ligado a la actividad: en `onUnbind()`, elimina las actualizaciones y detiene el servicio cuando la actividad deja de estar vinculada tras la muerte de la aplicación. Por tanto, el servicio actual no constituye por sí solo un registrador autónomo que garantice continuar y conservar datos si muere el proceso/WebView.
- Las posiciones nativas se convierten en JavaScript al formato `coords/timestamp` y se envían a `onPos()` en `app/gps.js`.
- `onPos()` contiene lógica crítica: validación de coordenadas y precisión, progreso de ruta, giros y desvíos, rumbo, velocidad GPS derivada, velocidad BLE preferente, pausa automática, separación de tramos ante huecos, filtro de puntos, distancia, elevación y captura de métricas de sensores.
- Los puntos de ruta y el estado de grabación se mantienen en JavaScript. Los borradores se persisten en IndexedDB mediante `DB.kvSaveDraft()`, con bloques de puntos, POI y muestras de sensores.
- El cierre seguro (`prepareAppExit()`) pausa y guarda el borrador, intenta retirar la ubicación compartida y espera a que se detenga el watcher. El nuevo módulo tendrá que integrarse en ese protocolo y devolver confirmación/error real al puente.

**Conclusión GPS:** ya existe adquisición nativa para segundo plano, pero la autoridad de la sesión, el procesamiento de posiciones y la persistencia siguen dependiendo del WebView. El objetivo debe ser una única fuente nativa de posiciones en primer y segundo plano y una cola local duradera para poder entregar/reproducir eventos al volver el puente JavaScript. No se debe ejecutar simultáneamente el watcher antiguo y el nuevo.

### 2.2 Bluetooth BLE

- Dependencia actual: `@capacitor-community/bluetooth-le` `^8.3.0`.
- `src/ble.js` usa el transporte Android BLE del plugin Capacitor; implementa en JavaScript sesiones por dispositivo, canales por característica, suscripciones, notificaciones y limpieza de conexiones.
- `app/sensors.js` mantiene el registro de dispositivos en `localStorage`, estados, generaciones para invalidar conexiones antiguas, reconexión exponencial (5/10/20/30 s), caducidad de lecturas y estado de interfaz.
- Sensores contemplados: pulsómetro (Heart Rate), velocidad/cadencia (Cycling Speed and Cadence) y potencia (Cycling Power).
- La interpretación de muestras y la lógica deportiva siguen en JavaScript: BPM y contacto, rollover de revoluciones y event time CSC, cálculo de cadencia/velocidad y prioridad de velocidad BLE fresca frente a GPS.
- En web existe una vía Web Bluetooth para pulsómetro; los demás sensores se reservan a la app Android.
- Al finalizar una salida, `sensorsDisconnectForIdle()` desconecta los sensores sin borrar la preferencia del usuario.

**Conclusión BLE:** el transporte GATT ya es nativo, pero el gestor de sesión, la reconexión, las suscripciones y el procesamiento dependen del WebView. Para conexiones robustas con pantalla apagada o WebView recreado, hay que estudiar un gestor nativo con ciclo de vida propio y eventos recuperables. No se debe crear una segunda conexión GATT paralela al plugin actual.

### 2.3 Plugins Android propios

`MainActivity.java` registra actualmente `BatteryInfoPlugin`, `LocationSettingsPlugin` y `ScreenControlPlugin`. No existe todavía un plugin propio de SENDA que sea propietario de la sesión GPS/BLE.

- `LocationSettingsPlugin` comprueba permisos y servicios de ubicación y permite abrir ajustes; no es el motor de posicionamiento.
- `ScreenControlPlugin` mantiene la pantalla encendida con `FLAG_KEEP_SCREEN_ON` y controla el brillo. Eso no equivale a un `PARTIAL_WAKE_LOCK` de CPU.
- `src/native-app.mjs` concentra integraciones Capacitor de aplicación, almacenamiento seguro, compartir y botones/URLs; no registra un gestor GPS/BLE propio.
- `capacitor.config.json` utiliza `android.useLegacyBridge: true`, necesario para el plugin actual de background geolocation.

### 2.4 Configuración Android y manifiesto fusionado

- `minSdkVersion = 24`, `compileSdkVersion = 36`, `targetSdkVersion = 36`.
- Se ejecutó localmente `:app:processDebugMainManifest` con resultado `BUILD SUCCESSFUL`.
- El manifiesto fusionado de debug contiene ubicación coarse/fine, `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_LOCATION`, `POST_NOTIFICATIONS`, `WAKE_LOCK`, Bluetooth legacy limitado a API 30, `BLUETOOTH_SCAN` con `neverForLocation` y `BLUETOOTH_CONNECT`.
- El servicio `com.equimaps.capacitor_background_geolocation.BackgroundGeolocationService` aparece declarado con `android:foregroundServiceType="location"`.
- También aparecen `INTERNET`, `ACCESS_NETWORK_STATE`, permisos de almacenamiento limitados por versión, `RECEIVE_BOOT_COMPLETED` y `SCHEDULE_EXACT_ALARM`. Estos dos últimos deben atribuirse y justificarse por plugin/funcionalidad antes de cualquier limpieza; no eliminarlos sin rastrear su origen.
- `android.hardware.bluetooth_le` aparece con `required="false"`, por lo que BLE es opcional; también aparece la característica GPS.
- El manifiesto fusionado no contiene `FOREGROUND_SERVICE_CONNECTED_DEVICE`. No se añade ahora: solo se valorará si el diseño futuro usa un servicio foreground de tipo `connectedDevice` para BLE.
- No se debe añadir automáticamente `ACCESS_BACKGROUND_LOCATION`: el flujo actual inicia el watcher desde la actividad visible y usa un foreground service. Cualquier cambio de permiso requiere revisar el flujo real, las versiones Android y la política de Google Play.

## 3. Riesgos y decisiones de diseño

1. **Proceso/WebView destruido:** el plugin de ubicación actual limpia watchers al perder el vínculo con la actividad. Un futuro servicio autónomo debe tener una política explícita para continuar, detenerse o recuperarse y no depender de que el WebView permanezca vivo.
2. **Pérdida de eventos entre nativo y JavaScript:** no basta con emitir callbacks Capacitor. El módulo debe almacenar localmente los eventos hasta confirmar su recepción/procesamiento. Propuesta: identificador de sesión, secuencia monotónica, timestamp original y cola persistente (Room/SQLite o equivalente).
3. **Una sola autoridad GPS:** un único proveedor debe entregar posiciones tanto en foreground como background. Evitar simultanear `navigator.geolocation`, el plugin antiguo y el servicio nuevo.
4. **Compatibilidad de datos:** mantener el formato de puntos, separadores de tramo, precisión, timestamps, velocidad, altitud y muestras de sensores para no romper rutas, borradores, estadísticas, exportación ni corrección de elevación.
5. **Una sola conexión GATT por dispositivo/característica:** migrar sin duplicar conexiones, notificaciones ni callbacks. Conservar la selección de dispositivos y el registro existente.
6. **Cierre seguro:** el puente debe permitir iniciar/parar y confirmar el estado del servicio. El cierre no puede informar éxito si quedan servicios activos o datos sin persistir.
7. **Permisos y Play Store:** validar permisos y tipos de foreground service contra target SDK 36 y el caso de uso; no pedir permisos innecesarios.
8. **Batería y fabricantes:** medir en dispositivos reales, con pantalla bloqueada, ahorro de batería y restricciones del fabricante. Ningún servicio puede prometer sobrevivir a un force-stop del usuario o a todas las políticas de ahorro de todos los fabricantes.

## 4. Arquitectura objetivo propuesta

Mantener la interfaz híbrida y las reglas de negocio visibles. Añadir una capa Android propia:

- `SendaLocationPlugin`: API Capacitor para permisos/estado, inicio, pausa, reanudación, parada, estado y lectura/confirmación de eventos GPS.
- `SendaLocationService`: servicio foreground de ubicación con Fused Location Provider, propietario único del watcher.
- `SendaBlePlugin` + `SendaBleManager`: selección, conexión, desconexión, suscripciones, reconexión y estado BLE con un único GATT por sensor.
- Persistencia nativa de eventos pendientes para reentrega tras recreación del WebView.
- Adaptadores JavaScript temporales para traducir los eventos al contrato que ya consumen `onPos()`, `onSensorValue()` y el sistema de borradores.

No mover de entrada a Kotlin las reglas de negocio de mapas, navegación, filtros deportivos, estadísticas o almacenamiento de rutas. Primero se mueve la adquisición/gestión de hardware; las transformaciones se conservan hasta que exista una razón medida para migrarlas.

## 5. Plan de migración seguro

### Fase 0 — Auditoría y contratos
- Inventario de permisos, dependencias, eventos, estados, pruebas y ciclo de vida.
- Definir contrato Capacitor y estrategia de cola persistente.
- No modificar lógica funcional.

### Fase 1 — Pruebas de referencia
- Ejecutar la suite completa en la rama y registrar resultados.
- Añadir pruebas de contrato y pruebas instrumentadas Android antes de cambiar proveedores.
- Registrar comportamiento real del APK con GPS y sensores físicos.

### Fase 2 — GPS nativo unificado
- Implementar servicio/puente en paralelo detrás de una activación de desarrollo.
- Comparar posiciones, timestamps, precisión, distancia, tramos, altitud y recuperación con el sistema actual.
- Validar pantalla bloqueada, cambio de foreground/background, proceso recreado y cierre seguro.
- Solo tras equivalencia demostrada, retirar el proveedor anterior en esta rama.

### Fase 3 — BLE nativo con ciclo de vida propio
- Migrar primero un sensor y después el resto.
- Preservar selección, IDs, registro, características estándar, parseo, rollover, métricas y caducidad.
- Validar reconexión y continuidad durante una salida real con pantalla bloqueada.
- Eliminar el adaptador antiguo solo después de comprobar que no queda ninguna conexión duplicada.

### Fase 4 — Validación integral
- Rutas largas, pausas, reanudaciones, varios sensores, pérdida de señal, Bluetooth apagado, GPS denegado, permisos revocados, batería baja y cierre.
- APK debug de prueba; no publicar ni integrar en main hasta aprobación explícita.

## 6. Cobertura de pruebas localizada

Conteo estático de pruebas declaradas en los archivos actuales (no equivale a haberlas ejecutado):

| Suite | Casos |
|---|---:|
| `tests/gps-background.test.js` | 21 |
| `tests/gps-location-settings.test.js` | 13 |
| `tests/recording-lifecycle.test.js` | 76 |
| `tests/sensors.test.js` | 23 |
| `tests/ble.test.js` | 5 |
| **Total** | **138** |

La cobertura existente es especialmente útil para preservar el comportamiento de watchdog GPS, recuperación, pausa/reanudación, borradores, finalización, sensores, rollover CSC y carreras de conexión. Faltan pruebas instrumentadas Android y pruebas físicas de larga duración para demostrar comportamiento real del servicio y BLE en segundo plano.

## 7. Fuentes técnicas externas revisadas

- Plugin Background Geolocation, README y changelog: https://github.com/capacitor-community/background-geolocation
- Implementación Android del servicio del plugin (incluye el comportamiento de `onUnbind()`): https://github.com/capacitor-community/background-geolocation/blob/master/android/src/main/java/com/equimaps/capacitor_background_geolocation/BackgroundGeolocationService.java
- Plugin Bluetooth LE y guía Android: https://github.com/capacitor-community/bluetooth-le
- Discusión del plugin BLE sobre continuidad mediante foreground service: https://github.com/capacitor-community/bluetooth-le/issues/643

## 8. Resultado de auditoría y estado actual

La base híbrida es aprovechable y no requiere reescritura completa. La integración GPS nativa ya forma parte de `main`; la propiedad de la sesión, la cola SQLite y el checkpoint permanecen fuera del ciclo de vida del WebView.

La aplicación conserva el proveedor legado para web/PWA y los estados Android que no usan la grabación outdoor nativa. El servicio Kotlin, el puente JavaScript y la persistencia SQLite están integrados con el flujo de grabación.

### Validaciones de la revisión actual

| Validación | Resultado |
|---|---|
| `npm test` | Correcto; 1.173 pruebas aprobadas. |
| `npm run build` | Correcto; preparó `www` 0.2.135 y `npx cap sync` sincronizó los 7 plugins Android. |
| `npm run test:browser` | Correcto; el smoke test offline terminó sin errores de navegador. |
| `npm audit --audit-level=high` | Correcto; 0 vulnerabilidades. |
| `assembleDebug` | La compilación local y la CI han generado el APK debug correctamente. |

Este resultado demuestra compilación y cobertura automatizada. No demuestra por sí solo continuidad física con pantalla bloqueada, proceso destruido, WebView recreado o restricciones de batería; esas pruebas requieren dispositivo Android real.

## 9. Revisión complementaria de versiones y ciclo de vida

- `package-lock.json` fija `@capacitor-community/background-geolocation` en **1.3.1** y `@capacitor-community/bluetooth-le` en **8.3.0**. Las declaraciones con caret de `package.json` no cambian lo que instala una ejecución reproducible de `npm ci`: manda la versión resuelta en el lockfile.
- La publicación 1.3.1 del plugin GPS declara compatibilidad con Capacitor 8 y mantiene la configuración `android.useLegacyBridge: true` y la notificación persistente para el uso Android en segundo plano. La inspección del servicio Android muestra que `onUnbind()` elimina los callbacks de ubicación y llama a `stopSelf()`; el diagnóstico de dependencia de la actividad sigue siendo aplicable a esa implementación.
- La versión BLE fijada, 8.3.0, tiene un riesgo documentado de estado GATT obsoleto cuando el Bluetooth se apaga o el subsistema Bluetooth pierde el proceso: pueden faltar eventos de desconexión y el plugin conservar un dispositivo como conectado. La versión 8.4.0, publicada posteriormente, incorpora en su changelog una corrección para descartar conexiones cuando Bluetooth se apaga y emitir la desconexión una sola vez. **No se ha actualizado la dependencia**; antes de escribir un gestor BLE propio, conviene probar en una rama aislada la actualización 8.4.0 y sus efectos en Wahoo, reconexión, varios sensores y pruebas existentes. Es una alternativa de menor alcance que puede corregir parte del problema sin reescribir todo el transporte.
- `MainActivity.onDestroy()` limpia recursos de interfaz/listeners y llama a `super.onDestroy()`. `SendaLocationStore` conserva la sesión y la cola GPS fuera del WebView, mientras `ScreenControlPlugin` mantiene la pantalla encendida pero no sustituye el mecanismo de servicio para conservar CPU.
- La auditoría del manifiesto fusionado de debug confirma el servicio de ubicación y los permisos indicados en §2.4. El resultado corresponde a la variante debug generada localmente; conviene repetir la inspección sobre release si se cambia la configuración o se prepara una publicación.

**Siguiente orden técnico:** (1) completar pruebas físicas de continuidad, batería y recuperación; (2) validar el manifiesto release; (3) evaluar por separado la actualización BLE 8.4.0 antes de decidir si hace falta un gestor BLE propio.


## 10. Integración del GPS nativo

La integración Kotlin está conectada al flujo de grabación JavaScript:

- `SendaLocationPlugin.kt`: API Capacitor `SendaLocation` con `start`, `setMode`, `stop`, `getStatus`, `getPendingEvents` y `acknowledgeEvents`.
- `SendaLocationService.kt`: servicio foreground Android de tipo `location`, con Fused Location Provider y notificación persistente.
- `SendaLocationStore.kt`: SQLite local para sesión y cola de posiciones con secuencia creciente, timestamp original y confirmación explícita.
- Registro del plugin en `MainActivity`, declaración del servicio en el manifiesto y configuración Kotlin del módulo Android.

**Alcance actual:** `app/native-gps.js` consume la cola SQLite y entrega los fixes al flujo existente de `onPos()`. El proveedor antiguo permanece disponible para web/PWA y escenarios Android que no usan la sesión nativa. No se ha eliminado ni cambiado el plugin antiguo ni se han añadido permisos Android nuevos.

**Validación:** la integración compila y dispone de pruebas automatizadas de cola, ciclo de vida y bridge. Permanecen pendientes las pruebas físicas de pantalla apagada, Doze, pérdida de señal y restricciones de batería específicas de fabricante.

El siguiente paso es ejecutar esas pruebas físicas antes de retirar el proveedor legado.
