# SENDA MTB — actualización de evidencias para Google Play

**Fecha de corte:** 19-12-2026  
**Versión de referencia en `main`:** `0.2.149`  
**Commit base:** `3737f624633a071a29afd415a592a733d53b0b8d`  
**Ámbito:** Android. iOS no forma parte del lanzamiento actual. Virtual Indoor está descartado.

Este documento actualiza el estado de la auditoría Play Store anterior. Separa las evidencias del repositorio y las pruebas documentadas, las confirmaciones operativas del propietario y los requisitos que solo pueden cerrarse con acceso a Play Console, navegador/dispositivo o configuración del NAS.

## 1. Estado de publicación

**Conclusión: SENDA MTB todavía no está lista para enviar a revisión de Google Play.**

La configuración Android ya alcanza el nivel de API exigido para nuevas aplicaciones y actualizaciones desde el 31-08-2026 (API 36). Existe pipeline de compilación/firma y se han ejecutado pruebas automatizadas y compilación Android. Persisten bloqueos de privacidad, declaraciones de Play Console, moderación de contenido generado por usuarios, comprobación pública del recurso de eliminación, evidencias físicas y material de ficha.

A fecha de corte, el titular todavía no ha creado la cuenta de desarrollador de Google Play. Por ello no hay declaraciones de Play Console completadas ni evidencia de que la aplicación esté registrada, subida, revisada o publicada.

## 2. Evidencias que ya se pueden documentar

| Área | Estado documentable | Evidencia / límite |
|---|---|---|
| Versión de referencia | **0.2.149** | Versión preparada en `main` el 19-12-2026. La versión que finalmente se suba deberá confirmarse leyendo el AAB candidato. |
| Target / compile SDK | **API 36 configurada** | Configuración del proyecto Android. Google Play exige API 36 o superior para nuevas apps y actualizaciones desde el 31-08-2026. Revalidar al enviar. |
| Build Android | **Pipeline implementado** | El workflow de Android ejecuta pruebas, build y tareas Gradle para generar APK/AAB firmados. Una compilación correcta no demuestra que el AAB se haya subido o aceptado en Play. |
| Validación de la versión 0.2.149 | **Automatización y build aprobados** | El registro de preparación de 0.2.149 indica: `npm test` (1.334 aprobadas), `npm run build`, `npm run test:browser` y `gradlew :app:assembleDebug` completados correctamente; `git diff --check` sin errores. No es una prueba física ni una validación de Play Console. |
| Consentimiento de ubicación | **Implementado en código** | Existe disclosure previo al permiso GPS. Las pruebas automatizadas cubren la lógica; falta grabar el flujo en instalación limpia sobre teléfono real. |
| Servicio GPS | **Implementado en Android** | Servicio nativo `SendaLocationService` con tipo foreground `location`, permisos FGS asociados y notificación persistente. Falta declaración Play y vídeo real. No prometer continuidad frente a force-stop, Doze o restricciones OEM sin pruebas. |
| BLE | **Permisos y soporte implementados** | El manifest contempla permisos BLE modernos y legacy. La compatibilidad con sensores concretos debe acreditarse con pruebas de dispositivos reales. |
| Seguridad Android | **Configuración de código identificada** | La auditoría previa identifica `allowBackup=false` y `usesCleartextTraffic=false`. Confirmar ambos en el manifiesto fusionado del AAB candidato; no basta el manifest fuente. |
| Eliminación de cuenta in-app | **Implementada; E2E de staging positivo con límites** | Véase sección 4. |
| Eliminación de cuenta web | **Página y flujo implementados; publicación externa pendiente de comprobación final** | Véase sección 4. |
| Mapas y navegación offline | **Estado funcional confirmado por el propietario** | Mapas de Galicia descargan correctamente y los grafos se descargan automáticamente al finalizar la descarga del mapa. Esta confirmación operativa no equivale a una prueba independiente reproducible adjunta a este expediente. |
| Planificación de rutas | **Alcance funcional actualizado por el propietario** | La planificación actual es punto a punto; las rutas circulares ya no forman parte del producto. Deben corregirse los documentos antiguos que aún las describen. |
| Overpass Galicia | **Servicio operativo confirmado por el propietario** | No constituye por sí mismo un requisito de publicación de Play. Documentarlo en arquitectura/operación, no como una declaración de cumplimiento de Play. |
| Perfil de elevación de ruta | **Implementado con dependencia de red para cotas DEM** | En 0.2.149 el planificador puede solicitar muestras al servicio DEM y mostrar el perfil. El cálculo de ruta usa el grafo descargado, pero la obtención de elevación necesita conexión al DEM. No anunciar perfil DEM completamente offline. |

## 3. Requisitos de Google Play: qué queda abierto

### P0 — Bloqueos antes de solicitar revisión

1. **Política de privacidad pública e integrada en la app.** No hay evidencia suficiente de una política final publicada, accesible mundialmente por HTTPS y enlazada dentro de la aplicación y en la ficha. Antes de redactarla hay que confirmar titular/responsable, contacto, proveedores efectivos, transferencias y retención real. No inventar correo, identidad legal ni plazos.
2. **Eliminación de cuenta externa.** La página web existe en el repositorio web y el workflow de GitHub Pages terminó correctamente, pero todavía debe comprobarse desde fuera de la red la URL `https://www.senda-mtb.es/eliminar-cuenta.html`, TLS, acceso sin login previo y funcionamiento real del preflight CORS y del formulario.
3. **Moderación UGC.** La comunidad contiene rutas e interacciones de usuarios. No hay evidencia suficiente de reglas aceptadas antes de publicar, denuncia de contenido/usuarios, bloqueo efectivo y proceso operativo de revisión/retirada. Sigue siendo un bloqueo.
4. **Borrado completo y retención.** El E2E de staging fue positivo para el escenario cubierto, pero no demuestra la purga de todos los datos relacionados, archivos externos, backups o logs. Hay que documentar la retención real del NAS y de proveedores.

### P1 — Declaraciones y pruebas obligatorias/condicionadas

- Data Safety y Data deletion, completadas en Play Console a partir del inventario real de datos y flujos.
- Health apps declaration, por las funciones de actividad física y tratamiento de métricas deportivas/sensores.
- Declaración de uso de ubicación precisa y de Foreground Service de tipo `location`, justificando la grabación/seguimiento iniciados por el usuario y aportando vídeo real.
- App access: preparar credenciales de revisión e instrucciones compatibles con el flujo de autenticación/OTP.
- Revisar el manifiesto fusionado del AAB, incluidos permisos aportados por plugins, `SCHEDULE_EXACT_ALARM`, receivers y servicios.
- Confirmar Play App Signing, certificados y catálogo de dispositivos desde Play Console.
- Pruebas físicas de GPS con pantalla apagada/Doze, BLE, notificaciones, mapas y rutas offline, recuperación de sesión y borrado local.

### P2 — Ficha y material de publicación

- Confirmar icono final de 512×512, feature graphic de 1024×500, capturas de la app y vídeos reales.
- Completar descripción, categoría, público objetivo, clasificación IARC, anuncios, contacto de soporte y URLs.
- Revisar licencias, atribuciones y condiciones de descarga/almacenamiento offline de cada proveedor cartográfico antes de promocionar cobertura offline.

## 4. Eliminación de cuenta: evidencia disponible

### 4.1 Prueba real en staging del 18-12-2026

La prueba destructiva documentada en staging obtuvo:

- Health de staging: HTTP 200.
- Autenticación de cuenta QA y cuenta observadora.
- Preparación de datos de garaje, preferencias, ruta, archivo de track, POI y comunidad.
- Solicitud `POST /api/mtb/account/delete`: HTTP 200 y `{ok:true}`.
- Reautenticación de la cuenta eliminada: HTTP 400.
- Refresh token: HTTP 401.
- Acceso posterior a garaje: HTTP 401.
- Archivo de track: HTTP 404.
- Segundo borrado: HTTP 401.
- Registros relacionados consultados en SQLite para el UID eliminado: cero en las tablas comprobadas (`mtb_garages`, `mtb_user_preferences`, `routes`, `map_pois` y `mtb_community_write_quota_events`).
- La cuenta observadora permaneció intacta.

**Límites:** se omitió el escenario de grupo/ubicación en vivo por falta de un grupo QA dedicado; no se verificaron todas las cascadas, archivos físicos, backups, logs ni el flujo E2E desde Android. La identidad QA eliminada no debe reutilizarse.

### 4.2 Página web externa

El repositorio web `emiliopousada-svg/senda-mtb-web` contiene `eliminar-cuenta.html`, CSS y JavaScript de autoservicio. El formulario solicita correo, contraseña actual y confirmación; autentica contra PocketBase y llama al mismo endpoint de borrado de la app. No almacena la contraseña y avisa de las limitaciones de datos exclusivamente locales y de cuentas propietarias de grupos.

El PR web #1 fue fusionado en la rama `design/landing-page-preview`. El workflow de GitHub Pages `50403709018` terminó con conclusión `success`. Esto prueba el resultado del workflow, no que el dominio personalizado responda correctamente desde cualquier red.

URL prevista para la consola: `https://www.senda-mtb.es/eliminar-cuenta.html`.

**No declarar el requisito externo cerrado** hasta verificar HTTP 200, TLS válido, acceso mundial, enlace del footer y funcionamiento CORS/login desde navegador real. No ejecutar el endpoint destructivo contra cuentas reales para comprobarlo.

### 4.3 Grupos, datos locales y retención

- El endpoint requiere autenticación y contraseña actual, aplica limitación de intentos y transacción, y puede responder HTTP 409 cuando la cuenta todavía es propietaria de grupos.
- La app dispone de transferencia o eliminación del grupo para resolver ese caso; falta probar el recorrido completo en staging con una nueva cuenta sintética.
- Existe limpieza local en la app, pero falta E2E Android que compruebe servicio GPS nativo, borrador/cola, almacenamiento seguro, BLE y posterior uso por otra cuenta.
- No hay evidencia de política exacta de retención de backups, snapshots y logs del NAS. No prometer borrado inmediato de copias ni plazos hasta revisar las tareas y configuración reales.

## 5. Correcciones de documentación funcional que deben aplicarse

Los documentos antiguos de Play Store todavía contienen descripciones que ya no representan el producto. En la documentación vigente debe quedar claro:

- La planificación de rutas disponible es **punto a punto**; retirar referencias a creación circular como función actual.
- Mapas de Galicia y descarga automática de grafos tras finalizar la descarga del mapa están confirmados funcionalmente por el propietario. Aun así, se necesitan evidencias reproducibles en teléfono y modo avión para el expediente.
- Overpass Galicia está operativo según la confirmación del propietario; es un componente de servicio, no un requisito ni una declaración de Google Play.
- Virtual Indoor está descartado y no debe figurar como función actual ni como pendiente de lanzamiento.
- iOS está fuera del alcance del lanzamiento actual; no presentarlo como plataforma disponible.
- El perfil de elevación DEM de rutas planificadas en 0.2.149 depende de conectividad con el servicio de elevación. El motor de rutas puede operar con el grafo descargado, pero eso no convierte el perfil DEM en una función offline completa.

## 6. Referencias y documentos relacionados

- [Auditoría exhaustiva anterior, PR #124](https://github.com/emiliopousada-svg/senda-mtb/pull/124) — basada en 0.2.147; debe leerse junto con esta actualización.
- [Auditoría de borrado de cuenta, PR #123](https://github.com/emiliopousada-svg/senda-mtb/pull/123).
- [Checklist Play Store](./CHECKLIST_PLAY_STORE.md).
- [Inventario de evidencias](./EVIDENCIAS.md).
- [Prueba real de borrado en staging](./PRUEBA_REAL_BORRADO_CUENTA_STAGING.md).
- [Pendientes de publicación](./PENDIENTES.md).
- [Requisitos oficiales de nivel de API](https://support.google.com/googleplay/android-developer/answer/11926878?hl=es).
- [Preparar la aplicación para revisión](https://support.google.com/googleplay/android-developer/answer/9859455).
- [Requisitos de eliminación de cuentas](https://support.google.com/googleplay/android-developer/answer/13327111).

## 7. Próximo orden de trabajo

1. Confirmar desde navegador externo URL/TLS/CORS de eliminación sin realizar borrados reales.
2. Cuando el operador esté disponible, revisar backups, snapshots y logs del NAS y documentar retención exacta.
3. Preparar política de privacidad solo después de confirmar responsable, contacto, proveedores y retenciones.
4. Resolver moderación UGC.
5. Completar pruebas Android físicas y evidencias de mapas/GPS/BLE.
6. Crear cuenta Play Console y completar declaraciones, App access, ficha, firma y envío.

**Este documento es una actualización documental. No cambia código de la app, permisos, backend, hosting ni datos de usuarios; no modifica `main` ni producción.**
