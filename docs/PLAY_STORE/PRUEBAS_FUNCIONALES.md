# Pruebas funcionales y automatizadas

## Validación de `v0.2.154`

**Fecha:** 2026-12-28

- `npm test`: 1.354 pruebas aprobadas, 0 fallidas.
- `npm run test:browser`: smoke offline aprobado, inicialización de la app sin errores de navegador.
- `npm audit --audit-level=high`: 0 vulnerabilidades.
- `npm run prepare-web`: completado para producción.
- `npm run build`: falló en `npx cap sync` localmente con Node 26.15.1 al llamar a `os.userInfo()` (`uv_os_get_passwd: ENOMEM`). El workflow usa Node 22 y debe confirmar el build.
- La generación firmada del APK/AAB queda pendiente del workflow de la etiqueta.
- No se ha realizado una prueba física, no se verificó login con cuenta real y el AAB aún no se ha subido a Play Console.

Las notas de esta versión están en [RELEASE_NOTES_0.2.154.md](../RELEASE_NOTES_0.2.154.md).

## Revisión documental actual — `v0.2.153`

> Registro histórico de validación documental de la versión anterior.

**Fecha:** 2026-12-25

El `CHANGELOG.md` registra para `0.2.153` una suite de 1.349 pruebas aprobadas, el smoke offline y el build web/Capacitor completados. Esta revisión documental no reejecuta esos comandos; los límites históricos también siguen vigentes: no hay login real, AAB firmado local ni prueba física.

Las notas de esta versión están en [RELEASE_NOTES_0.2.153.md](../RELEASE_NOTES_0.2.153.md).

## Validación local de `v0.2.150`

| Comando | Resultado | Límite |
|---|---|---|
| `npm test` | **1.334 pruebas aprobadas, 0 fallidas**. | Suite Node; no prueba hardware ni servicios externos. |
| `npm audit --audit-level=high` | **0 vulnerabilidades**. | Auditoría npm; no equivale a revisión de todos los componentes nativos. |
| `node scripts/run-android-gradle.js --version` | Gradle Wrapper **8.13** disponible y ejecutable. | Verifica el wrapper, no firma ni publica una release. |
| `npm run test:browser` | Smoke offline aprobado: inicialización de la app sin errores de navegador. | No prueba GPS Android ni servicios reales. |
| `npm run build` | Build web y sincronización Capacitor completados para `0.2.150`. | No genera ni publica una release. |
| `node scripts/run-android-gradle.js :app:testDebugUnitTest assembleDebug` | **BUILD SUCCESSFUL**; APK debug compilado con Gradle Wrapper 8.13; pruebas JVM Android correctas/up-to-date. | No es AAB firmado ni prueba física. |

No se ha conectado un teléfono ni se ha reproducido la grabación GPS física; la observación descrita en [GPS_Y_GRABACION.md](GPS_Y_GRABACION.md) sigue pendiente de evidencia del dispositivo. El workflow de la etiqueta genera y firma APK/AAB para GitHub Release; no se ha subido el AAB a Play Console.

**Auditoría:** 2026-12-17 · **Versión:** `0.2.141` · **Rama de trabajo:** `audit/google-play-remediation-2026-12-17` · **Base:** `a0851e6fce8bd4d1da6b9b08fa6ff11b51302662`

## Reejecución en la rama de remediación — 2026-12-17

| Comando | Resultado | Límite |
|---|---|---|
| `node --test tests/gps-location-settings.test.js tests/account-deletion-web.test.js tests/account-delete-client.test.js tests/safety.test.js` | 48 pruebas aprobadas, 0 fallidas. | Prueba lógica de consentimiento, borrado web/cliente y uso SOS; no prueba un servidor público. |
| `npm test` | 1.246 aprobadas, 0 fallidas; proceso `0`. | Suite de Node, no hardware ni servicios externos. |
| `npm run test:browser` | Aprobado: `Offline browser smoke passed: app initialization completed without browser errors.` | El smoke acepta explícitamente «Ahora no» para comprobar que la app sigue navegable; no concede permiso ni prueba GPS. También completa el formulario web contra respuestas PocketBase simuladas, sin contactar el servidor real. La primera ejecución quedó bloqueada por el nuevo modal y se adaptó el smoke. |
| `npm run build` | Aprobado; `www` generado y `npx cap sync` completado. Se comprobó que la página, CSS y JS web de eliminación se copian al paquete. | No publica el recurso en el hosting del servidor. |
| `:app:assembleDebug` en `android` | `BUILD SUCCESSFUL`; APK debug generado. | No es AAB de producción ni prueba física. |

No se inspeccionó ni se cambió el manifiesto/permisos. No se ejecutó staging ni se enviaron datos al servidor desplegado. No hay teléfono físico conectado y no se aportaron vídeos.

## Ejecuciones realizadas en esta auditoría

| Fecha/hora local | Comando / acción | Resultado exacto | Alcance / límite |
|---|---|---|---|
| 2026-12-17 17:18 +01:00 | `npm test` (`node --test`) | **1.236 pruebas, 1.236 aprobadas, 0 fallidas**; duración informada por Node: 7.462,6519 ms; proceso terminó con código 0. | Verifica la lógica cubierta por `tests/`; no prueba dispositivos, PocketBase desplegado, proveedores externos ni ficha Play. |
| 2026-12-17 | `npm run test:browser` | **Aprobado**: `Offline browser smoke passed: app initialization completed without browser errors.` | Smoke de navegador con requests externos bloqueados y modo offline simulado; no equivale a una prueba Android ni a la operación real de GPS. |
| 2026-12-17 | `:app:assembleDebug` desde `C:\senda-mtb\android` | **BUILD SUCCESSFUL**, 12 s; generó paquete debug `0.2.141-debug`. | Compila debug, no genera ni inspecciona el AAB release de Play. Se observaron advertencias existentes de `flatDir` y de APIs Gradle deprecadas para Gradle 9. |
| 2026-12-17 | Instalar/lanzar APK debug en AVD `mtb_test` (API 36, x86_64) y `adb shell screencap` | Instalación, lanzamiento de `MainActivity` y captura temporal de Inicio correctos. | Verifica que es posible capturar UI en emulador. La imagen temporal se eliminó; no es evidencia de GPS físico ni se conserva como evidencia de tienda. |
| 2026-12-17 | `adb devices -l` | Sin teléfono físico conectado. El AVD `mtb_test` se inició para la comprobación; los procesos del emulador y ADB iniciados durante la prueba se detuvieron al terminar. | No se ejecutó prueba outdoor ni se dejó emulador en ejecución. |

El AVD `Medium_Phone_API_36.1` no arrancó: el emulador informó arquitectura ARM no soportada por QEMU2 en este host. El AVD `mtb_test` x86_64 sí se usó para comprobar el arranque y captura visual.

## Evidencia previa de la release

La release `v0.2.141` tiene artefactos APK y AAB en [GitHub Releases](https://github.com/emiliopousada-svg/senda-mtb/releases/tag/v0.2.141). El workflow [android.yml](../../.github/workflows/android.yml) construye y firma APK/AAB y valida el certificado configurado. La ejecución CI de la release quedó registrada como satisfactoria en el trabajo previo de preparación de release.

Esta evidencia no demuestra:

- que el AAB se haya subido, aprobado o publicado en Play Console;
- que la app esté inscrita en Play App Signing;
- el manifiesto fusionado exacto contenido en el bundle de producción;
- que se hayan completado declaraciones, accesos de revisión o assets de Play.

El manifiesto debug actual se generó para `0.2.141-debug` y refleja plugins instalados. El informe de fusión release que permanecía en el directorio de build no se tomó como evidencia actual del AAB.

## Cobertura automatizada relevante

La suite completa pasó; entre las áreas representadas por pruebas están:

- ciclo de grabación, borradores, pausas, huecos GPS y recuperación;
- GPS nativo y puente de eventos;
- sensores BLE, parsers y reconexión programática;
- estadísticas, perfil de elevación, VAM y zonas;
- descargas, límites y cachés de mapas offline;
- catálogo/grafos y rutas offline punto a punto/circulares;
- seguimiento y limpieza de capas;
- autenticación, borrado de cuenta, sincronización y almacenamiento;
- service worker y fallback de errores.

Las referencias de pruebas por módulo están en [TEST_PLAN.md](../../TEST_PLAN.md). Las pruebas automatizadas no aportan por sí solas datos de hardware real.

## No ejecutado / no verificable localmente

- No se corrieron `npm run test:pocketbase:staging` ni pruebas de producción: evitaron escrituras remotas y no se solicitó acceso al servidor.
- No se hizo una nueva subida de release, Play Console, firma Play App Signing ni análisis del AAB en esta fase.
- No se ejecutó test en dispositivo Android físico, GPS en pantalla apagada, Doze, batería, BLE/Wahoo, notificaciones, reinicio/force-stop o ubicación compartida en grupo.
- No se ejecutó `npm audit` como parte de esta revisión; cualquier resultado registrado en workflows anteriores es evidencia de esas ejecuciones, no una nueva auditoría de dependencias en esta fecha.

## Resultado

La lógica automatizada y el smoke offline pasan en el commit auditado. La validación funcional de publicación queda **PARCIAL** hasta terminar las pruebas físicas de [GPS_Y_GRABACION.md](GPS_Y_GRABACION.md), el escenario offline de [MAPAS_Y_OFFLINE.md](MAPAS_Y_OFFLINE.md), la validación BLE y las tareas de [PENDIENTES.md](PENDIENTES.md).

