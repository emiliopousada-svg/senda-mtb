# Revisión de hallazgos de auditoría

## Alcance

- Informe contrastado: auditoría de SENDA MTB v0.2.53, fechada el 25 de noviembre de 2026, según el PDF aportado.
- Código revisado: rama `release/0.2.107`, commit `30b8cd0` (`Use secure randomness for generated IDs`).
- Método: inspección estática del repositorio y de las pruebas/documentación disponibles. No se ejecutó código ni se validó un teléfono, servidor, proxy o despliegue real.

## Resumen

No se confirmó ninguna vulnerabilidad explotable en el alcance revisado. Los puntos que siguen vigentes son principalmente deuda de arquitectura y una posible mejora de rendimiento; no justifican por sí solos una refactorización inmediata. Los controles del cliente no permiten certificar la configuración efectiva del servidor.

## Hallazgos del informe original

| Hallazgo | Estado actual | Evidencia y valoración |
|---|---|---|
| `Process.killProcess(Process.myPid())` dentro de `onDestroy()` | **No presente / cerrado** | [`MainActivity.java`](android/app/src/main/java/com/emiliopousada/sendamtb/MainActivity.java#L151-L167) limpia callbacks, vistas y listeners y llama a `super.onDestroy()`; no mata el proceso. |
| Cinco implementaciones separadas de Haversine | **Parcialmente corregido** | El cliente comparte [`geo-distance.js`](app/geo-distance.js#L1) desde configuración, GPS, estadísticas y rendimiento comunitario; los hooks de PocketBase usan [`geo_distance_utils.js`](pb_hooks/geo_distance_utils.js#L1) desde grupos, navegación y cálculos comunitarios. Los runtimes siguen necesitando adaptadores propios y la migración histórica conserva su fórmula para no modificar una migración ya aplicada. No se encontró una implementación Haversine propia en `route-following.js`. |
| `syncRoutes` monolítica | **Parcialmente abordado; queda deuda estructural** | La reconciliación de rutas locales se separó en [`syncLocalRoutes()`](app/cloud-routes-sync.js#L306), con prueba de regresión para subida y persistencia de identidad remota. [`syncRoutes()`](app/cloud-routes-sync.js#L619) sigue coordinando sesión, cargas/borrados remotos, conflictos, ranking y reintentos; el hallazgo de mantenibilidad no queda completamente cerrado. |
| Posible falta de destrucción/reinstanciación de Chart.js | **No reproducido** | [`statsInitCharts()`](app/stats.js#L1051) crea instancias solo cuando sus referencias son nulas; las gráficas avanzadas tienen además una inicialización de una sola vez en [`statsLoadAdvanced()`](app/stats.js#L1297-L1303). No se encontró un ciclo actual que elimine y vuelva a crear esos canvas. La ausencia de `destroy()` por sí sola no demuestra una fuga. |
| Transacciones IndexedDB individuales al descargar mosaicos | **Corregido en el descargador offline** | [`downloadTileSetOffline()`](app/offline-maps.js#L1145) procesa lotes de 10 con una lectura de caché y una transacción de escritura por lote mediante [`readOfflineTileBatch()`](app/offline-maps.js#L279), [`saveOfflineTileBatch()`](app/offline-maps.js#L312) y [`saveOfflineTileBatchWithFallback()`](app/offline-maps.js#L403). Se conservan el presupuesto de bytes, el fragmentado ante cuota, los contadores y el guardado manual; las pruebas cubren agrupamiento, presupuesto y reintentos ante cuota. |
| Nombre histórico `mtb_camboya_pro_db` | **No es un defecto confirmado; conservar por compatibilidad** | El nombre es el identificador activo en [`storage.js`](app/storage.js#L57) y está documentado en [`DATA_MODEL.md`](DATA_MODEL.md#L19) y [`ARCHITECTURE.md`](ARCHITECTURE.md#L86). Renombrar IndexedDB sin migración explícita puede hacer que instalaciones existentes parezcan perder sus datos. |

## Controles de seguridad y privacidad contrastados

| Control | Evidencia local | Límite de verificación |
|---|---|---|
| Token web y almacenamiento nativo | [`cloud.js`](app/cloud.js#L68-L113) usa `sessionStorage` en web y migra/elimina el token heredado de `localStorage`; el flujo nativo usa almacenamiento seguro. Las pruebas de [`cloud-auth-sessions.test.js`](tests/cloud-auth-sessions.test.js#L357-L398) cubren la migración y el almacenamiento web. | `sessionStorage` sigue siendo accesible a JavaScript del mismo origen mientras la pestaña está abierta; esto no acredita ni demuestra por sí solo un XSS. |
| CSP | La política del HTML fuente está en [`index.html`](index.html#L6), con scripts restringidos al origen y `wasm-unsafe-eval`, sin `unsafe-eval`. | El repositorio no acredita las cabeceras efectivamente servidas por el hosting ni el comportamiento de todos los intermediarios. |
| HTTPS y respuestas API | [`cloud-api.js`](app/cloud-api.js#L35-L70) exige HTTPS salvo HTTP local habilitado en desarrollo, omite credenciales del navegador, usa `no-store` y rechaza redirecciones. | No se verificaron certificados, versión TLS, proxy ni URL/configuración del servidor desplegado. |
| Trazas comunitarias y fotos | [`community_routes.pb.js`](pb_hooks/community_routes.pb.js#L39-L45) establece el recorte de 150 m y bloquea cambios del trazado publicado; [`jpeg_metadata_utils.js`](pb_hooks/jpeg_metadata_utils.js#L81-L86) rechaza marcadores JPEG de metadatos. | El recorte reduce exposición, pero no garantiza anonimato. No se inspeccionaron fotos ya almacenadas ni el despliegue efectivo de estos hooks. |
| Reglas de acceso de perfiles y colecciones | El repositorio contiene migraciones de reglas y documentación de configuración, y [`SECURITY.md`](SECURITY.md#L13-L24) advierte que los hooks no son la frontera de acceso completa. | No se dispone de una exportación o instancia desplegada para confirmar las reglas activas. |

La descripción de almacenamiento web en `SECURITY.md` estaba desactualizada: decía `localStorage`. Se actualizó para reflejar el uso actual de `sessionStorage` y su límite frente a JavaScript del mismo origen.

## Cambios correctivos y verificación

Se implementaron en el checkout de trabajo (rama `release/0.2.107`) mejoras para el batching de teselas, el uso compartido del cálculo geográfico por runtime y la separación parcial de la sincronización de rutas. También se añadió una aserción específica para la identidad remota persistida y se ajustó una comparación de prueba entre contextos VM para comparar sus campos, no sus prototipos. Estos cambios locales no forman parte de `v0.2.109`.

La suite completa pasó: **1004 pruebas, 0 fallos**. `npm run build` completó correctamente la preparación web y la sincronización de Capacitor; `node --check` y `git diff --check` también finalizaron correctamente.

La release separada `v0.2.109` está etiquetada en el commit integrado `17d31e2`; su workflow de APK firmado terminó correctamente y publicó el artefacto `senda-mtb-release-apk-130` ([ejecución de GitHub Actions](https://github.com/emiliopousada-svg/senda-mtb/actions/runs/47496865010)). No incluye los cambios locales descritos en este informe.

## Conclusiones y trabajo recomendado

1. No se recomienda tocar el cierre Android ni la inicialización de gráficas por los motivos indicados: el primero ya no existe y la segunda no presenta un ciclo de recreación demostrado.
2. Mantener como deuda técnica la separación adicional de las cargas remotas y la gestión de conflictos dentro de `syncRoutes()`. La extracción actual es parcial y no pretende cerrar el riesgo de mantenibilidad.
3. La consolidación de cálculos geográficos se limita a helpers compatibles con cada runtime; conservar aparte la lógica de migraciones históricas.
4. Medir el rendimiento del descargador de mosaicos en dispositivos con bibliotecas grandes para cuantificar el beneficio del batching.
5. No renombrar la base IndexedDB sin una migración que conserve los datos existentes.
6. Para cerrar la verificación operativa, comprobar en el despliegue los permisos/reglas de PocketBase, los hooks y migraciones presentes, CSP/HTTPS/TLS, y realizar pruebas de campo de GPS y descarga offline en los dispositivos objetivo.

## Tabla de vulnerabilidades confirmadas

| # | Severity | File | Lines | Vulnerability | Confidence |
|---|----------|------|-------|---------------|------------|

No se confirmaron vulnerabilidades explotables verificables mediante esta revisión estática.
