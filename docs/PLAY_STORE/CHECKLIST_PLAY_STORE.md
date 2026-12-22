# Checklist de publicación en Google Play

**Fecha:** 2026-12-17 · **Versión:** `0.2.141` · **Rama de trabajo:** `audit/google-play-remediation-2026-12-17` · **Base:** `a0851e6fce8bd4d1da6b9b08fa6ff11b51302662`

> Esta es una instantánea histórica. Para el estado inspeccionado el 2026-12-20 (`0.2.150`) y el plan priorizado, consultar [PLAN_REMEDIACION_2026-12-20.md](PLAN_REMEDIACION_2026-12-20.md).

**Seguimiento GPS 2026-12-20:** el usuario informa que la grabación offline/pantalla apagada funciona al esperar señal; salir inmediatamente puede dejar el track incompleto. El código descarta fixes con precisión >30 m y ahora da 120 s al primer fix antes de reconfigurar. No se recibió evidencia física reproducible. El análisis y protocolo actual están en [GPS_Y_GRABACION.md](GPS_Y_GRABACION.md).

Estados y evidencia se limitan a lo inspeccionado en esta revisión; Play Console no fue consultada.

## Seguimiento de remediación — 2026-12-17

- Contexto histórico: rama `audit/google-play-remediation-2026-12-17`, basada en `a0851e6`; los cambios de remediación se registraron entonces y después se integraron.
- El aviso de ubicación y el consentimiento antes del GPS están implementados en código y cubiertos por pruebas automatizadas. Aún requieren prueba física de primer inicio y permiso Android.
- Se añadió el recurso local `delete-account.html`, el cliente web de eliminación y un enlace desde Perfil. El repo demuestra su implementación y empaquetado, pero no acredita la disponibilidad actual de la URL pública; el requisito web sigue **PARCIAL** hasta verificarlo.
- La política pública sigue pendiente; no se añadieron datos legales/contacto inventados. La comunidad sigue pendiente de términos, denuncia, bloqueo y proceso de moderación.
- Resultado histórico de la remediación (2026-12-17): `npm test` 1.246 aprobadas; `npm run test:browser`, `npm run build` y `:app:assembleDebug` aprobados. Para 0.2.150, consultar [PRUEBAS_FUNCIONALES.md](PRUEBAS_FUNCIONALES.md). Ningún resultado implica aceptación de Play ni prueba física.

## Paquete Android

| Requisito | Estado | Evidencia actual | Acción antes de publicar |
|---|---|---|---|
| `versionName` | VERIFICADO | [package.json](../../package.json): `0.2.141`; Android deriva el nombre desde ahí. | Confirmar que el bundle que se suba sigue siendo esta versión. |
| `versionCode` | VERIFICADO en configuración/build debug | [android/app/build.gradle](../../android/app/build.gradle) deriva el código SemVer con offset `1.000.000`; manifest debug generado: `1.002.141` (`1002141`). | Confirmar `versionCode` y `versionName` leyendo el AAB final que se suba. |
| `minSdkVersion` | VERIFICADO en configuración | [android/variables.gradle](../../android/variables.gradle): API 24. | Revisar en Play Console el catálogo/dispositivos resultante. |
| `targetSdkVersion` y `compileSdk` | VERIFICADO en configuración | Ambos son API 36 en [android/variables.gradle](../../android/variables.gradle). La política oficial exige API 36 para nuevas apps y actualizaciones desde el 31-08-2026. | Volver a comprobar el requisito al enviar la release; no inferir aceptación de Play solo por el valor del código. |
| AAB de producción | IMPLEMENTADO | [`.github/workflows/android.yml`](../../.github/workflows/android.yml) genera APK y AAB firmados; release `v0.2.141` publicada. | Descargar e inspeccionar el AAB exacto que se subirá. La publicación y el track son manuales. |
| Firma del artefacto de release | VERIFICADO en CI de release | El workflow requiere secretos de firma completos y verifica el certificado antes de producir artefactos. No se expusieron secretos durante la auditoría. | Comprobar la firma del artefacto que se suba y conservar el keystore/huella de forma segura. |
| Play App Signing | EXTERNO | Firmar el AAB con una clave de subida no prueba que la cuenta/app esté inscrita en Play App Signing. | Verificar inscripción, certificado de firma de app y certificado de subida en Play Console. |
| Manifiesto fusionado de release | PARCIAL | El manifest Android fuente está en [AndroidManifest.xml](../../android/app/src/main/AndroidManifest.xml). Se generó la fusión debug actual, que incorpora permisos/componentes de plugins. El informe de fusión release local no se tomó como evidencia actual del AAB. | Extraer y revisar el manifiesto del AAB `0.2.141` antes de enviar. |
| Compatibilidad de dispositivos | PARCIAL | El manifest declara `android.hardware.location.gps` sin `required="false"`; BLE sí es opcional. API mínima 24. | Revisar el filtro real de dispositivos en Play Console; confirmar que excluir dispositivos sin GPS es intencionado. |

## Permisos y servicios

| Elemento | Estado | Evidencia / riesgo | Acción |
|---|---|---|---|
| Ubicación precisa y aproximada | IMPLEMENTADO en código | `ACCESS_FINE_LOCATION` y `ACCESS_COARSE_LOCATION` en el manifest fuente. [app/gps.js](../../app/gps.js) muestra disclosure con acciones afirmativa/declinar antes de acceso GPS y del permiso; declinar bloquea el acceso. | Probar primer inicio, aceptación/declinación y diálogo Android en dispositivo físico. No se cambiaron permisos. |
| Foreground service de ubicación | IMPLEMENTADO en código / EXTERNO en declaración | `SendaLocationService` declara `foregroundServiceType="location"`; manifest fuente incluye `FOREGROUND_SERVICE` y `FOREGROUND_SERVICE_LOCATION`. Android 14+ requiere tipo y permiso apropiados. | Completar declaración de FGS en Play Console: funcionalidad, impacto si se demora/interrumpe, caso de uso y vídeo de demostración. |
| Ubicación en segundo plano | PARCIAL | No se declara `ACCESS_BACKGROUND_LOCATION`. El seguimiento se basa en el FGS de ubicación iniciado desde la app y su notificación. | No añadir permisos por inferencia. Validar restricciones del sistema, inicio visible, pantalla apagada y retorno desde background. |
| Notificaciones | IMPLEMENTADO | `POST_NOTIFICATIONS` y notificaciones persistentes/avisos en código. | Probar permisos y denegación en Android 13+ y verificar que GPS sigue mostrando estado explicativo. |
| `SCHEDULE_EXACT_ALARM` | PARCIAL / EXTERNO | No está en el manifest fuente; aparece en el manifest debug fusionado por el plugin de notificaciones locales. Código agenda recordatorios de mantenimiento y avisos inmediatos. No se verificó la autorización especial ni el comportamiento de reloj exacto en dispositivo. | Verificar si el producto necesita exactitud horaria para una función principal, si el usuario concede el acceso especial y si el plugin tiene fallback aceptable. Completar la declaración aplicable si Play Console la solicita. No afirmar cumplimiento solo por aparecer el permiso. |
| `RECEIVE_BOOT_COMPLETED` | IMPLEMENTADO indirectamente | Lo aporta el plugin de notificaciones locales en el manifest fusionado; el receiver restaura avisos tras reinicio. | Confirmar necesidad y comportamiento en el AAB final y tras reinicio. |
| Bluetooth LE | IMPLEMENTADO | `BLUETOOTH_SCAN` con `neverForLocation`, `BLUETOOTH_CONNECT`; permisos legacy acotados por versión. | Probar concesión/denegación en Android 12+ y escaneo/conexión reales. |
| `WAKE_LOCK` | IMPLEMENTADO | Servicio GPS usa un bloqueo parcial durante el seguimiento activo. | Medir batería y confirmar liberación en pausa, parada y error; declarar el uso de forma coherente en ficha/políticas. |
| Almacenamiento heredado | IMPLEMENTADO con límites | `READ_EXTERNAL_STORAGE` hasta API 32; `WRITE_EXTERNAL_STORAGE` hasta API 29. Importación de tracks y compatibilidad antigua. | Verificar importación con selector de archivos en versiones actuales y confirmar que no se depende de acceso amplio en APIs modernas. |
| Seguridad de red/backups | IMPLEMENTADO en configuración | `allowBackup=false`, `usesCleartextTraffic=false`; CSP en [index.html](../../index.html). | Revisar cabeceras reales de hosting y manifest final, no solo el meta-CSP. |

## App content, privacidad y políticas

| Declaración o requisito | Estado | Evidencia / acción |
|---|---|---|
| Política de privacidad pública | PENDIENTE | No se encontró una página pública ni enlace a política en la interfaz. [SECURITY_AND_PRIVACY.md](../../SECURITY_AND_PRIVACY.md) es documentación de repositorio, no sustituye una URL pública y un enlace dentro de la app. Publicar una página HTTPS específica, no PDF, accesible sin cuenta y coherente con datos, SDKs, mapas y backend. |
| Eliminación de cuenta en la app | PARCIAL | UI y cliente en [index.html](../../index.html) / [app/cloud.js](../../app/cloud.js), endpoint en [pb_hooks/account.pb.js](../../pb_hooks/account.pb.js). Las cuentas que administran grupos deben transferir/eliminar el grupo antes de continuar. | Probar en servidor desplegado y resolver el caso de administradores sin acceso a la app antes de declarar el flujo completo. |
| Recurso web para solicitar eliminación | PARCIAL | La página pública [eliminar-cuenta.html](https://www.senda-mtb.es/eliminar-cuenta.html) y su script están accesibles; el formulario envía la autenticación/eliminación a `mtbpro.ddns.net`. El enlace de Perfil usa la página publicada. | Probar el flujo completo con cuenta QA desechable y sin sesión; confirmar alcance/retención y resolver el caso de grupos administrados. |
| Data Safety y preguntas de eliminación | EXTERNO | No se inspeccionó la ficha de Play Console. Preparar declaración a partir del inventario de datos de [SEGURIDAD_Y_PRIVACIDAD.md](SEGURIDAD_Y_PRIVACIDAD.md); revisar ubicación, salud/actividad, datos de cuenta, contactos, contenido compartido, fotos, sincronización, proveedores y retención real. |
| Health apps declaration | EXTERNO | La app registra actividad física y puede procesar pulso, potencia, cadencia, edad y peso. Completar la declaración de salud que corresponda en Play Console y revisar el texto/disclaimer aplicable. |
| Contenido generado por usuarios (UGC) | PENDIENTE | La comunidad publica rutas y permite interacciones sociales. No se localizaron términos aceptados antes de publicar, ni funciones visibles de reporte de contenido/usuarios o bloqueo. La política de UGC de Play requiere reglas y moderación con reporte/bloqueo aplicables. |
| Acceso del revisor | EXTERNO | Cuenta, verificación OTP, grupos y algunas funciones requieren sesión. Crear cuenta de revisión y proporcionar instrucciones funcionales sin depender de un correo personal, OTP inaccesible o invitación privada. |
| FGS location declaration y vídeo | EXTERNO | Debe declararse el tipo de foreground service en Play Console y proporcionar la evidencia de vídeo solicitada para su caso de uso. Usar vídeo real del flujo GPS, indicando impactos de interrupción. |
| Ads | EXTERNO | No se observó SDK de publicidad en dependencias directas, pero la declaración “contiene anuncios” no fue consultada. Revisar todas las dependencias/servidor y responder en App content. |
| Público objetivo y calificación de contenido | EXTERNO | No hay evidencia de valores enviados a Play Console. Declarar edades objetivo y completar la clasificación, incluido contenido generado por usuarios. |
| Ficha, textos y datos de contacto | PENDIENTE / EXTERNO | No se encontró el texto de ficha de Play, feature graphic ni capturas de tienda. Preparar descripción corta (máximo 80 caracteres), descripción completa, soporte y localización. |
| Condiciones de descarga offline IGN | EXTERNO | [MAP_PROVIDERS.md](../../MAP_PROVIDERS.md) indica que no se ha verificado autorización o límite de tasa para descargas masivas del endpoint TMS IGN. Los límites de la app son salvaguardas locales, no permiso del proveedor. | Confirmar condiciones/licencia y límites operativos con IGN antes de promocionar o ampliar descargas por regiones; confirmar también cobertura de Portugal, que no está garantizada por el proveedor documentado. |

## Activos gráficos y evidencias

- Existen `icon-192.png`, `icon-512.png` (512×512, 251.303 bytes) e `icon-maskable-512.png` (512×512, 178.427 bytes), además de recursos de launcher Android.
- Las dimensiones y tamaños son compatibles con parte de las especificaciones del icono, pero no se verificaron modo de color, transparencia, diseño ni subida a la ficha.
- No se encontraron capturas de la app ni vídeos de funcionamiento en el repositorio. Los hero images, iconos y pantalla de carga son recursos gráficos, no evidencias de funcionamiento.
- Una captura de la pantalla Inicio sí se obtuvo temporalmente del AVD `mtb_test` para comprobar el mecanismo; se eliminó. No demuestra GPS real y no se presenta como captura de tienda.

## Referencias oficiales consultadas

- [Target API level requirements](https://support.google.com/googleplay/android-developer/answer/11926878?hl=en)
- [Play App Signing](https://support.google.com/googleplay/android-developer/answer/9842756?hl=en)
- [User Data / Data Safety](https://support.google.com/googleplay/android-developer/answer/10144311?hl=en)
- [Account deletion requirements](https://support.google.com/googleplay/android-developer/answer/13327111?hl=en)
- [Prepare your app for review](https://support.google.com/googleplay/android-developer/answer/9859455?hl=en)
- [Preview assets](https://support.google.com/googleplay/android-developer/answer/9866151?hl=en)
- [Foreground service requirements](https://support.google.com/googleplay/android-developer/answer/13392821?hl=en)
- [User Generated Content policy](https://support.google.com/googleplay/android-developer/answer/9876937?hl=en)
- [Health Content and Services](https://support.google.com/googleplay/android-developer/answer/16679511?hl=en)
- [Android location foreground service](https://developer.android.com/develop/background-work/services/fgs/service-types#location)
- [Android alarms](https://developer.android.com/develop/background-work/services/alarms)

Las políticas pueden cambiar. Reconfirmar enlaces, fechas y declaraciones justo antes del envío.

