# Plan de remediación Google Play — 2026-12-20

**Versión inspeccionada:** `0.2.149` (`package.json:3`)
**Alcance inicial:** revisión del árbol de trabajo; el contenido previo describía únicamente el documento y el script de AAB. La actualización del 2026-12-20 amplía el alcance a la adquisición GPS inicial, documentación de pruebas y uso del Gradle Wrapper. No se consultó Play Console ni se probaron servicios remotos.

## Cambios aplicados

1. **Comando reproducible para AAB.** Se añadió `npm run android:aab` en `package.json`. Ejecuta primero el build web y `npx cap sync`, y después `scripts/run-android-gradle.js bundleRelease`, que utiliza el Gradle Wrapper multiplataforma. Requiere JDK/Android SDK y que estén configuradas las cuatro variables `MTB_SIGNING_*`; Gradle aborta release si falta alguna (`android/app/build.gradle:25-48`). El workflow CI también genera `bundleRelease` (`.github/workflows/android.yml:103-115`).
2. **Registro de hallazgos y pasos externos.** Este documento conserva los bloqueos que no se pueden resolver de forma veraz sin Play Console, identidad/contacto del responsable o infraestructura desplegada.

## Estado comprobable en el repo

- **API Play:** `compileSdkVersion=36`, `targetSdkVersion=36`, `minSdkVersion=24` (`android/variables.gradle:1-4`). La guía actual de Google Play exige API 36 para nuevas apps y actualizaciones desde el 31-08-2026. Esto satisface el nivel objetivo a fecha de este documento, pero no garantiza aceptación.
- **Identidad y versión:** `applicationId=com.emiliopousada.sendamtb`, versión `0.2.149`, código calculado determinísticamente desde SemVer (`android/app/build.gradle:15-23,51-60`).
- **Release:** minificación activada y reglas ProGuard incluidas (`android/app/build.gradle:90-96`). La firma requiere secretos fuera del repo (`android/app/build.gradle:25-48`). El `.gitignore` excluye keystores y `.env` (`.gitignore:20-27`).
- **Red:** el manifiesto deniega cleartext (`android/app/src/main/AndroidManifest.xml:10-17`) y el entorno de producción apunta a HTTPS (`app/config.js:18-23`). El host local se limita al entorno development (`app/config.js:31-35`).
- **GPS/FGS:** se declaran ubicación precisa/aproximada, `FOREGROUND_SERVICE_LOCATION`, notificaciones y el servicio tipo `location` (`android/app/src/main/AndroidManifest.xml:53-56,76-83`). No se declara `ACCESS_BACKGROUND_LOCATION`. Se requiere la declaración FGS de Play y prueba real del flujo.
- **Adquisición GPS inicial:** el arranque de grabación no espera el primer fix. `onPos()` descarta posiciones con precisión superior a 30 m; una salida inmediata puede comenzar el cronómetro antes de guardar puntos válidos. El servicio nativo da ahora hasta 120 s antes de reconfigurar una solicitud que aún no ha recibido ningún fix; después de recibir uno, conserva el watchdog de 45 s. Esto reduce reinicios prematuros, pero no garantiza cobertura ni espera a una precisión inferior a 30 m.
- **Cuenta:** existe borrado desde Perfil (`index.html:894-907`) y página web (`delete-account.html:13-16`); el código del repo no acredita que el recurso esté desplegado ni que todos los casos, incluida administración de grupos, terminen en borrado.
- **Datos y comunidad:** se comparten rutas y existe comunidad con comentarios/fotos. El repo no demuestra una política de privacidad integral accesible dentro de la app ni controles visibles de denuncia de contenido/usuarios, bloqueo y revisión de reportes. La auditoría previa ya identificaba estos asuntos (`SEGURIDAD_Y_PRIVACIDAD.md`).
- **App Links:** el intent-filter verifica `mtbpro.ddns.net` (`AndroidManifest.xml:41-49`); `assetlinks.json` contiene una huella (`assetlinks.json:1-10`). Falta confirmar que sea el certificado de firma de app de Play y que el archivo publicado en el dominio coincida.

## Plan de trabajo priorizado y criterio de cierre

### P0 — Antes de crear el track interno

1. **Política de privacidad — requiere responsable del servicio.** Confirmar nombre legal/identidad que aparecerá en Play, correo o mecanismo de contacto, ubicación de publicación, retención de rutas/perfil/fotos, backups y logs, proveedores y transferencias. Con esos datos redactar política completa, publicarla en URL HTTPS pública sin login y enlazarla visiblemente en la app y en la ficha. Google requiere identificación/contacto, categorías y destinatarios, seguridad, retención y borrado. No copiar a producción una plantilla con marcadores.
2. **UGC — requiere decisión de moderación y despliegue backend.** Definir reglas de contenido prohibido y aceptación antes de publicar; diseñar denuncias de ruta/foto/comentario y usuario; implementar bloqueo efectivo; establecer cola/proceso de revisión, responsables, plazos y acciones. Confirmar colecciones, permisos y hooks de PocketBase desplegados. Criterio: un usuario de prueba puede denunciar y bloquear desde la app y la acción llega a un proceso operativo comprobable.
3. **Cuenta — validar URL y completar casos límite.** Publicar/probar `https://www.senda-mtb.es/eliminar-cuenta.html` desde navegador sin sesión; confirmar autenticación, resultado, instrucciones de datos retenidos y borrado de cuenta/datos. Resolver de forma compatible con la política el caso de administradores de grupo. Introducir URL web en el formulario de eliminación de Play Console.
4. **Firma y App Links.** Verificar secretos en GitHub sin imprimirlos; generar AAB firmado; habilitar Play App Signing. Comparar fingerprint de `assetlinks.json` con el certificado **de firma de la app** mostrado por Play (no asumir que coincide con la clave de subida), publicar el JSON en `https://mtbpro.ddns.net/.well-known/assetlinks.json` y probar `autoVerify` en dispositivo.

### P1 — Declaraciones de Play Console y manifiesto final

5. **Data Safety y Health apps.** Completar formularios a partir de la política y del inventario de datos. Confirmar prácticas reales de backend/SMTP, logs, backups, mapas, routing, almacenamiento, fotos, ubicación, métricas deportivas y SDKs incluidos. No declarar “no compartido” o “borrado inmediato” sin evidencia operacional.
6. **Ubicación y foreground service.** Presentar declaración de ubicación/FGS según los formularios que muestre la consola para esta app. Aportar explicación y vídeo de grabación/seguimiento iniciados por el usuario, notificación persistente y acción de parar. Mantener el alcance mínimo y no añadir `ACCESS_BACKGROUND_LOCATION` sin necesidad demostrada.
7. **Permisos fusionados.** Inspeccionar el manifest del AAB de release, incluidos permisos de plugins (notificaciones, alarmas, almacenamiento y boot). Quitar permisos solo tras demostrar que la función equivalente sigue operativa; probar importación de tracks y permisos en Android actual.

### P2 — Validación y ficha

8. **Artefacto y ficha.** Ejecutar `npm run android:aab` con firma configurada; revisar firma, `versionCode`, `versionName` y manifest fusionado. Completar clasificación, público objetivo, acceso de revisores, capturas, descripción, soporte, URL de privacidad y URL de borrado; después subir el AAB a pruebas internas. Cuando Play genere el informe de prelanzamiento para ese candidato, revisarlo y no promover a producción mientras haya bloqueos P0.
9. **Prueba física interna.** Instalar el build firmado desde el track interno en un dispositivo reciente; probar permisos GPS aceptados/denegados, grabación con pantalla apagada, pausa/parada, notificación, Bluetooth, enlaces de reset, borrado de cuenta y comunidad. Adjuntar evidencia real a las declaraciones.

## Actualización 2026-12-20 — GPS y documentación

- Se documenta el informe del usuario: la grabación Android en segundo plano, sin datos y con pantalla apagada funciona cuando se espera a obtener buena señal; salir inmediatamente puede producir un track fallido/incompleto. No se recibió el GPX, Logcat, modelo ni versión del dispositivo, así que se registra como observación reportada y no como prueba de campo reproducible por esta auditoría.
- El código confirma dos factores compatibles con ese síntoma: la grabación y el cronómetro empiezan antes del primer fix, y los puntos con precisión mayor de 30 m se descartan; además, el watchdog reiniciaba la solicitud si transcurrían 45 s sin ningún fix. Se amplió solo la ventana sin primer fix a 120 s y se añadió la precisión mínima observada a los diagnósticos agregados, sin coordenadas.
- Mantener como pendiente una repetición con el mismo escenario y GPX/diagnósticos anonimizados. La mejora del timeout no reemplaza la señal GNSS ni convierte el inicio de grabación en una espera por fix fiable.
- Se corrigió el comando AAB para usar `android/gradlew[.bat]`; el entorno Windows no tiene Gradle global, por lo que la forma previa no era ejecutable aquí.

## Motivo para no cambiar ciertos archivos

- No se creó una política legal ni un correo de soporte: esos datos no aparecen confirmados en el repo y una política inventada no cumple la norma.
- No se añadieron botones de denuncia/bloqueo sin endpoint, permisos y proceso de moderación demostrables; darían una impresión falsa de control efectivo.
- No se cambió la huella de `assetlinks.json`: el repo no identifica de forma verificable si la huella actual es de Play App Signing o de otra clave.
- No se eliminaron permisos de almacenamiento de forma especulativa: el proyecto usa el plugin Filesystem y sus manifiestos fusionados deben revisarse contra el AAB.

## Documentación oficial consultada

- [Target API level requirements](https://support.google.com/googleplay/android-developer/answer/11926878?hl=en-US-u-mu-fahren) — API 36 para apps nuevas/actualizaciones desde 31-08-2026.
- [User Data, Privacy Policy, Data Safety y eliminación de cuenta](https://support.google.com/googleplay/android-developer/answer/10144311?rd=1).
- [Developer Program Policy: UGC y foreground services](https://support.google.com/googleplay/android-developer/answer/18977446?hl=en&rd=1).
- [Ubicación en segundo plano](https://support.google.com/googleplay/android-developer/answer/9799150?hI=en) y [alcance mínimo/ubicación foreground](https://support.google.com/googleplay/android-developer/answer/17033915?hl=en-en).

Estas fuentes describen requisitos de Play; las decisiones de publicación y las declaraciones se completan en Play Console. La documentación no acredita que servidor, dominio, certificados o formularios externos estén correctamente configurados.
