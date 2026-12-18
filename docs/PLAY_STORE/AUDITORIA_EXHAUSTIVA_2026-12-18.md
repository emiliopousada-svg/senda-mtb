# SENDA MTB — Auditoría exhaustiva de requisitos de Google Play

**Fecha de corte:** 18-12-2026  
**Versión observada en `main`:** `0.2.147` (package.json / README)  
**Plataforma auditada:** Android (Android-first; iOS no forma parte del alcance de publicación actual)  
**Repositorio:** `emiliopousada-svg/senda-mtb`  
**Tipo:** auditoría documental y de código, con contraste de políticas oficiales vigentes. No se accedió a Play Console ni se desplegó código o contenido en producción.

> **Conclusión ejecutiva: NO LISTA PARA ENVIAR A REVISIÓN.** La base Android está razonablemente preparada (target API 36, firma automatizada, disclosure de ubicación y servicio GPS foreground implementados). Persisten bloqueos importantes de política: política de privacidad pública e in-app, página externa de eliminación publicada/verificada, cobertura completa del borrado, moderación UGC y declaraciones de Play Console. Además faltan pruebas físicas y activos de ficha. Este informe separa expresamente «código existente» de «requisito realmente acreditado ante Google Play».

## 1. Criterios de estado

- **CORREGIDO EN CÓDIGO:** se localizó implementación en la rama `main`; no implica aceptación por Google ni despliegue.
- **VERIFICADO EN PRUEBA:** existe un resultado de prueba concreto para el alcance descrito.
- **PARCIAL:** hay implementación, pero falta un paso o escenario necesario.
- **PENDIENTE:** no se encontró implementación/evidencia suficiente.
- **EXTERNO:** requiere acción en Play Console, hosting, servidor, titular legal o proveedor.
- **NO APLICA / FUERA DE ALCANCE:** no corresponde a la app Android que se pretende publicar.

## 2. Resumen de bloqueos

| Prioridad | Requisito | Estado | Motivo / cierre requerido |
|---|---|---|---|
| P0 | Política de privacidad pública, válida y enlazada dentro de la app | **PENDIENTE** | No se encontró una página pública específica ni enlace funcional desde la app. Confirmar responsable, contacto, proveedores, transferencias y retención antes de redactar/publicar. |
| P0 | URL externa para solicitar eliminación de cuenta | **PARCIAL** | Página `delete-account.html` implementada y enlazada desde Perfil, pero no se ha acreditado publicación/HTTP 200 en el dominio público. |
| P0 | Eliminación de cuenta y datos asociados | **PARCIAL / PRUEBA STAGING POSITIVA** | El E2E de staging fue satisfactorio para el escenario preparado, pero omitió grupos/ubicaciones en vivo y no cubrió todas las relaciones, backups ni logs. |
| P0 | UGC: términos, reporte, bloqueo y moderación | **PENDIENTE** | Comunidad permite contenido/interacciones; no se localizaron mecanismos completos y operativos de reporte/bloqueo ni aceptación de reglas antes de publicar. |
| P1 | Data Safety + Data deletion | **EXTERNO / PENDIENTE** | No se consultó ni completó Play Console. |
| P1 | Declaración de ubicación precisa y de FGS | **EXTERNO / PENDIENTE** | Código/manifest existen; falta declarar los usos y aportar vídeo de la función real. |
| P1 | Declaración Health apps | **EXTERNO / PENDIENTE** | App registra actividad física y puede procesar pulso, potencia, cadencia, edad y peso. |
| P1 | App access para revisores | **EXTERNO / PENDIENTE** | No hay credenciales/instrucciones de revisión acreditadas. OTP puede bloquear al revisor si no se prepara acceso. |
| P1 | Pruebas físicas Android | **PENDIENTE** | Faltan evidencias completas de permisos, GPS bloqueado/Doze, BLE, alarmas, mapas y borrado desde Android. |
| P2 | Ficha, clasificación, público, anuncios, capturas y vídeos | **EXTERNO / PENDIENTE** | No se inspeccionó Play Console ni se encontró un paquete completo de assets de tienda. |
| P2 | AAB final, manifiesto fusionado, Play App Signing y catálogo | **PARCIAL / EXTERNO** | La CI puede generar AAB firmado; no se inspeccionó el bundle candidato ni la inscripción Play App Signing. |

## 3. Requisitos Android y artefacto

| Elemento | Estado observado | Evidencia y acción |
|---|---|---|
| Identidad Android | **CORREGIDO / CONFIGURADO** | `applicationId` y namespace `com.emiliopousada.sendamtb` en `android/app/build.gradle`. Confirmar que no se cambia tras crear la ficha Play. |
| Versión | **CONFIGURADO** | `package.json` en `0.2.147`; Android deriva `versionName` y `versionCode` de SemVer. La fórmula actual produce un código monótono con offset. Confirmar ambos leyendo el AAB final. |
| API mínima | **CONFIGURADO** | `minSdkVersion = 24` (Android 7.0). Revisar en Play Console el catálogo de dispositivos y decidir si la exclusión de dispositivos antiguos es intencionada. |
| API objetivo/compilación | **CUMPLE EL UMBRAL VIGENTE** | `compileSdkVersion = 36`, `targetSdkVersion = 36`. Desde 31-08-2026, las nuevas apps y actualizaciones deben apuntar a Android 16 / API 36 o superior. Revalidar al subir, pues Google puede actualizar el umbral. |
| Generación AAB/APK release | **IMPLEMENTADO EN CI** | `.github/workflows/android.yml` instala dependencias, ejecuta `npm audit --audit-level=high`, tests, build y `gradle assembleRelease bundleRelease`; valida tag y huella de certificado. No demuestra que el AAB se haya subido a Play. |
| Firma release | **IMPLEMENTADA EN CI** | Requiere keystore/alias/contraseñas y SHA-256 esperado. No exponer secretos. Comprobar la firma del AAB candidato y conservar copia segura del keystore. |
| Play App Signing | **EXTERNO / PENDIENTE** | Confirmar en Play Console inscripción, certificado de firma de app y certificado de clave de subida. La firma de CI no acredita inscripción en Play App Signing. |
| Manifiesto fusionado del AAB | **PENDIENTE** | Inspeccionar el manifest del AAB exacto, no solo el manifest fuente o debug. Inventariar permisos que aportan Capacitor/plugins, componentes, receivers, servicios y features requeridas. |
| Hardware GPS | **PARCIAL** | El manifest fuente declara `android.hardware.location.gps`; comprobar si se marca como requerido en el manifiesto final y el impacto en dispositivos compatibles. BLE aparece como opcional en la documentación previa. |
| Backup Android | **CONFIGURADO** | `allowBackup=false` en configuración descrita por auditoría previa. Reconfirmar en el manifest fusionado del AAB y valorar reglas de transferencia/dispositivo para Android moderno. |
| Tráfico claro | **CONFIGURADO** | `usesCleartextTraffic=false`; revisar también tráfico de SDKs/plugins y CSP/cabeceras reales de hosting. |
| Accesibilidad y calidad | **PENDIENTE DE VALIDACIÓN** | Revisar tamaños de fuente, TalkBack, contraste, objetivos táctiles, orientación, estados vacíos, errores, pantallas pequeñas y tablets compatibles. |

## 4. Permisos, ubicación y servicios

### 4.1 Ubicación

**Corregido en código:**
- El manifest fuente declara `ACCESS_COARSE_LOCATION` y `ACCESS_FINE_LOCATION`.
- La app muestra un aviso destacado previo al acceso GPS con opciones afirmativa y de declinar; declinar bloquea el watcher/acceso GPS.
- El consentimiento se aplica también a acciones relacionadas identificadas en el código (recentrado, SOS de ubicación reciente y diagnóstico nativo).
- Se implementó el servicio nativo `SendaLocationService`, declarado con `android:foregroundServiceType="location"`, junto con `FOREGROUND_SERVICE` y `FOREGROUND_SERVICE_LOCATION`.
- La grabación/seguimiento se inicia mediante acción del usuario desde la app; el servicio usa notificación persistente y wake lock mientras la sesión está activa.
- No se declara `ACCESS_BACKGROUND_LOCATION`; no añadirlo por defecto sin necesidad probada y aprobación de diseño/política.

**Pruebas disponibles y límites:**
- Las pruebas automatizadas de consentimiento pasaron en la auditoría previa (48/48 pruebas dirigidas; suite general 1.246/1.246 en aquella ejecución).
- La documentación posterior describe cambios de aviso de batería y controles visuales GPS, pero no aporta una prueba física completa de la versión actual.
- No se debe presentar `START_STICKY`, el wake lock ni el icono GPS como garantía de continuidad frente a force-stop, revocación, apagado, Doze o restricciones de fabricante.
- El usuario ha confirmado mejoras funcionales de GPS y autocentrado en pruebas de campo; esta confirmación no sustituye un protocolo reproducible de permisos, pantalla apagada y Doze para el expediente Play.

**Pendiente:**
1. Ejecutar instalación limpia en teléfono Android real y grabar el flujo aviso → aceptar/declinar → permiso Android → inicio de actividad.
2. Verificar el permiso de notificaciones Android 13+ concedido y denegado, y comportamiento visible en ambos casos.
3. Probar grabación y seguimiento con pantalla apagada, app en segundo plano, ahorro/Doze y restricciones del fabricante; registrar modelo/Android y tracks de prueba.
4. Completar en Play Console la declaración para `ACCESS_FINE_LOCATION` y justificar el caso de uso de **live tracking / grabación GPS continua** frente a coarse o location button. No describir SENDA como una app de ubicación puntual: la función principal requiere coordenadas precisas durante una actividad.
5. Declarar el FGS de tipo `location`, explicar por qué la tarea es iniciada por el usuario, qué impacto tiene si se retrasa/interrumpe y adjuntar vídeo real del flujo.
6. La política anunciada para Android 17/API 37 introduce location button para acciones precisas puntuales y declaración de uso de fine location. El target actual es API 36; preparar la transición antes de elevar target a 37. La grabación/seguimiento continuo es un caso distinto de una consulta puntual, y debe describirse con precisión.

**Distinción importante:** no tener `ACCESS_BACKGROUND_LOCATION` no significa automáticamente que todo uso de ubicación cuando la app no está visible quede fuera de las políticas de ubicación. El servicio foreground de ubicación tiene su propio tipo/declaración; Google define background access según si la app está visible. Describir con exactitud el flujo de FGS y no afirmar que se usa el permiso background si no está en el AAB.

### 4.2 Otros permisos

| Permiso/función | Estado | Acción |
|---|---|---|
| `POST_NOTIFICATIONS` | Implementado | Prueba física Android 13+ concedido/denegado, canal y notificación persistente. |
| `WAKE_LOCK` | Implementado | Medir batería y verificar liberación al pausar, parar y fallar. |
| Bluetooth LE | Implementado | `BLUETOOTH_SCAN` con `neverForLocation`, `BLUETOOTH_CONNECT` y permisos legacy acotados. Probar sensores reales y diálogos Android 12+. |
| `SCHEDULE_EXACT_ALARM` | **Pendiente de revisar** | La auditoría previa lo observó en manifest debug fusionado por plugin de notificaciones locales, aunque no en el manifest fuente. Comprobar AAB final, si se solicita acceso especial, justificación de función principal y fallback. No conservarlo solo por comodidad de recordatorios. |
| `RECEIVE_BOOT_COMPLETED` | Implementado indirectamente por plugin | Confirmar en AAB final y que el receiver restaura únicamente alarmas/notificaciones esperadas. |
| Almacenamiento heredado | Condicionado por API | Manifest previo tenía `READ_EXTERNAL_STORAGE` hasta API 32 y `WRITE_EXTERNAL_STORAGE` hasta API 29. Verificar que la importación moderna usa selector de documentos/SAF y no requiere acceso amplio. |
| Sensores/perfil deportivo | Implementado | Declarar correctamente datos de actividad/salud; no asumir que son datos clínicos ni que están fuera de Data Safety. |

## 5. Privacidad, consentimiento y Data Safety

### 5.1 Política de privacidad — BLOQUEO P0

No se encontró una política de privacidad pública y enlazada en la app. El documento interno `SECURITY_AND_PRIVACY.md` y el expediente `docs/PLAY_STORE/SEGURIDAD_Y_PRIVACIDAD.md` son documentación técnica, no sustituyen una página pública no editable.

Antes de publicarla se debe confirmar:
- Identidad del responsable/titular que aparecerá en ficha y política.
- Dirección de contacto de privacidad/soporte o mecanismo efectivo de consulta.
- Datos tratados y finalidades: cuenta, email, UID, apodo, edad/peso/altura, localización precisa, tracks, actividad, pulso/cadencia/potencia, fotos/avatar, preferencias, contactos SOS introducidos por el usuario, grupos/comunidad, sensores y peticiones a mapas/routing.
- Destinatarios/proveedores reales: PocketBase y alojamiento/proxy, proveedor SMTP, Valhalla/servidor de routing, proveedores de teselas (OSM/Esri/IGN y otros que estén activos), servicios abiertos por el usuario (WhatsApp/Google Maps), analítica/SDKs si los hubiera.
- Datos que se comparten públicamente al publicar rutas, fotos/POI o avatar; el usuario debe entender que las copias descargadas por terceros pueden persistir.
- Seguridad en tránsito, almacenamiento local/nativo, accesos, controles y límites.
- Conservación por categoría, borrado de cuenta, logs, backups y excepciones legales.
- Transferencias internacionales, si las hay, y base/mecanismo aplicable.
- Fecha, versión y mecanismo de actualización de la política.

No inventar titular, correo, plazos ni proveedores. Obtener los datos reales del responsable y del servidor antes de redactar la política final.

### 5.2 Disclosure de ubicación

**CORREGIDO EN CÓDIGO**, con pruebas automatizadas previas. El aviso específico no sustituye la política de privacidad. Confirmar visualmente en dispositivo que aparece en uso normal y antes del permiso runtime, con el texto que describa las funciones reales de ubicación.

### 5.3 Inventario para Data Safety

El expediente `docs/PLAY_STORE/AUDITORIA_DATOS_PRIVACIDAD.md` documenta campos y flujos. Debe usarse como borrador, no copiarse sin cotejo. Categorías que requieren evaluación y respuesta veraz en Play Console:

- Ubicación aproximada y precisa: GPS, rutas, navegación y ubicación viva de grupo.
- Información personal: correo, apodo/nombre, edad, peso, altura, localidad y datos de perfil.
- Salud/fitness: actividad física, métricas deportivas, pulso, cadencia, potencia y estadísticas asociadas.
- Fotos/vídeos/archivos: avatar, foto de bicicleta, fotos/POI y archivos de tracks.
- Mensajes/contenido generado por usuarios: comentarios, rutas, valoraciones, retos, grupos y otros elementos comunitarios.
- Identificadores: UID, tokens de sesión, identificadores/nombres de sensores si se transmiten.
- Actividad en la app, diagnósticos y registros de errores si se recogen.
- Contactos: distinguir contactos SOS introducidos manualmente de acceso a la agenda del dispositivo; no declarar acceso a agenda si no existe.
- Historial de navegación/solicitudes de routing y teselas: confirmar qué se envía al servidor propio y a terceros.

Para cada tipo hay que determinar: recopilación, compartición, finalidad, carácter opcional/obligatorio, cifrado en tránsito, borrado y retención. La declaración debe concordar con la política, tráfico real, backend y SDKs.

**No se ha completado Data Safety ni Data deletion en Play Console.**

## 6. Eliminación de cuenta y datos — PARCIAL

### Corregido / evidenciado
- Hay flujo in-app de eliminación con confirmación y contraseña.
- Endpoint conocido: `POST /api/mtb/account/delete`.
- La página web `delete-account.html` y el cliente `app/account-deletion-web.js` se añadieron al código y se enlazaron desde Perfil; `scripts/prepare-web.js` los empaqueta para web/Android.
- El E2E ejecutado en staging el 18-12-2026 en rama `staging-account-deletion-audit` devolvió éxito y verificó: health 200, autenticación QA y observadora, preparación de garaje/preferencias/ruta/archivo/POI/comunidad, POST delete 200, login denegado 400, refresh denegado 401, garaje denegado 401, track 404, segundo delete 401 y cascada de comunidad con 0 registros.
- Consulta SQLite readonly para el UID QA eliminado devolvió 0 en `mtb_garages`, `mtb_user_preferences`, `routes`, `map_pois` y `mtb_community_write_quota_events`.
- La cuenta QA usada se eliminó; no repetir esa prueba ni reutilizar esa identidad.

### Límites
- El flujo de grupo/ubicación en vivo fue omitido por falta de grupo dedicado de staging.
- No se verificaron todas las colecciones secundarias ni archivos externos, backups, logs o retención.
- El endpoint puede rechazar con HTTP 409 cuentas que administran grupos; el camino de transferencia/eliminación debe ser claro y accesible.
- No se probó la página desde Internet ni se acreditó HTTP 200 de `https://mtbpro.ddns.net/delete-account.html`.
- No se ejecutó el flujo completo desde un Android físico.

### Acciones de cierre
1. Desplegar la página web al hosting público correcto y comprobar HTTP 200, TLS válido, acceso mundial, sin login previo y funcionamiento desde navegador incógnito.
2. Comprobar que la página permite solicitar el borrado desde fuera de la app, incluyendo autenticación y errores.
3. Resolver el caso de propietario/admin de grupo para que el usuario tenga un camino practicable sin reinstalar o acceder a un dispositivo antiguo.
4. Repetir E2E solo con nuevas identidades QA y grupo de staging específico, cubriendo `mtb_group_members`, `live_locations`, duelos, retos, segmentos, esfuerzos, favoritos, cuotas, fotos y archivos.
5. Definir qué queda en backups/logs, por qué, plazo real y borrado automático. No declarar “borrado inmediato de todo” si copias de seguridad conservan datos hasta expirar.
6. Completar en Play Console las preguntas de Data deletion y registrar la misma URL externa.

El expediente de la ejecución E2E se propuso en PR #123: [Documentar auditoría de eliminación de cuenta](https://github.com/emiliopousada-svg/senda-mtb/pull/123). Ese PR es documentación y no se considera fusionado hasta comprobar su estado.

## 7. Comunidad y contenido generado por usuarios (UGC) — BLOQUEO P0

La aplicación tiene rutas comunitarias y elementos de interacción/participación de usuarios. Según la política UGC de Google Play, se necesita moderación robusta y continua. No basta con recortar coordenadas o disponer de controles de seguridad backend.

No se localizaron pruebas de que estén completos estos elementos:
1. Términos/reglas de comunidad claros y accesibles.
2. Aceptación afirmativa de términos antes de que el usuario publique UGC.
3. Reportar contenido concreto (ruta, comentario, foto, avatar u otro contenido visible).
4. Bloquear usuarios, con efecto real sobre la visibilidad/interacción.
5. Canal y proceso operativo para recibir, revisar y resolver denuncias.
6. Procedimiento para retirar contenido infractor, actuar ante reincidencia y escalar casos urgentes.
7. Responsable, tiempos de revisión y trazabilidad mínima de las actuaciones.
8. Reglas contra acoso, amenazas, odio, contenido sexual, ilegal, spam, doxxing y exposición de datos personales.

**Corrección requerida:** diseñar e implementar el conjunto completo de aceptación de términos + reportar + bloquear + moderación y administración operativa. No añadir botones que no creen una denuncia real ni declarar que existe moderación si nadie recibe/revisa los reportes. Hasta cerrar esto, no habilitar la comunidad en una versión enviada a revisión.

## 8. Declaraciones de Play Console y contenido de la ficha

| Declaración/elemento | Estado | Qué hacer |
|---|---|---|
| App access | **PENDIENTE** | Preparar cuenta revisora estable, instrucciones de acceso y OTP resoluble por Google. Evitar credenciales personales y datos reales. Explicar funciones que necesitan cuenta/grupo y cómo probarlas. |
| Ads | **EXTERNO** | No se observó SDK de publicidad en dependencias directas de package.json; esto no acredita ausencia de anuncios en todos los SDKs/servicios. Inspeccionar dependencias transitivas y decidir la respuesta de “contiene anuncios”. |
| Target audience | **EXTERNO** | Declarar público real; no marcar Designed for Families si no se diseña para niños. Alinear edad objetivo y listing. |
| Content rating | **PENDIENTE** | Completar cuestionario IARC con comunidad, contenido de usuario, ubicación, interacciones y enlaces externos. Mantenerlo actualizado. |
| Data Safety / Data deletion | **PENDIENTE** | Completar después de cerrar inventario, política, proveedores y retención. |
| Health apps declaration | **PENDIENTE** | Declarar actividad física y datos de salud/fitness que correspondan; confirmar disclaimers y no hacer afirmaciones médicas. No hay integración Health Connect identificada en el código revisado. |
| FGS location | **PENDIENTE** | Declarar tipo, función principal, inicio explícito, interrupción y vídeo real. |
| Fine location | **PENDIENTE** | Completar declaración de necesidad de ubicación precisa/live tracking y justificar por qué coarse/location button no es suficiente para el trazado GPS. |
| App category | **EXTERNO** | Elegir categoría coherente con MTB/fitness/maps y funciones reales. |
| Store listing | **PENDIENTE** | Nombre, short description (máximo 80 caracteres), descripción completa, icono, feature graphic, capturas reales, email de soporte y URLs públicas. No prometer características no disponibles o descartadas. |
| Localización de listing | **PENDIENTE** | Preparar textos en los idiomas realmente soportados; revisar traducciones y capturas correspondientes. |
| Contacto de soporte | **PENDIENTE** | Publicar contacto funcional, consistente con política y ficha. |
| App links / assetlinks | **PARCIAL** | `assetlinks.json` está versionado y se copia a `www/.well-known`; probar URL HTTPS real y cotejar huella con certificado correcto de Play App Signing. |
| Pruebas internas/cerradas | **EXTERNO** | Crear track de prueba, lista de testers, instrucciones y feedback. Cumplir requisitos de testing de cuentas personales nuevos desarrolladores cuando Play Console indique el régimen aplicable. |
| Clasificación de permisos | **EXTERNO** | Responder a todos los formularios de permisos sensibles que Play Console muestre para el AAB concreto. |

## 9. Pruebas de dispositivo y producto

La auditoría anterior registró 1.246/1.246 tests Node, browser smoke aprobado, build web y assembleDebug. En el repositorio principal actual la versión ya aparece como 0.2.147; esos números históricos no deben presentarse como una nueva ejecución sobre 0.2.147.

El usuario ha confirmado que:
- Las rutas circulares fueron retiradas; el planificador actual es punto a punto.
- El autocentrado GPS fue corregido.
- Los mapas de Galicia se descargan y los grafos se descargan automáticamente al finalizar la descarga de mapas.
- Overpass Galicia está funcionando.
- Virtual Indoor fue descartado y no forma parte del producto.

Estos puntos son estado funcional comunicado por el usuario, no bloqueos de política Play. No incluir rutas circulares ni Virtual Indoor en la ficha ni en las declaraciones.

Pruebas pendientes para el expediente:
- Instalación limpia y permisos en Android físico.
- Grabación con pantalla encendida/apagada, segundo plano, Doze y restricciones de fabricante.
- Seguimiento de ruta, desvíos y pérdida de red/GPS.
- BLE: sensores reales y compatibilidad concreta con Wahoo u otros modelos que se quieran anunciar.
- Notificaciones, alarmas exactas, reinicio y denegación de permisos.
- Descarga real de mapas + grafos, modo avión y navegación sin red (aunque el usuario ya confirmó la descarga de Galicia, guardar evidencia reproducible).
- Eliminación desde Android y web con cuentas QA.
- Comunidad y Guardian Mode con cuentas/números de prueba.
- Accesibilidad, estabilidad, consumo de batería y manejo de errores.

## 10. Mapas, datos externos y propiedad intelectual

- El inventario documenta proveedores de mapas/teselas, IGN, OSM, Esri, OpenTopoMap, CyclOSM y routing Valhalla.
- Revisar atribuciones visibles en mapa y cumplimiento de licencias/condiciones de cada proveedor.
- La documentación previa indica que no se acreditó permiso ni tasa para descargas masivas del endpoint TMS IGN. Confirmar condiciones de uso y límites con el proveedor antes de publicar/expandir el servicio.
- Confirmar que los términos de uso de teselas permiten el comportamiento actual de caché/offline; no inferir que ver un mapa online autoriza descargarlo para uso offline.
- Revisar licencias de dependencias, iconos, fuentes, fotos y recursos gráficos.
- El funcionamiento del contenedor Overpass Galicia no equivale por sí mismo a permiso de redistribución de datos ni a cumplimiento de atribuciones OSM.

## 11. Requisitos de contenido, estabilidad y seguridad

- La app debe funcionar sin cierres, bloqueos ni pérdida de datos ante falta de red, GPS o servicios externos.
- No mostrar datos falsos ni afirmar que SOS sustituye a un servicio de emergencia.
- La ubicación viva debe ser voluntaria, claramente indicada y detenida/limpiada al finalizar o salir del grupo.
- No publicar tracks privados por defecto; la publicación comunitaria debe ser una acción consciente.
- Mantener límites de acceso backend, separación de usuarios y protección de archivos.
- Revisar logs/errores para evitar tokens, contraseñas, OTP, coordenadas privadas y datos personales.
- Confirmar TLS/certificados, cabeceras, backups y actualizaciones de PocketBase en el entorno real.
- Revisar crashes/ANR, Android vitals y compatibilidad en el track de prueba antes del lanzamiento.

## 12. Plan de corrección priorizado

### Fase 1 — Bloqueos legales y de política (antes de subir a revisión)
1. Confirmar identidad legal y contacto del responsable, proveedores, transferencias y retención.
2. Redactar y publicar política de privacidad en una página HTTPS pública; añadir enlace visible dentro de Perfil/Ajustes y reservar URL en Play Console.
3. Publicar `delete-account.html` en el hosting correcto; verificar desde navegador externo y cerrar escenarios de grupos/retención.
4. Completar UGC: términos + aceptación previa + reporte + bloqueo + flujo real de moderación y responsable.
5. Ejecutar E2E completo de borrado con grupo de staging y nuevas cuentas QA.

### Fase 2 — Dispositivo y manifiesto
6. Generar el AAB candidato desde el commit/tag que se va a enviar.
7. Extraer manifiesto fusionado del AAB y revisar todos los permisos/componentes, especialmente ubicación, FGS, exact alarms, boot receiver, almacenamiento y features GPS.
8. Completar pruebas físicas de GPS/Doze, notificaciones, BLE, alarmas, mapas offline y borrado.
9. Confirmar App Links y certificado de firma de Play.

### Fase 3 — Play Console y ficha
10. Completar Data Safety + Data deletion con el inventario real.
11. Completar Health apps, fine location, FGS location, App access, ads, público objetivo, clasificación y demás declaraciones solicitadas.
12. Crear credenciales e instrucciones para revisores.
13. Preparar ficha, capturas/vídeos auténticos, icono, feature graphic, soporte y traducciones.
14. Ejecutar prueba interna/cerrada conforme a las condiciones de la cuenta y corregir los hallazgos antes de producción.

## 13. Evidencias y documentos relacionados

- `docs/PLAY_STORE/CHECKLIST_PLAY_STORE.md` — checklist anterior (17-12-2026, versión 0.2.141); contiene estados históricos y no refleja completamente la versión 0.2.147.
- `docs/PLAY_STORE/PENDIENTES.md` — pendientes anteriores; útil como historial, no como estado actual único.
- `docs/PLAY_STORE/AUDITORIA_DATOS_PRIVACIDAD.md` — inventario de datos.
- `docs/PLAY_STORE/SEGURIDAD_Y_PRIVACIDAD.md` — detalle de salvaguardas y disclosure.
- `docs/PLAY_STORE/PRUEBAS_FUNCIONALES.md` — pruebas históricas y sus límites.
- `docs/PLAY_STORE/GPS_Y_GRABACION.md` — arquitectura y plan de pruebas GPS.
- `docs/PLAY_STORE/GUIA_EVIDENCIAS_FISICAS.md` — guía para pruebas y grabaciones físicas.
- PR #123 — expediente E2E de borrado: https://github.com/emiliopousada-svg/senda-mtb/pull/123 (documentación separada, estado abierto al redactar este informe).

## 14. Fuentes oficiales de Google Play consultadas (18-12-2026)

- Target API: https://support.google.com/googleplay/android-developer/answer/11926878
- User Data / Privacy: https://support.google.com/googleplay/android-developer/answer/10144311
- Data Safety: https://support.google.com/googleplay/android-developer/answer/10787469
- Account deletion: https://support.google.com/googleplay/android-developer/answer/13327111
- Prepare app for review: https://support.google.com/googleplay/android-developer/answer/9859455
- Background location: https://support.google.com/googleplay/android-developer/answer/9799150
- Minimum scope / fine location / location button: https://support.google.com/googleplay/android-developer/answer/17033915
- Foreground services: https://support.google.com/googleplay/android-developer/answer/13392821
- UGC policy: https://support.google.com/googleplay/android-developer/answer/9876937
- Policy update 29-10-2026 (location changes): https://support.google.com/googleplay/android-developer/answer/18100766

## 15. Dictamen final

SENDA MTB tiene el target API vigente, configuración de firma/release automatizada, consentimiento previo de ubicación, GPS foreground nativo y una base de eliminación de cuenta. Son avances reales, pero no equivalen a estar listo para publicación.

**No enviar todavía a revisión.** Los bloqueos principales son: política pública, página web de eliminación publicada y completa, UGC con moderación efectiva, declaraciones de Play Console y evidencias físicas. Una vez cerrados esos puntos, generar e inspeccionar el AAB final y pasar primero por prueba interna/cerrada.
