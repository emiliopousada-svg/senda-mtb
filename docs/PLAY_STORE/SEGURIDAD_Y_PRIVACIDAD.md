# Seguridad y privacidad — inventario auditado

**Auditoría:** 2026-12-17 · **Versión:** `0.2.141` · **Rama de trabajo:** `audit/google-play-remediation-2026-12-17` · **Base:** `a0851e6fce8bd4d1da6b9b08fa6ff11b51302662`

> Fotografía histórica de `0.2.141`. Para estado y pendientes de `0.2.150`, consultar [PLAN_REMEDIACION_2026-12-20.md](PLAN_REMEDIACION_2026-12-20.md). La publicación de la página web de eliminación y la configuración externa siguen sin quedar acreditadas por este archivo.

## Seguimiento de remediación — 2026-12-17

- **Corregido en código:** aviso destacado, previo al acceso de GPS, que describe ubicación precisa, uso durante grabación/seguimiento incluso en segundo plano, sincronización potencial de actividad, publicación comunitaria explícita y peticiones de teselas. Declinar bloquea el acceso; pruebas automatizadas cubren aceptación/declinación y SOS.
- **Eliminación web preparada:** [delete-account.html](../../delete-account.html) y [app/account-deletion-web.js](../../app/account-deletion-web.js) autentican al usuario y llaman al endpoint existente sin guardar el token en almacenamiento. Se enlaza desde Perfil. Es código sin publicar; el servidor y el dominio no se verificaron.
- **No resuelto:** política de privacidad pública/in-app, UGC (términos, reportes, bloqueo y revisión), retención/backups/logs, contacto/identidad del responsable, y eliminación de cuentas que administran grupos.
- **Validación:** suite 1.246/1.246; pruebas dirigidas 48/48; smoke browser, build y Android debug aprobados. Sin acceso al backend, sin análisis de red ni prueba física.

Este documento describe los flujos que se pueden inferir del código versionado; no sustituye una política legal ni confirma la configuración efectiva del servidor, SDKs, hosting o Play Console.

## Datos tratados según el código

| Categoría | Datos / propósito | Local, servidor o publicación | Qué falta confirmar |
|---|---|---|---|
| Cuenta e identidad | Correo, UID, apodo, OTP/token y estado de sesión; autenticación, perfil y sincronización. | PocketBase; sesión web en `sessionStorage`; almacenamiento seguro nativo según [app/cloud.js](../../app/cloud.js). | Retención, logs de autenticación, proveedores SMTP y medidas de producción del servidor. |
| Ubicación y actividad | Coordenadas precisas, marcas de tiempo, velocidad, rumbo, precisión, altitud, distancia y segmentos; GPS, estadísticas y navegación. | Grabación y borrador local; se sincroniza como actividad privada si el usuario usa cuenta. Al publicar, se prepara una versión comunitaria simplificada. | Declarar correctamente recogida/compartición y retención en Data Safety; validar retención de copias/logs del servidor. |
| Ubicación en directo | Coordenada precisa y apodo de miembro mientras comparte durante una actividad. | La transmisión empieza desactivada y requiere elegirla al iniciar una salida y un grupo; endpoint PocketBase. La UI limita frecuencia a 30 o 60 s. | Verificar endpoint, acceso real del grupo, cron/retención y eliminación en la instancia desplegada. No afirmar que usuarios fuera del grupo nunca pueden acceder sin inspeccionar el servidor activo. |
| Sensores / deporte | Frecuencia cardiaca, cadencia, potencia y velocidad de rueda; métricas de rendimiento. | Leídas por perfiles BLE en [app/sensors.js](../../app/sensors.js) y asociadas a actividad; las actividades sincronizadas pueden llevar datos de track. | Clasificar conforme a política de salud/fitness; confirmar qué campos llegan al servidor y qué se excluye al compartir. |
| Perfil físico | Edad, peso y altura; cálculo y presentación de estadísticas. | Perfil de cuenta en PocketBase según UI/documentación. | Validar controles de acceso, retención y declaración de datos de salud en Play Console. |
| Contactos de seguridad | Nombre y teléfono que el usuario introduce para preparar SOS. | Preferencias locales y/o sincronizadas con la cuenta según estado; se emplean para lanzar el flujo elegido por el usuario. | Confirmar acceso, persistencia, borrado y destinatarios reales; no declarar como agenda/contactos del teléfono si solo se introducen manualmente. |
| Fotos y medios | Avatar, foto de bicicleta, fotos asociadas a ruta y logos de grupo. | Local y/o servidor; la interfaz permite publicar avatar con consentimiento; fotos de ruta pueden hacerse públicas al publicar. | Validar buckets, URLs, autorización, metadatos, retención y mecanismos de retirada. |
| Comunidad | Rutas, comentarios/valoraciones, segmento, grupo, retos, duelos, apodo, contenido y actividad. | PocketBase y vistas comunitarias según publicación/acciones del usuario. | Moderación UGC y datos de usuario público: no se localizaron términos, reporte o bloqueo. |
| Sensores registrados y ajustes | IDs/nombres de dispositivos BLE y preferencias de interfaz. | Almacenamiento local; la UI indica que sensores y mapas no se sincronizan entre dispositivos. | Confirmar inventario final del almacenamiento local y que no se transmite el ID BLE al servidor. |
| Mapas y búsquedas | Peticiones de teselas y algunas consultas de POI/routing incluyen el área/posición solicitada. | Proveedores de mapas, IGN, backend PocketBase y/o Valhalla. | Revisar políticas y logs de cada proveedor/operador, transferencias y retención; informar en política de privacidad. |

## Destinos y servicios observados

- Backend configurado: `https://mtbpro.ddns.net`, PocketBase según [app/config.js](../../app/config.js).
- Mapas externos: OpenTopoMap, CyclOSM, OpenStreetMap, Esri e IGN; la tesela online no se guarda persistentemente offline.
- Routing online: hooks de navegación hacia Valhalla configurado en servidor; el operador controla logs y retención.
- Comunicación y correo de cuenta: endpoints/SMTP dependen de la configuración de PocketBase.
- Las dependencias directas de [package.json](../../package.json) no muestran un SDK de anuncios, pero la declaración de publicidad debe comprobarse en el bundle y Play Console.

## Salvaguardas localizadas

- `allowBackup="false"` y `usesCleartextTraffic="false"` en [AndroidManifest.xml](../../android/app/src/main/AndroidManifest.xml).
- CSP en [index.html](../../index.html); aún debe confirmarse una cabecera CSP efectiva desde el hosting y revisar cambios del bundle.
- Tokens web se mantienen por pestaña en `sessionStorage`; esto no los protege de JavaScript malicioso del mismo origen. La app nativa usa SecureStorage según [app/cloud.js](../../app/cloud.js) y dependencias.
- El endpoint de borrado revalida contraseña, limita intentos y elimina cuenta/datos relacionados en transacción ([pb_hooks/account.pb.js](../../pb_hooks/account.pb.js)); las pruebas de hook no demuestran que la instancia activa haya desplegado este hook.
- Para compartir una ruta, el cliente prepara una copia simplificada y advierte del recorte de extremos y de riesgos de fotos/POI ([app/community-routes.js](../../app/community-routes.js), [index.html](../../index.html)).
- El SOS no envía automáticamente: el usuario revisa y confirma el mensaje. La app no sustituye un servicio de rescate.

## Hallazgos críticos de privacidad / Google Play

### Política de privacidad pública — PENDIENTE

No se encontró una URL pública de privacidad ni un enlace a una política completa dentro de la app. El aviso in-app de ubicación añadido durante la remediación es un disclosure específico, no sustituye la política. El archivo interno [SECURITY_AND_PRIVACY.md](../../SECURITY_AND_PRIVACY.md) está fechado para `0.2.139` y no satisface el requisito de página web pública. Falta confirmar identidad legal y contacto del responsable, retención de datos/backups/logs, proveedores y transferencias reales. Publicar una política HTTPS accesible sin cuenta y enlazarla en la ficha y la app solo después de validar esos datos.

### Eliminación de cuenta — PARCIAL

Perfil permite solicitar borrado con contraseña, cliente y endpoint versionados. Se añadió una página web que autentica y usa el endpoint y un enlace desde la app, pero aún no se publicó ni probó en el dominio. El endpoint rechaza cuentas que administran grupos; ese caso necesita un camino alternativo accesible sin la app. Verificar proceso/tiempo de borrado y responder preguntas de eliminación de Play. El borrado no equivale a purgar backups o logs operativos; las políticas de retención del operador deben explicarse.

### UGC y moderación — PENDIENTE

La app permite visualizar/publicar contenido comunitario. La búsqueda en la UI y hooks no localizó términos aceptados antes de publicar, controles de reporte de contenido/usuarios ni bloqueo de usuarios. No se añadieron controles parciales que aparenten enviar reportes sin un proceso de revisión verificado. Google Play exige medidas de moderación, reglas y mecanismos aplicables de reporte/bloqueo para contenido generado por usuarios. Definir los términos y el proceso de moderación y completarlos dentro de la app antes de enviar.

### Declaraciones de salud — EXTERNO

La app ofrece actividad física y métricas BLE (incluido pulso), estadísticas y datos de perfil como edad/peso. Completar la declaración de Health apps en Play Console y revisar qué disclosure/disclaimer corresponde al caso real; no describir estimaciones de calorías/potencia como medidas clínicas. No se encontró integración Health Connect.

### Data Safety — EXTERNO

No se consultó Play Console. Preparar la declaración a partir del inventario anterior y verificarla contra el comportamiento del servidor y SDKs incluidos. No se debe marcar que un dato no se comparte hasta confirmar rutas de red, backups, logs, proveedores y contenido público.

## Límites de esta revisión

- No se ejecutó una auditoría de penetración ni se enviaron datos al servidor de producción.
- No se inspeccionó la configuración activa de PocketBase, logs, políticas de backup, SMTP, proxy, DNS/TLS, Play Console o terceros.
- No se verificó con tráfico de red cada dato enviado por Android, cada SDK o cada colección.
- Las propiedades de migraciones/hooks versionados solo prueban que hay código en el repositorio, no que la instancia lo haya desplegado.

