# Auditoría integral de SENDA MTB

**Fecha:** 2026-12-17 · **Versión auditada:** `0.2.141` · **Commit base:** `a0851e6`
**Rama de trabajo:** `audit/google-play-remediation-2026-12-17` · **HEAD/base:** `a0851e6fce8bd4d1da6b9b08fa6ff11b51302662`
**Alcance:** inspección documental y de código, configuración Android, backend versionado, pruebas y activos locales. El hash es el commit base: los cambios funcionales de remediación existentes en el árbol de trabajo no están incluidos en ese commit. Esta fase solo modifica documentación; no cambia funcionalidades, permisos, producción o bases de datos.

> Informe histórico basado en `0.2.141`. Para el estado de `0.2.150`, usar [PLAN_REMEDIACION_2026-12-20.md](PLAN_REMEDIACION_2026-12-20.md) y [PRUEBAS_FUNCIONALES.md](PRUEBAS_FUNCIONALES.md); los resultados de esta auditoría no son actuales.

## Seguimiento de remediación — 2026-12-17

- **Rama de trabajo:** `audit/google-play-remediation-2026-12-17`, creada desde `audit/google-play-0.2.141`.
- **Base y HEAD:** `a0851e6fce8bd4d1da6b9b08fa6ff11b51302662`; no se ha creado commit.
- **Estado de integración:** los cambios fueron aplicados a `main` mediante avance rápido desde `audit/google-play-remediation-2026-12-17` y quedaron listos para sincronizar con `origin`.
- **Correcciones de código:** aviso destacado y consentimiento afirmativo antes del acceso GPS; al declinar, se bloquea el acceso y la grabación. Se añadió una página web de eliminación que autentica contra el endpoint existente, se enlazó desde Perfil y se incluye en `www`/assets Android.
- **Archivos funcionales modificados en la remediación anterior:** [app/gps.js](../../app/gps.js), [app/map.js](../../app/map.js), [app/safety.js](../../app/safety.js), [app/cloud.js](../../app/cloud.js), [index.html](../../index.html), [delete-account.html](../../delete-account.html), [app/account-deletion-web.js](../../app/account-deletion-web.js), [app/account-deletion-web.css](../../app/account-deletion-web.css), [scripts/prepare-web.js](../../scripts/prepare-web.js), [src/native-gps-diagnostic.mjs](../../src/native-gps-diagnostic.mjs).
- **Verificación actual:** `npm test` 1.246/1.246; pruebas dirigidas GPS/eliminación/SOS 48/48; `npm run test:browser` aprobado después de adaptar el smoke para declinar el aviso y probar la página web con respuestas simuladas; `npm run build` aprobado; `:app:assembleDebug` aprobado. No son pruebas físicas ni validación del servidor publicado.
- **Comprobación de grafos (solo lectura, 2026-12-17):** GET del catálogo y manifiesto de producción respondió HTTP 200 para Galicia; HEAD de `graph.tar`, `config.json` y una tesela `.gph` respondió HTTP 200. No se descargó el grafo desde la app ni se hizo prueba de carga. El endpoint alternativo bajo `/graphs/` devolvió 404.
- **Pendientes de publicación:** política de privacidad completa y enlazada; identidad/datos de contacto del responsable, retención y proveedores por confirmar; publicación y prueba externa de `https://mtbpro.ddns.net/delete-account.html`; caso de cuentas que administran grupos; términos y moderación UGC con denuncia y bloqueo.
- **Prueba física pendiente:** primera apertura/consentimiento, permiso Android, grabación, SOS, seguimiento, segundo plano, pantalla apagada, BLE y mapas offline.
- **Intervención externa:** desplegar archivos y hooks/migraciones necesarios en PocketBase, inspeccionar configuración real, y completar Data Safety, FGS, Health, firma, ficha y acceso de revisores en Play Console.

## Resumen ejecutivo

La aplicación tiene una base funcional amplia: navegación y grabación GPS, perfiles y estadísticas, planificación y seguimiento de rutas, mapas y grafos offline, comunidad, sensores BLE, garaje, funciones de seguridad, autenticación y sincronización. La suite Node y el smoke test de navegador pasan en el commit auditado; también se pudo generar e instalar una compilación debug en un AVD.

Eso no equivale a certificar funcionamiento de campo ni cumplimiento completo de Google Play. Antes de publicar, los principales bloqueos son:

1. No se encontró una política de privacidad pública enlazada desde la app. Google Play la exige tanto en la ficha como dentro de la aplicación.
2. Existe borrado de cuenta en la app y se preparó un recurso web enlazado desde Perfil, pero no se ha publicado ni verificado desde el dominio público.
3. La comunidad contiene contenido generado por usuarios. No se localizaron en la interfaz ni en los hooks revisados aceptación de términos comunitarios, reporte de contenido/usuarios o bloqueo de usuarios; hay que resolverlo antes de publicar.
4. No se comprobó Play Console: Data Safety, declaración de salud, acceso de revisores, declaración del servicio foreground de ubicación, calificación, público objetivo, ficha ni Play App Signing siguen siendo externos.
5. No se han ejecutado pruebas físicas de GPS con pantalla apagada, Doze, dispositivos BLE/Wahoo, notificaciones ni navegación real.

## Estados utilizados

- **VERIFICADO:** hay evidencia de prueba suficiente para el aspecto concreto que se describe. No implica certificación de toda la función.
- **IMPLEMENTADO, SIN PRUEBA COMPLETA:** hay código y/o configuración, pero hace falta prueba de dispositivo, servidor o flujo completo.
- **PARCIAL:** hay una parte funcional, pero faltan componentes, comprobaciones o cobertura.
- **PENDIENTE:** no se encontró implementación o evidencia suficiente.
- **EXTERNO, requiere actuación fuera del código:** depende de Play Console, una cuenta, un servidor, un operador o documentación externa.

Una prueba unitaria verifica la lógica cubierta por esa prueba; no demuestra que un flujo completo funcione en producción.

## Estructura revisada

| Área | Ubicación principal | Observaciones |
|---|---|---|
| Interfaz y navegación | [index.html](../../index.html), [app/](../../app) | Páginas de Inicio, Rutas, Mapa, Comunidad, Estadísticas, Perfil, Cockpit y Centro de control. |
| Dominio frontend | [app/](../../app), [src/](../../src), [vendor/](../../vendor) | Grabación, estadísticas, sincronización, rutas, mapas, comunidad, seguridad, BLE y dependencias locales. |
| Android / Capacitor | [android/](../../android), [package.json](../../package.json) | Servicio GPS nativo, permisos, plugins y empaquetado. |
| Backend versionado | [pb_hooks/](../../pb_hooks), [pb_migrations/](../../pb_migrations) | Hooks y migraciones de PocketBase; no se verificó qué versión está desplegada. |
| Pruebas | [tests/](../../tests), [TEST_PLAN.md](../../TEST_PLAN.md) | La auditoría base registró 1.236 pruebas aprobadas; la suite repetida tras la remediación registró 1.246/1.246. Cobertura física pendiente. |
| Documentación existente | [docs/](../), [SECURITY_AND_PRIVACY.md](../../SECURITY_AND_PRIVACY.md) | Parte de la documentación describe versiones anteriores; véase [pendientes](PENDIENTES.md). |

## Índice del expediente

| Documento | Contenido |
|---|---|
| [INVENTARIO_FUNCIONAL.md](INVENTARIO_FUNCIONAL.md) | Inventario funcional completo, clasificación obligatoria, pruebas y dependencias por área. |
| [CHECKLIST_PLAY_STORE.md](CHECKLIST_PLAY_STORE.md) | Requisitos Android/Google Play, permisos y trámites externos. |
| [GPS_Y_GRABACION.md](GPS_Y_GRABACION.md) | GPS nativo, grabación, límites y matriz de pruebas físicas. |
| [MAPAS_Y_OFFLINE.md](MAPAS_Y_OFFLINE.md) | Mapas IGN, grafos, POI, caché, reanudación, tamaños y concurrencia. |
| [SEGURIDAD_Y_PRIVACIDAD.md](SEGURIDAD_Y_PRIVACIDAD.md) | Datos, flujos, salvaguardas y bloqueos de privacidad/UGC. |
| [PRUEBAS_FUNCIONALES.md](PRUEBAS_FUNCIONALES.md) | Pruebas automatizadas, manuales realizadas y límites de la evidencia. |
| [EVIDENCIAS.md](EVIDENCIAS.md) | Activos encontrados y lista de capturas/vídeos aún necesarios. |
| [GUIA_EVIDENCIAS_FISICAS.md](GUIA_EVIDENCIAS_FISICAS.md) | Pasos exactos para obtener evidencia auténtica en teléfono. |
| [PENDIENTES.md](PENDIENTES.md) | Pendientes priorizados para producto, Google Play y servicios externos. |

## Resumen del inventario funcional

| Pantalla o función | Estado | Responsable y evidencia | Problema / acción necesaria |
|---|---|---|---|
| Inicio y navegación | IMPLEMENTADO, SIN PRUEBA COMPLETA | [index.html](../../index.html), [app/](../../app); smoke de navegador inicializa la app sin errores de consola. | Recorrer en móvil Android y revisar accesibilidad y estados vacíos. |
| Mapa y controles de actividad | IMPLEMENTADO, SIN PRUEBA COMPLETA | [index.html](../../index.html), [app/gps.js](../../app/gps.js), [app/recording.js](../../app/recording.js), [app/route-following.js](../../app/route-following.js). | Validar permisos, fuentes de mapa y navegación en terminal. |
| Grabación GPS, pausa y reanudación | IMPLEMENTADO, SIN PRUEBA COMPLETA | [app/recording.js](../../app/recording.js), [app/native-gps.js](../../app/native-gps.js), pruebas [recording-lifecycle](../../tests/recording-lifecycle.test.js) y [native-gps](../../tests/native-gps.test.js). | Continuidad con pantalla apagada, Doze, terminación del proceso y fabricantes no están probados físicamente. |
| Servicio GPS nativo | IMPLEMENTADO, SIN PRUEBA COMPLETA | [SendaLocationService.kt](../../android/app/src/main/java/com/emiliopousada/sendamtb/SendaLocationService.kt), [SendaLocationPlugin.kt](../../android/app/src/main/java/com/emiliopousada/sendamtb/SendaLocationPlugin.kt), [SendaLocationStore.kt](../../android/app/src/main/java/com/emiliopousada/sendamtb/SendaLocationStore.kt). | FGS, wake lock y recuperación requieren pruebas de campo; no se garantiza continuidad tras force-stop o revocación del permiso. |
| Cockpit y métricas en directo | IMPLEMENTADO, SIN PRUEBA COMPLETA | Página `page-cockpit` en [index.html](../../index.html); métricas GPS y BLE. | No hay evidencia de una prueba de manejo real grabada. |
| Rutas realizadas, importación y exportación | IMPLEMENTADO, SIN PRUEBA COMPLETA | [app/routes.js](../../app/routes.js), [app/storage.js](../../app/storage.js); GPX, KML, GeoJSON y FIT. | Probar archivos de terceros y manejo de archivos Android en dispositivo físico. |
| Seguimiento y recálculo de rutas | IMPLEMENTADO, SIN PRUEBA COMPLETA | [app/route-following.js](../../app/route-following.js), [app/navigation.js](../../app/navigation.js), [pb_hooks/navigation.pb.js](../../pb_hooks/navigation.pb.js); pruebas [route-following](../../tests/route-following.test.js). | Probar giro, desvío, pérdida de red/GPS y fin del seguimiento en ruta real. |
| Cálculo offline MTB/senderismo y circuitos | IMPLEMENTADO, SIN PRUEBA COMPLETA | [app/route-planner.js](../../app/route-planner.js), [app/offline-route-graphs.js](../../app/offline-route-graphs.js); pruebas [route-planner](../../tests/route-planner.test.js). | Depende de grafo regional compatible; distancias orientativas y sin validación física. |
| Mapas online y descargas IGN | IMPLEMENTADO, SIN PRUEBA COMPLETA | [app/offline-maps.js](../../app/offline-maps.js), [app/sw.js](../../sw.js), pruebas [offline-maps](../../tests/offline-maps.test.js). | No hay prueba en modo avión; caché persistente de estilos online desactivada. |
| Catálogo/descarga de grafos regionales | IMPLEMENTADO, SIN PRUEBA COMPLETA | [app/offline-route-graphs.js](../../app/offline-route-graphs.js), [pb_hooks/navigation-graphs.pb.js](../../pb_hooks/navigation-graphs.pb.js), pruebas [offline-route-graphs](../../tests/offline-route-graphs.test.js). Catálogo/manifest y cabeceras públicas de Galicia respondieron 200 el 17-12-2026. | No se instaló un grafo desde la app ni se probó routing offline real; no hay prueba de carga. |
| POI offline | IMPLEMENTADO, SIN PRUEBA COMPLETA | [app/offline-pois.js](../../app/offline-pois.js), paquete estático servido con la release de grafo; pruebas [offline-pois](../../tests/offline-pois.test.js). | No se descargó en dispositivo ni se probó cobertura/actualización offline. |
| Altitud y estadísticas | IMPLEMENTADO, SIN PRUEBA COMPLETA | [app/statistics-engine.js](../../app/statistics-engine.js), [app/route-relief.js](../../app/route-relief.js); pruebas de estadísticas y elevación en [tests/](../../tests). | Precisión de altitud y DEM requieren contrastar rutas de campo; algunas métricas son estimaciones. |
| Sensores BLE | IMPLEMENTADO, SIN PRUEBA COMPLETA | [app/sensors.js](../../app/sensors.js), pruebas [sensors](../../tests/sensors.test.js); perfiles HR, CSC y Cycling Power. | No hay sensores físicos probados ni compatibilidad específica de Wahoo verificada. |
| Garaje y mantenimiento | IMPLEMENTADO, SIN PRUEBA COMPLETA | [app/garage.js](../../app/garage.js), controles en [index.html](../../index.html); bicicletas, historial y avisos. | Sin prueba física de notificaciones. |
| Comunidad | PARCIAL | [app/community-routes.js](../../app/community-routes.js), [app/groups.js](../../app/groups.js), [pb_hooks/](../../pb_hooks), página `page-community` en [index.html](../../index.html). Incluye rutas, grupos, ubicación compartida, segmentos, rankings, retos, duelos, logros y actividad. | Requiere validar el servidor desplegado y resolver términos, moderación, reporte de contenido/usuarios y bloqueo según la política UGC. |
| Guardian Mode / seguridad | IMPLEMENTADO, SIN PRUEBA COMPLETA | [app/safety.js](../../app/safety.js), [app/groups.js](../../app/groups.js), [pb_hooks/](../../pb_hooks); preparación de SOS y compartir ubicación con elección explícita. | El usuario confirma el mensaje SOS; no es un servicio de rescate. Sin prueba física o de red. |
| Cuenta, perfil y autenticación | PARCIAL | [app/cloud.js](../../app/cloud.js), [pb_hooks/account.pb.js](../../pb_hooks/account.pb.js), [delete-account.html](../../delete-account.html), pruebas de borrado de cliente/hook/web. | Página web de borrado preparada pero no publicada; cuentas que administran grupos requieren camino alternativo; servidor activo no validado. |
| Almacenamiento y sincronización | PARCIAL | [app/storage.js](../../app/storage.js), [app/sync-outbox.js](../../app/sync-outbox.js), [app/cloud-routes-sync.js](../../app/cloud-routes-sync.js). | Lógica probada; sincronización end-to-end entre dispositivos y servidor de producción no probada. |
| Notificaciones | PARCIAL | [app/garage.js](../../app/garage.js), [app/recording.js](../../app/recording.js), [app/gps-background.js](../../app/gps-background.js); merger Android incluye permisos del plugin. | No hay prueba Android de permisos, horario exacto, reinicio ni entrega con la app cerrada. |
| Eventos o quedadas | PENDIENTE | No se localizaron pantallas/rutas de eventos en `index.html`, `app/` ni `pb_hooks/`. | Decidir si forma parte del alcance de publicación; no anunciarlo como disponible sin implementación. |

El inventario detallado, incluidos garaje, BLE/Wahoo, comunidad, privacidad, seguridad, sincronización y pantallas, está en [INVENTARIO_FUNCIONAL.md](INVENTARIO_FUNCIONAL.md).

## Evidencia disponible y límites

- En la auditoría base, `npm test` registró 1.236 pruebas aprobadas. En la remediación se ejecutaron 1.246 pruebas; véase el seguimiento de esta página y [PRUEBAS_FUNCIONALES.md](PRUEBAS_FUNCIONALES.md).
- `npm run test:browser`: smoke offline aprobado; inicialización sin errores de navegador.
- `:app:assembleDebug`: build debug correcto para `0.2.141`.
- Se instaló la build debug actual en el AVD `mtb_test` (Android API 36 x86_64) y se comprobó que la captura de pantalla es posible. La imagen temporal se eliminó. No es evidencia de GPS real.
- `adb devices -l` no mostró un dispositivo físico conectado. Un AVD `Medium_Phone_API_36.1` no pudo arrancar porque su arquitectura ARM no es compatible con el emulador QEMU de este host.
- La release `v0.2.141` y sus artefactos APK/AAB están en [GitHub Releases](https://github.com/emiliopousada-svg/senda-mtb/releases/tag/v0.2.141). La release CI registró build y firma; eso no demuestra inscripción en Play App Signing ni publicación en Play Console.
- No se accedió a Play Console. Solo se hicieron GET/HEAD públicos de lectura para catálogo, manifiesto y archivos estáticos del grafo; no se autenticó ni se escribieron datos en PocketBase. No se ejecutó el smoke de staging porque puede escribir en un servicio externo.

## Conclusión

**Estado global para Google Play: PARCIAL; no hay evidencia suficiente para declarar la app lista para producción.** Priorizar los bloqueos legales/UGC y las declaraciones de Play Console; después completar pruebas físicas GPS, mapas, BLE y notificaciones y reunir evidencias auténticas. No se ha aplicado ninguna corrección funcional. Véase [pendientes](PENDIENTES.md) para el orden recomendado.

