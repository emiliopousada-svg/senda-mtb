# Pendientes y orden recomendado

**Auditoría base:** 2026-12-17 · **Versión base:** `0.2.141` · **Estado complementario inspeccionado:** `0.2.150` (2026-12-20)
**Revisión documental:** 2026-12-28 · **Versión actual contrastada:** `0.2.154`

> Estado del repositorio. La página web de eliminación está implementada y enlazada desde Perfil, pero la publicación y disponibilidad actuales de la URL pública no se verifican aquí. Los resultados históricos de pruebas y compilación se identifican con su fecha en el expediente.

## Estado tras remediación — 2026-12-17

Trabajo registrado en el commit de remediación de `audit/google-play-remediation-2026-12-17`, creado desde `a0851e6` y aplicado a `main` mediante avance rápido. Corregido en código: disclosure/consentimiento previo al GPS y recurso web de eliminación preparado y enlazado desde Perfil. Las pruebas automatizadas y compilación constan en [PRUEBAS_FUNCIONALES.md](PRUEBAS_FUNCIONALES.md). En ese momento quedaba pendiente sincronizar `main` con `origin`; los bloqueos aún vigentes se detallan a continuación.

El recurso web de eliminación está implementado y enlazado desde Perfil; este checkout no acredita que esté publicado o accesible ahora. No se completó aquí un borrado real de prueba. Siguen pendientes la política de privacidad pública, verificar el borrado con cuenta QA y resolver administradores de grupos, además de términos, denuncia, bloqueo y operación de moderación UGC. No se modificaron permisos ni producción en la remediación documentada. El usuario reporta que GPS Android funciona sin datos y con pantalla apagada tras esperar cobertura; salir de inmediato puede fallar. El código descarta puntos con precisión peor de 30 m y el watchdog inicial se amplió a 120 s; esto no acredita una prueba física. No se recibió GPX/Logcat para reproducción. Requieren evidencia física adicional: adquisición GPS y duración, Doze, mapas offline, BLE, navegación y Guardian Mode. Requieren servicio/Play Console: publicación, configuración y declaraciones.

## P0 — Bloqueos de política y privacidad

| Pendiente | Estado | Evidencia actual | Criterio de cierre |
|---|---|---|---|
| Publicar política de privacidad y enlazarla en app/ficha | PENDIENTE | No se añadió una política incompleta ni se inventó identidad/contacto. El disclosure GPS nuevo no la sustituye; [SEGURIDAD_Y_PRIVACIDAD.md](SEGURIDAD_Y_PRIVACIDAD.md) enumera los datos que faltan confirmar. | Confirmar titular legal, contacto, destinatarios, retención/backups/logs y procesos reales; publicar página HTTPS y enlazarla en app/Play Console. |
| Proveer recurso web para borrado de cuenta/datos | PARCIAL | El repo contiene `delete-account.html` y su cliente JS, y Perfil enlaza a la URL pública configurada. La disponibilidad pública actual y el resultado de health checks no se verificaron en esta auditoría. El endpoint de código bloquea cuentas administradoras de grupos. | Verificar URL pública y probar con cuenta QA desechable; comprobar borrado, tratamiento de errores, administradores de grupo y retenciones. |
| Completar moderación de UGC | PENDIENTE | Rutas y comunidad permiten contenido de usuarios; no se encontraron términos aceptados, reporte, bloqueo ni proceso operativo. No se añadieron acciones que no tengan destino/proceso verificado. | Aprobar reglas/términos; implementar aceptación antes de publicar, denuncia de contenido/usuarios, bloqueo efectivo y mecanismo de revisión y actuación dentro de la app. |
| Probar disclosure y permiso GPS | IMPLEMENTADO en código / PRUEBA FÍSICA PENDIENTE | Consentimiento previo a GPS; pruebas automáticas aprobadas. | Verificar en teléfono real instalación limpia, declinación, aceptación y permiso Android; registrar pantallas sin afirmar telemetría de campo. |

## P1 — Play Console y declaraciones

| Pendiente | Estado | Criterio de cierre |
|---|---|---|
| Data Safety y Data deletion | EXTERNO | Declarar categorías, propósitos, proveedores, transferencia/compartición, cifrado, retención y borrado basándose en tráfico y configuración real del backend. |
| Health apps declaration | EXTERNO | Clasificar la app como fitness/health según sus funciones y responder declaración aplicable; revisar avisos de que estadísticas/calorías/potencia pueden ser estimaciones y cualquier disclaimer requerido. |
| FGS Location declaration y vídeo | EXTERNO | Declarar ubicación foreground, motivo central de grabación/navegación, retraso/interrupción y proporcionar vídeo de flujo real. |
| App access para revisores | EXTERNO | Preparar credenciales de prueba y pasos para login OTP, perfil, grupo y funciones protegidas. No dar acceso a cuenta personal ni depender de OTP entregado a un correo inaccesible. |
| Público objetivo, clasificación de contenido y anuncios | EXTERNO | Completar formularios de Play Console con la presencia de UGC y confirmar si hay ads en todo el paquete/servidor. |
| Play App Signing | EXTERNO | Verificar inscripción, clave de app y clave de subida en Play Console; firmar el AAB no prueba esta inscripción. |
| Revisión de manifest del AAB final | PENDIENTE | Extraer el manifest del bundle final y comprobar permisos/componentes fusionados, incluido `SCHEDULE_EXACT_ALARM`, receiver de boot y servicios de plugins. |
| Compatibilidad del catálogo Play | EXTERNO | Revisar dispositivos excluidos por `minSdk 24` y feature GPS requerida; decidir si esa exclusión representa el producto. |

## P1 — Validación real en dispositivos

| Pendiente | Estado | Criterio de cierre |
|---|---|---|
| Grabación, primer fix, pantalla bloqueada y Doze | OBSERVACIÓN DE USUARIO / VALIDACIÓN FORMAL PENDIENTE | Comparar inicio tras esperar señal con salida inmediata; conservar GPX y Logcat anonimizados, modelo, Android, tiempo al primer fix y precisión. Completar además las pruebas de [GPS_Y_GRABACION.md](GPS_Y_GRABACION.md). |
| Recuperación GPS y borrador | PENDIENTE | Probar interrupción/retorno en condiciones seguras; documentar huecos y confirmar que no se inventan coordenadas ni distancia. |
| Mapas IGN y routing sin conexión | PENDIENTE | Descargar de verdad, cambiar a modo avión, usar mapa y calcular/seguir ruta; registrar cobertura y límites. |
| BLE y Wahoo | PENDIENTE | Probar modelos reales para HR/CSC/potencia; registrar protocolo, desconexión, reconexión y métricas. No afirmar compatibilidad de marca antes de hacerlo. |
| Notificaciones y alarmas | PENDIENTE | Probar permiso Android, recordatorios diferidos, denegación, app cerrada y reinicio; decidir si el exact alarm es necesario para una función principal. |
| Compartición comunitaria / SOS | PENDIENTE | Probar con cuentas y números de prueba; confirmar alcance del grupo, consentimiento, fin de actividad y limpieza de ubicación. |

## P2 — Material de ficha y operativa

| Pendiente | Estado | Criterio de cierre |
|---|---|---|
| Capturas de tienda y feature graphic | PENDIENTE | Crear capturas actuales y assets de ficha que cumplan requisitos; no reutilizar hero images como evidencia. Inventario en [EVIDENCIAS.md](EVIDENCIAS.md). |
| Vídeos funcionales | PENDIENTE | Grabar GPS, segundo plano, modo avión, navegación y sensores reales. Añadir vídeo requerido en la declaración FGS. |
| Descripción y soporte | PENDIENTE / EXTERNO | Preparar texto breve y completo en idiomas ofrecidos, contacto de soporte, URL privacidad y URL eliminación; no anunciar funciones sin prueba. |
| App Links | PENDIENTE DE DESPLIEGUE | El manifest declara `autoVerify` para `mtbpro.ddns.net`. El recurso público `https://mtbpro.ddns.net/.well-known/assetlinks.json` respondió 404 en la comprobación del 2026-12-23. La huella del APK público 0.2.152 coincide con la configurada en `assetlinks.json`, pero no se confirmó que sea el certificado de Play App Signing. El repo contiene copias fuente/build y PocketBase en `pb_public/.well-known/assetlinks.json`. | Desplegar la copia en el host real, comprobar HTTP 200 y JSON válido, contrastar con Play App Signing y probar reset de contraseña desde Android real. |
| Confirmar backend de producción | EXTERNO | Confirmar que hooks y migraciones requeridos están desplegados, permisos de colecciones, cron de limpieza, TLS, backups, retenciones, Valhalla y configuración de email. No se validó el servidor en esta auditoría. |
| Eventos/quedadas | PENDIENTE | No se encontró UI/endpoint; `TEST_PLAN.md` lo incluye como fase futura. Decidir si se elimina de expectativas/listing o si se implementa en una fase autorizada posterior. |
| Documentación histórica | ACTUALIZADA CON NOTAS DE ESTADO | Los informes con base `0.2.141`/`0.2.139` se conservan como fotografías históricas; la revisión de pantallas se actualizó el 2026-12-28 contra `0.2.154`. Ver [análisis GPS](../GPS_BACKGROUND_OFFLINE_ANALYSIS.md), [contrato](../GPS_NATIVE_CONTRACT.md) y [notas 0.2.154](../RELEASE_NOTES_0.2.154.md). |
| Confirmar condiciones de descargas IGN | EXTERNO | [MAP_PROVIDERS.md](../../MAP_PROVIDERS.md) no acredita permiso ni tasa para descarga masiva desde el endpoint TMS; confirmar antes de ampliar o promocionar mapas offline. |

## Orden recomendado

1. Resolver política pública de privacidad, eliminación de cuenta web y moderación UGC.
2. Confirmar diseño de datos/retención y completar declaraciones Data Safety, Health y acceso de revisores en Play Console.
3. Ejecutar pruebas físicas GPS, sensores, alarmas, mapas y navegación; corregir cualquier fallo solo tras autorización del usuario.
4. Inspeccionar manifiesto y firma del AAB candidato y verificar catálogo de dispositivos y App Links.
5. Preparar capturas, vídeos, ficha, soporte y declarar FGS con su evidencia.
6. Para cada candidato, ejecutar pruebas/build, revisar firma, versionCode/versionName y artefactos; publicar el AAB en Play Console y esperar la aprobación de Play.

La release `0.2.154` incorpora las mejoras de interfaz y navegación descritas en sus [notas de release](../RELEASE_NOTES_0.2.154.md). La suite registra 1.354 pruebas aprobadas, el smoke offline pasó, la auditoría npm encontró 0 vulnerabilidades y `prepare-web` completó. El build local falló durante `npx cap sync` con Node 26.15.1 (`os.userInfo()` devolvió `uv_os_get_passwd: ENOMEM`); el workflow de Node 22 debe confirmar la compilación y firma. App Links sigue pendiente de despliegue y comprobación pública (el host respondió 404 el 2026-12-23). No se ha probado login con cuenta real ni hardware físico, y no se ha confirmado el certificado de Play App Signing. Siguen pendientes los datos del responsable, moderación UGC, el flujo real QA de borrado y pruebas físicas indicadas en [GUIA_EVIDENCIAS_FISICAS.md](GUIA_EVIDENCIAS_FISICAS.md).

