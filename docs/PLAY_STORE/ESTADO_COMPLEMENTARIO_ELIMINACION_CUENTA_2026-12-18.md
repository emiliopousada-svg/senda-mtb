# Estado complementario de eliminación de cuenta y página externa

**Fecha:** 18 de diciembre de 2026  
**Base de código inspeccionada:** `main`, commit `9817fe46ae05ffc2ab90bce9cff4e4336c67889f`  
**Alcance:** revisión estática del flujo de eliminación, del endpoint PocketBase y del despliegue de la página externa. No se ejecutó ningún borrado real ni se modificó el servidor.

## 1. Página externa

Se ha fusionado en el repositorio `emiliopousada-svg/senda-mtb-web` el PR #1, commit `8bb6da0c42d7221b23f5d151de9adbd872950997`, sobre la rama `design/landing-page-preview` (la rama contiene `CNAME` con `www.senda-mtb.es`).

La página `eliminar-cuenta.html` ofrece un formulario de autoservicio que:
- solicita correo, contraseña actual y confirmación explícita;
- autentica contra el PocketBase de SENDA MTB en `https://mtbpro.ddns.net`;
- envía `POST /api/mtb/account/delete`, el mismo endpoint usado por la aplicación;
- no guarda la contraseña y limpia el campo al terminar;
- informa del bloqueo actual cuando la cuenta todavía es propietaria de grupos;
- advierte que los datos exclusivamente locales del teléfono no se eliminan desde la web.

El footer de la web enlaza a la página.

**Despliegue:** GitHub Actions terminó correctamente el workflow de GitHub Pages para el commit de merge `8bb6da0c42d7221b23f5d151de9adbd872950997` (run `50403709018`, conclusión `success`). Esto acredita que el despliegue de Pages terminó, pero no sustituye la comprobación HTTP/TLS del dominio personalizado: las herramientas disponibles no pudieron abrir la URL pública. Confirmar desde navegador externo antes de declarar verificado el acceso público.

**CORS:** PocketBase documenta que permite todos los orígenes por defecto salvo que se configure `--origins`; el formulario usa `credentials: omit` y necesita que el preflight permita `Content-Type` y `Authorization`. Esto hace viable el modelo según el comportamiento por defecto, pero no demuestra la configuración real de producción ni que Nginx preserve los encabezados. Comprobar `OPTIONS` desde el origen publicado y ambas llamadas desde navegador. No se ha enviado ninguna solicitud destructiva. Referencia: documentación oficial de PocketBase, https://pocketbase.io/docs/js-routing/.

## 2. Endpoint de borrado y grupos

En `pb_hooks/account.pb.js`, `POST /api/mtb/account/delete`:
- exige autenticación y contraseña actual;
- limita los intentos fallidos mediante `mtb_community_write_quota_events` (5 intentos por 15 minutos);
- ejecuta la operación dentro de una transacción;
- devuelve HTTP 409 si la cuenta es propietaria de algún grupo;
- elimina explícitamente `live_locations` propias y las membresías `mtb_group_members`;
- elimina el registro `users`, confiando en las relaciones `cascadeDelete` de PocketBase para las colecciones dependientes.

El HTTP 409 no es un callejón sin salida en el cliente actual: `pb_hooks/groups.pb.js` implementa `POST /api/mtb/groups/transfer` y `POST /api/mtb/groups/delete`. El propietario puede transferir la administración a otro miembro o eliminar el grupo desde la aplicación y después volver a solicitar el borrado de cuenta. La página externa informa de ese requisito.

**Límite:** no se ha probado ahora una cascada completa en una instancia PocketBase real. Sigue pendiente verificar las relaciones especiales, referencias compartidas (incluido `reviewedBy`) y el efecto sobre duelos compartidos, archivos físicos y migraciones realmente aplicadas.

## 3. Datos locales

En `main` existe `app/account-deletion-cleanup.js`, que organiza la limpieza local tras la confirmación del servidor. Incluye grabación GPS/borrador, IndexedDB, garaje, preferencias/contactos, avatar, estado del grupo, localidad, última posición GPS, zonas privadas y datos de sensores BLE.

La implementación está en el código versionado, pero la página externa no puede borrar almacenamiento del móvil: esto se advierte expresamente. La limpieza local debe completarse desde la app o los ajustes del dispositivo. Sigue pendiente una prueba E2E física en Android que cubra servicio GPS nativo, cola pendiente, borrador, SecureStorage, BLE y posterior uso de la instalación por otra cuenta.

## 4. Backups, logs y retención

**NO VERIFICABLE — no publicar plazos inventados.**

El repositorio no define la retención de copias del NAS, snapshots, backups externos ni logs de PocketBase, Nginx, Docker o sistema operativo. El despliegue conocido conserva el volumen de datos de PocketBase en `/volume2/docker/mtbpro/pocketbase/pb_data`; recrear el contenedor no equivale a purgar ese volumen. No hay evidencia suficiente para indicar cuánto tiempo sobreviven datos borrados en copias o logs.

Pendiente de confirmar con la configuración operativa del NAS:
- tareas programadas de copia, destino y rotación;
- snapshots/versionado del volumen;
- política de retención de logs Docker, PocketBase, Nginx y sistema;
- si existe una restauración de backup que reintroduzca cuentas ya eliminadas y cómo se evita;
- eliminación o expiración de datos en proveedores externos, si los hubiera.

Hasta obtener esa evidencia, la página y la política de privacidad no deben prometer un plazo concreto de purga de backups o logs.

## 5. Criterios de cierre

- [ ] GitHub Pages workflow del commit de merge finaliza correctamente.
- [ ] `https://www.senda-mtb.es/eliminar-cuenta.html` responde HTTP 200 y TLS válido desde fuera de la red.
- [ ] El enlace del footer funciona en escritorio y móvil.
- [ ] Preflight CORS desde el origen real permite POST y encabezados requeridos.
- [ ] Login web de una cuenta QA no destructiva funciona; el formulario nunca registra ni conserva contraseña.
- [ ] Prueba destructiva en staging con una nueva cuenta sintética, una sola vez, comprueba el borrado completo; no reutilizar la QA ya eliminada el 18-12.
- [ ] Cuenta propietaria de grupo: comprobar transferencia, borrado del grupo y posterior borrado de cuenta.
- [ ] Prueba Android física de limpieza local y cambio a otra cuenta.
- [ ] Operador documenta retención real de backups y logs.
- [ ] Política de privacidad describe datos, destinatarios, conservación y excepciones conforme a la operación real.

## Conclusión

El formulario externo ya está integrado en la rama configurada para GitHub Pages y conectado al endpoint real de borrado. El workflow de publicación estaba en curso al redactar este documento. No se considera cumplido el requisito de Google Play hasta comprobar el sitio publicado, CORS y el procedimiento completo en una cuenta de prueba nueva. Backups/logs y limpieza E2E siguen abiertos.
