# Auditoría de datos para política de privacidad y Data Safety

**Fecha:** 17 de diciembre de 2026
**Versión auditada:** `0.2.142`
**Rama:** `main`
**Commit auditado:** `b0883d8`
**Tipo de revisión:** inspección de código y documentación versionada. Esta auditoría no modifica código ni confirma el estado real de PocketBase, Play Console, hosting, backups, SMTP ni proveedores externos.

> Fotografía histórica de `0.2.142`. No representa una auditoría completa de `0.2.150`; usar el plan fechado 2026-12-20 como índice de pendientes actuales y volver a contrastar cada dato antes de declarar Data Safety.

## Alcance y criterio

Esta auditoría identifica los datos que el repositorio recoge, procesa, envía, publica o conserva. Una afirmación marcada como **CONFIRMADO** significa que existe evidencia directa en código, migraciones, hooks o configuración versionada. **POR CONFIRMAR** significa que el repositorio no demuestra el despliegue, la configuración activa, la retención operativa o el comportamiento real.

No se atribuyen a Google Play, PocketBase o a proveedores externos garantías que no estén probadas en el código o en una comprobación de producción realizada.

## Resumen ejecutivo

SENDA MTB trata datos de cuenta, ubicación GPS, recorridos, estadísticas deportivas, imágenes, preferencias, contactos de emergencia, contenido comunitario e identificadores de sensores BLE.

- **Servidor principal declarado:** `https://mtbpro.ddns.net`, configurado en [app/config.js](../../app/config.js).
- **API confirmada en el cliente:** PocketBase, mediante `cloudApi()` en [app/cloud-api.js](../../app/cloud-api.js).
- **Datos que pueden salir del dispositivo:** cuenta/perfil, rutas privadas, preferencias, garaje, avatar/foto de bici, POI, ubicación viva de grupo, actividad comunitaria y solicitudes de navegación/elevación.
- **Datos que pueden enviarse a servicios externos desde el dispositivo:** proveedores de teselas de mapas; IDEE/IGN para elevación; enlaces explícitos a WhatsApp/Google Maps y, según configuración de PocketBase, un servicio de correo o Valhalla privado.
- **Datos locales:** las rutas completas, borradores GPS, fotos de rutas, avatares, preferencias, cachés de mapas, sensores registrados y contactos pueden estar en almacenamiento local aunque no exista una cuenta.
- **Retención:** solo hay plazos confirmados en el código para la ubicación viva (`5 minutos` en el cron) y para la cola local de ubicación viva (`2 minutos`); las demás retenciones no están fijadas de forma comprobable.

## 1. Registro, cuenta y perfil

### Datos observados

| Dato | Confirmado | Uso en el código | Evidencia |
|---|---|---|---|
| Correo electrónico | Sí | Registro, inicio de sesión, OTP, verificación, recuperación y identificación de cuenta | [app/cloud.js](../../app/cloud.js), [app/cloud-api.js](../../app/cloud-api.js) |
| Contraseña | Sí | Se usa para autenticar o confirmar borrado; no se debe tratar como dato almacenado por el cliente | PocketBase recibe contraseña en los endpoints de autenticación y borrado: [app/cloud.js](../../app/cloud.js), [app/account-deletion-web.js](../../app/account-deletion-web.js) |
| UID/ID de usuario | Sí | Relaciona rutas, preferencias, garaje, grupos y ubicación | `users` y relaciones de [pb_migrations/1794835000_create_mtb_app_collections.js](../../pb_migrations/1794835000_create_mtb_app_collections.js) |
| Apodo/nombre público | Sí | Comunidad, comentarios, rankings, grupos y ubicación viva | `nickname`, `createdBy` y `alias` en [pb_migrations/1794830184_add_private_user_profile_fields.js](../../pb_migrations/1794830184_add_private_user_profile_fields.js) y hooks comunitarios |
| Edad, peso y altura | Sí | Perfil deportivo y cálculo/presentación de estadísticas | Campos `age`, `weightKg` y `heightCm` en [pb_migrations/1794830184_add_private_user_profile_fields.js](../../pb_migrations/1794830184_add_private_user_profile_fields.js) y [pb_migrations/1794836003_add_user_height.js](../../pb_migrations/1794836003_add_user_height.js) |
| Localidad habitual | Sí | Perfil privado/sincronizado; el código declara que no se publica automáticamente | [app/profile.js](../../app/profile.js); campo `homeLocation` usado contra el registro `users` |
| Categorías MTB/nivel | Sí | Perfil competitivo y clasificación opcional de grupos | `bikeCategory` y `skillLevel` documentados en [POCKETBASE.md](../../POCKETBASE.md) |
| Código de grupo activo | Sí | Seleccionar y autorizar acceso a un grupo | Campo en usuarios/grupos: [pb_migrations/1794835000_create_mtb_app_collections.js](../../pb_migrations/1794835000_create_mtb_app_collections.js) |
| Estado de verificación y sesión | Sí | OTP, acceso a comunidad y renovación de sesión | [app/cloud.js](../../app/cloud.js) |

### Finalidades

- Crear y autenticar la cuenta.
- Sincronizar perfil, preferencias, rutas y garaje.
- Mostrar identidad de miembro en grupos y comunidad.
- Verificar escritura comunitaria.
- Recuperar y eliminar la cuenta.

### Conservación

- La cuenta y sus registros permanecen hasta su eliminación o por la configuración de retención del servidor.
- El token de autenticación web se guarda en `sessionStorage`; en Android usa SecureStorage.
- No está definido en el repositorio un plazo de conservación de perfil, correo, apodo o metadatos de cuenta.
- PocketBase puede conservar logs, backups o registros operativos ajenos a las tablas; no se han comprobado ni puede asignárseles plazo desde el código.

### Confirmado frente a pendiente

- **Confirmado:** campos y endpoints del perfil, reglas de propietario y sincronización.
- **POR CONFIRMAR:** servidor desplegado, migraciones aplicadas, correo de respaldo, retención real, backups y borrado de logs.

## 2. GPS, ubicación en directo y actividades

### GPS grabado

Cada punto grabado puede contener latitud, longitud, altitud, tiempo, precisión/estado del servicio, velocidad, pulso, cadencia y potencia. El modelo local está documentado en [app/storage.js](../../app/storage.js); la adquisición nativa está en [SendaLocationService.kt](../../android/app/src/main/java/com/emiliopousada/sendamtb/SendaLocationService.kt).

Campos y muestras relevantes:

- Coordenadas precisas y marcas de tiempo.
- Altitud y desnivel.
- Distancia, duración móvil, velocidad y media.
- Pulso, cadencia, potencia y muestras asociadas.
- Actividad MTB/senderismo, nombre, fecha, descripción local y bicicleta usada.

El almacenamiento local usa IndexedDB `mtb_camboya_pro_db`, con almacenes `routes`, `routePhotos`, `kv` y `avatars`, según [app/storage.js](../../app/storage.js).

### Ubicación en directo

La ubicación compartida incluye:

- ID propietario.
- Grupo activo.
- Apodo.
- Latitud, longitud y precisión.
- Fecha de creación y actualización.

Está implementada en la colección `live_locations` y en [pb_hooks/live_locations_author.pb.js](../../pb_hooks/live_locations_author.pb.js). Solo se activa de forma explícita durante una grabación y puede usar intervalos de `30` o `60` segundos, según [app/groups.js](../../app/groups.js) y [app/safety.js](../../app/safety.js).

**Retención confirmada en código:** un cron elimina registros vivos sin actualización durante más de cinco minutos ([pb_hooks/live_cleanup.pb.js](../../pb_hooks/live_cleanup.pb.js)). El móvil conserva como máximo durante dos minutos una ubicación pendiente para reintentos, según `LIVE_PENDING_TTL_MS` en [app/groups.js](../../app/groups.js). Salir del grupo o finalizar la actividad intenta eliminar el registro remoto.

**Por confirmar:** cron desplegado, frecuencia real de limpieza, procesos de base de datos que hagan copias de las posiciones o logs de red.

### Finalidades

- Mostrar ubicación y grabar la actividad.
- Calcular/mostrar estadísticas y perfiles de elevación.
- Navegación y recálculo.
- Compartir ubicación temporal con miembros del mismo grupo.
- Mostrar SOS con coordenadas si el usuario decide abrir WhatsApp o Google Maps.

## 3. Rutas, recorridos y estadísticas sincronizadas

### Datos privados sincronizados

La colección `routes` contiene metadatos y un fichero JSON protegido con trazado de hasta `25 MB`, según [pb_migrations/1794835000_create_mtb_app_collections.js](../../pb_migrations/1794835000_create_mtb_app_collections.js).

Puede incluir:

- Nombre y tipo de actividad.
- Fecha de inicio.
- Tiempo en movimiento.
- Distancia y desnivel.
- Frecuencia cardíaca media.
- Track completo con puntos GPS y altitud.
- Datos de pulso/cadencia/potencia asociados a puntos o muestras.
- ID de bicicleta, descripción, POI locales y corrección de elevación.

La sincronización está implementada en [app/cloud-routes-sync.js](../../app/cloud-routes-sync.js). Las rutas no se consideran públicas solo por sincronizarse: las reglas de la colección están limitadas al propietario.

### Publicación comunitaria

Una publicación comunitaria puede contener:

- Título, provincia, localidad y descripción.
- Actividad, dificultad y métricas.
- Trazado simplificado y recortado.
- Límites geográficos mínimos/máximos.
- Fecha de realización.
- POI con coordenadas y fotos JPEG.
- Apodo del propietario.

El hook público recorta aproximadamente `150 m` al recibir el trazado y descarta POI cercanos a los extremos; el cliente aplica otras protecciones antes de publicar. Véanse [app/community-routes.js](../../app/community-routes.js) y [pb_hooks/community_routes.pb.js](../../pb_hooks/community_routes.pb.js).

**Consecuencia Data Safety:** una ruta publicada puede revelar recorridos, actividad, localidad/provincia y, si el usuario publica fotos/POI, coordenadas adicionales.

### Conservación

- No existe plazo general en el repositorio para rutas privadas o comunitarias.
- La sincronización local conserva rutas hasta que el usuario las borre o sean eliminadas por limpieza de cuenta.
- Las rutas públicas deben considerarse persistentes mientras no exista una acción de eliminación o de moderación definida en producción.
- Segmentos, marcas, comentarios, valoraciones y duelos tienen relaciones y registros propios; su retención no está fijada en el código.

**Por confirmar:** publicación/despublicación efectiva, eliminación de registros asociados, backups y retención tras borrar una cuenta.

## 4. Fotografías, avatares y contenido comunitario

### Avatar

- Avatar privado: JPEG, máximo `256 KB`, almacenamiento protegido.
- Avatar público opcional: copia JPEG pública solo tras consentimiento.
- Retirada de consentimiento elimina la copia pública según el hook versionado, no elimina imágenes descargadas por terceros.

Evidencia:

- [pb_migrations/1794830184_add_private_user_profile_fields.js](../../pb_migrations/1794830184_add_private_user_profile_fields.js)
- [pb_migrations/1794837006_add_public_avatar_opt_in.js](../../pb_migrations/1794837006_add_public_avatar_opt_in.js)
- [app/account-avatar.js](../../app/account-avatar.js)
- [pb_hooks/public_avatar_consent.pb.js](../../pb_hooks/public_avatar_consent.pb.js)

### Foto de bicicleta

- JPEG protegido máximo alrededor de `450 KB` en el servidor.
- Se guarda localmente como data URL y se sincroniza al usuario.

Evidencia: [pb_migrations/1794837002_add_private_bike_photo.js](../../pb_migrations/1794837002_add_private_bike_photo.js), [app/garage.js](../../app/garage.js).

### Fotos de ruta

- El cliente admite hasta cinco fotos.
- Las reduce y convierte a JPEG con máximo de `600 KB` por foto.
- Conserva coordenadas y texto del POI asociado si se publica.
- El servidor rechaza fotos con metadatos EXIF/XMP/IPTC/comentario cuando se aplica la validación actual.

Evidencia: [app/route-photos.js](../../app/route-photos.js), [pb_hooks/community_routes.pb.js](../../pb_hooks/community_routes.pb.js), [pb_hooks/jpeg_metadata_utils.js](../../pb_hooks/jpeg_metadata_utils.js).

**Por confirmar:** limpieza retroactiva de fotos publicadas antes de añadir la validación; retención de fotos privadas y públicas; eliminación de archivos asociados en el servidor.

### Comunidad

Pueden sincronizarse o publicarse:

- Comentarios y valoraciones.
- Apodos.
- Favoritos.
- Segmentos.
- Marcas/tiempos calculados desde rutas.
- Desafíos y duelos.
- Interacciones de grupos.
- Iconos de grupo.

Las colecciones y reglas están en [pb_migrations/1794835000_create_mtb_app_collections.js](../../pb_migrations/1794835000_create_mtb_app_collections.js) y los hooks `pb_hooks/community_*.pb.js`, `pb_hooks/groups.pb.js` y `pb_hooks/group_duels.pb.js`.

Los tiempos de segmentos y duelos se presentan como no verificados en varias rutas del código; no demostramos autenticidad del dispositivo ni del esfuerzo.

## 5. Guardian Mode, grupos y ubicación compartida

Datos:

- Nombre y teléfono de hasta cinco contactos de emergencia.
- Preferencia de intervalo de ubicación compartida.
- Grupo activo e invitaciones.
- Membresías.
- Nombre/apodo mostrado dentro del grupo.
- Posición precisa mientras está activa la compartición.

Los contactos se sincronizan en `mtb_user_preferences`; sin sesión pueden existir solo en local. Evidencia: [app/safety.js](../../app/safety.js), [app/cloud-preferences.js](../../app/cloud-preferences.js), [pb_migrations/1794829123_create_mtb_user_preferences.js](../../pb_migrations/1794829123_create_mtb_user_preferences.js).

Guardian Mode no detecta caídas ni garantiza rescate. SOS prepara un mensaje y el usuario decide enviarlo mediante una URL de WhatsApp o abrir Google Maps.

**Envío externo confirmado:** al seleccionar WhatsApp o abrir enlaces, el dispositivo comparte el teléfono del contacto y/o coordenadas con WhatsApp/Google Maps, según la acción elegida. La app no controla ni puede confirmar la política o retención de esas aplicaciones.

**Ubicación viva:** el usuario debe activar el envío en una salida y pertenece al grupo al que se publica.

## 6. Sensores Bluetooth

Datos observados:

- Identificador/ID BLE del sensor.
- Nombre visible del dispositivo.
- Estado de conexión.
- Pulsaciones por minuto.
- Cadencia.
- Velocidad del sensor.
- Potencia.
- Revoluciones y tiempos estándar CSC.

Almacenamiento:

- Registro de sensores en `mtb_pro_ble_sensors_v1`.
- Lecturas se incorporan a la ruta y sus muestras locales.
- Si una ruta se sincroniza, las muestras pueden ir al servidor dentro del track JSON.

Evidencia:

- [app/sensors.js](../../app/sensors.js)
- [src/ble.js](../../src/ble.js)
- [app/storage.js](../../app/storage.js)
- [app/recording.js](../../app/recording.js)

**Confirmado:** no se envían lecturas BLE a un servidor de terceros separado en el código revisado. Sí pueden sincronizarse como parte de una ruta a PocketBase.

**Por confirmar:** política de sensores/Wahoo específicos, almacenamiento que haga el sistema Android o el fabricante y si el dispositivo BLE conserva lecturas.

## 7. Datos exclusivos del dispositivo

Entre otros:

- Rutas marcadas como `localDataScope: 'device'`.
- Rutas sin propietario identificable.
- Borradores de grabación.
- Cachés de avatares y fotos.
- Fotografía de ruta.
- Zonas privadas de privacidad.
- Ajustes de mapa, panel y sonido.
- Objetivo semanal.
- Datos de garaje, bicicletas, mantenimientos y fotografías.
- Sensores BLE registrados.
- Contactos de emergencia locales sin cuenta.
- Colas de sincronización y borrado pendiente.
- Teselas IGN y cachés offline.
- Grafos, motor y POI offline.
- Estado de la sesión web y metadatos mínimos de cuenta.

Evidencia: [app/storage.js](../../app/storage.js), [app/garage.js](../../app/garage.js), [app/cloud-preferences.js](../../app/cloud-preferences.js), [app/offline-maps.js](../../app/offline-maps.js), [app/offline-route-graphs.js](../../app/offline-route-graphs.js), [app/account-avatar.js](../../app/account-avatar.js).

No existe cifrado a nivel de aplicación confirmado para estas bases/cachés locales. Android puede aplicar mecanismos del sistema, pero no se ha comprobado ni documentado por el repositorio.

## 8. Datos enviados a PocketBase

| Categoría | Ejemplos | Endpoints/colecciones principales | Evidencia |
|---|---|---|---|
| Registro/login | correo, contraseña, OTP | `/api/collections/users/records`, auth-password, OTP, refresh | [app/cloud.js](../../app/cloud.js) |
| Perfil | apodo, peso, altura, edad, localidad, avatar, bicicleta | `/api/collections/users/records/{id}`, `/api/files/users/...` | [app/profile.js](../../app/profile.js), [app/account-avatar.js](../../app/account-avatar.js), [app/garage.js](../../app/garage.js) |
| Preferencias | opciones de mapa, métricas, vigilancia, contactos | `mtb_user_preferences` | [app/cloud-preferences.js](../../app/cloud-preferences.js) |
| Rutas privadas | metadatos, track JSON, muestras BLE | `routes` | [app/cloud-routes-sync.js](../../app/cloud-routes-sync.js) |
| Garaje | bicicletas, mantenimiento, kilometraje, foto | `mtb_garages`, usuario `bikePhoto` | [app/garage.js](../../app/garage.js), [pb_hooks/garage.pb.js](../../pb_hooks/garage.pb.js) |
| Ubicación viva | latitud, longitud, precisión, apodo y grupo | `live_locations`, `/api/mtb/groups/live` | [app/groups.js](../../app/groups.js), [pb_hooks/live_locations_author.pb.js](../../pb_hooks/live_locations_author.pb.js) |
| Comunidad | trazado publicado, POI/fotos, comentarios, valoraciones, favoritos | `community_routes` y colecciones sociales | [app/community-routes.js](../../app/community-routes.js), [pb_hooks/community_routes.pb.js](../../pb_hooks/community_routes.pb.js) |
| Rankings/segmentos/duelos | actividad sincronizada, tiempos, apodo e IDs | `mtb_group_ranking_entries`, colecciones comunitarias | Hooks `community_performance.pb.js`, `groups.pb.js`, `group_duels.pb.js` |
| Navegación | trazado, origen/destino o puntos de reincorporación | `/api/mtb/navigation/*`, `/api/mtb/elevation/height` | [pb_hooks/navigation.pb.js](../../pb_hooks/navigation.pb.js), [pb_hooks/elevation-height.pb.js](../../pb_hooks/elevation-height.pb.js) |
| Eliminación | contraseña de confirmación | `/api/mtb/account/delete` | [app/cloud.js](../../app/cloud.js), [pb_hooks/account.pb.js](../../pb_hooks/account.pb.js) |

## 9. Servicios externos

### PocketBase propio

Es el backend declarado, no un proveedor externo de terceros identificable en esta documentación. Recibe los datos descritos arriba.

### Mapas y teselas

La app puede solicitar teselas a:

- OpenTopoMap.
- CyclOSM.
- OpenStreetMap.
- Esri Satellite.
- IGN.

Las URLs están en [app/offline-maps.js](../../app/offline-maps.js) y [app/dashboard.js](../../app/dashboard.js).

Las solicitudes normalmente incluyen IP, zona/teselas visibles y parámetros HTTP del navegador/app. No hay evidencia de que la aplicación adjunte el UID o el correo a las peticiones de teselas; sí puede enviarse la ubicación visible o la zona consultada por IP/viewport.

### Elevación IDEE/IGN

[app/elevation-correction.js](../../app/elevation-correction.js) usa `https://servicios.idee.es/wcs-inspire/mdt` para muestrear altitudes a lo largo del recorrido.

**Datos enviados:** coordenadas muestreadas del trazado, dentro de la cobertura y límites definidos por el código.

**Por confirmar:** logs, retención y políticas del proveedor.

### Valhalla

PocketBase puede reenviar rutas o puntos a una instancia privada definida en `VALHALLA_URL`:

- Indicaciones giro a giro.
- Recálculo de desvíos.
- Corrección de elevación.

Evidencia: [pb_hooks/navigation.pb.js](../../pb_hooks/navigation.pb.js), [pb_hooks/navigation-recalculate.pb.js](../../pb_hooks/navigation-recalculate.pb.js), [pb_hooks/elevation-height.pb.js](../../pb_hooks/elevation-height.pb.js).

**Por confirmar:** ubicación exacta del Valhalla desplegado, operador, logs y retención.

### WhatsApp y Google Maps

Solo por acción del usuario:

- WhatsApp recibe número de contacto y mensaje con ubicación si se abre el enlace.
- Google Maps recibe coordenadas en el enlace de consulta.

Evidencia: [app/safety.js](../../app/safety.js).

### Correo, OTP y recuperación

PocketBase solicita el envío de correo para OTP y restablecimiento. El repositorio menciona SMTP/Brevo en [POCKETBASE.md](../../POCKETBASE.md), pero no confirma qué proveedor está configurado ni su retención.

**Por confirmar:** proveedor SMTP real, remitente, plantilla, destinatarios/logs y retención.

## 10. Finalidades del tratamiento

| Finalidad | Datos utilizados | Evidencia |
|---|---|---|
| Crear, autenticar y recuperar cuentas | correo, contraseña, OTP, token, sesión | [app/cloud.js](../../app/cloud.js) |
| Registrar actividad deportiva | GPS, altitud, tiempo, velocidad, métricas | [app/recording.js](../../app/recording.js), [app/statistics-engine.js](../../app/statistics-engine.js) |
| Sincronizar dispositivo/cuenta | rutas, perfil, preferencias, garaje y avatares | [app/cloud-routes-sync.js](../../app/cloud-routes-sync.js), [app/cloud-preferences.js](../../app/cloud-preferences.js) |
| Navegar y calcular rutas | posición, trazado, punto destino/reincorporación | [app/navigation.js](../../app/navigation.js), hooks Valhalla |
| Mejorar perfiles de elevación | coordenadas muestreadas | [app/elevation-correction.js](../../app/elevation-correction.js) |
| Guardian Mode y SOS | ubicación viva, contactos y mensaje manual | [app/safety.js](../../app/safety.js), [app/groups.js](../../app/groups.js) |
| Comunidad | trazado, fotos, POI, apodo y valoraciones | [app/community-routes.js](../../app/community-routes.js), hooks comunitarios |
| Sensores deportivos | pulso, cadencia, potencia y velocidad | [app/sensors.js](../../app/sensors.js) |
| Garaje y mantenimiento | bicicletas, servicios, km, foto | [app/garage.js](../../app/garage.js) |
| Mapas offline | teselas/área visible solicitada | [app/offline-maps.js](../../app/offline-maps.js) |
| Seguridad y moderación | verificación, cuotas, intentos y registros de administración | Hooks PocketBase y migraciones |

## 11. Conservación y eliminación

| Categoría | Conservación confirmada | Pendiente |
|---|---|---|
| Ubicación viva | Se elimina en el servidor después de `>5 minutos` sin actualización mediante cron | Confirmar cron desplegado y borrado de backups/logs |
| Pendiente local de ubicación viva | TTL local `2 minutos` | Confirmar limpieza tras reinicio/cierre |
| Sesión web | `sessionStorage` por pestaña | Duración exacta del token depende de PocketBase; migración documenta 12 horas para tokens nuevos |
| Token Android | SecureStorage del sistema, migrado desde localStorage | Política de almacenamiento y borrado del sistema operativo |
| Rutas privadas | Hasta borrado manual/sincronización/eliminación de cuenta | Plazo de servidor, backups, logs |
| Rutas comunitarias | No existe plazo definido | Publicación/despublicación y borrado real |
| Fotos/avatares | No existe plazo definido | Retención de archivos y copias de terceros |
| Perfil/preferencias | Hasta borrado/modificación manual o eliminación | Retención de backups/logs |
| Garaje | Hasta borrado/modificación o eliminación | Retención remota/local |
| Sensores registrados | Hasta retirar el dispositivo o borrar datos locales | Datos del sistema Android/proveedor BLE |
| GPS local | Hasta borrado manual/desinstalación/eliminación de cuenta vinculada | Política de caché del sistema |
| Quotas/moderación | Algunos eventos de cuota duran solo ventanas temporales en SQL; no hay un plazo global comprobado | Confirmar limpieza completa y backups |

No se puede declarar en Data Safety un período de conservación específico si no existe una comprobación del servidor o una política operativa publicada.

## 12. Cifrado en tránsito y almacenamiento

### Confirmado

- Producción usa servidor HTTPS declarado.
- `cloudApi()` rechaza HTTP, excepto localhost HTTP permitido solo en entorno de desarrollo.
- Android declara `usesCleartextTraffic="false"`.
- Android declara `allowBackup="false"`.
- El token Android se guarda con SecureStorage.
- La sesión web mantiene el token en `sessionStorage`, no en `localStorage`; migra tokens heredados y elimina claves persistentes.
- Las solicitudes privadas usan `cache: 'no-store'` y rechazan redirecciones.
- Los archivos privados pueden tener campos protegidos y reglas de propietario.

### No confirmado

- Versión TLS exacta del servidor.
- Cifrado en reposo de PocketBase, base SQLite, archivos, discos del NAS, snapshots o backups.
- Cifrado local de IndexedDB/localStorage/archivos públicos.
- Cifrado de Valhalla, correo externo o proveedores de mapas.
- Política de cifrado de Play App Signing/artefactos y de Google Play no revisada.

## 13. Procedimiento real de eliminación de cuenta

### Desde la app

1. El usuario abre Perfil y solicita eliminar cuenta.
2. La app muestra confirmación y exige contraseña actual.
3. Solicita `/api/mtb/account/delete`.
4. Después de la respuesta del servidor, limpia datos locales asociados:
   - garaje y fotografías de bici;
   - preferencias y contactos de seguridad;
   - rutas locales vinculadas y fotos;
   - avatar local;
   - estado de grupo y ubicación pendiente;
   - token/sesión local.

Evidencia: [app/cloud.js](../../app/cloud.js), [app/account-deletion-web.js](../../app/account-deletion-web.js).

### Desde el servidor

El hook requiere autenticación y contraseña:

- Máximo cinco intentos en quince minutos.
- Rechaza la eliminación si el usuario administra algún grupo.
- Elimina ubicaciones vivas propiedad del usuario.
- Elimina membresías propiedad del usuario.
- Elimina el registro `users` dentro de una transacción.
- El código indica que PocketBase puede eliminar registros relacionados por claves en cascada.

Evidencia: [pb_hooks/account.pb.js](../../pb_hooks/account.pb.js).

### Por confirmar antes de declarar eliminación completa

- Hook desplegado en producción.
- Migraciones desplegadas y cascada real aplicada.
- Eliminación de rutas comunitarias e interacciones asociadas.
- Eliminación de duelos, cuotas, logs, favoritos, comentarios y registros que no tengan relación cascada.
- Eliminación de archivos asociados.
- Retención de backups.
- Publicación y funcionamiento de la página web de eliminación.
- Comprobación con una cuenta de prueba que no tenga un grupo propio.

Las pruebas actuales de cliente/hook sirven para la lógica, no demuestran el servidor desplegado.

## 14. Datos que pueden permanecer

### Confirmado como conservación local

- Rutas marcadas exclusivamente como `localDataScope: 'device'`.
- Rutas sin propietario de cuenta identificable.
- Datos no vinculados a la identidad servidor/UID usados por la cuenta eliminada.
- Los contactos de seguridad no sincronizados se eliminan en el flujo completo mediante `safetyClearDeletedAccountData()`; si esa limpieza falla, quedan como residuo pendiente de reintento.
- Cachés o archivos locales que fallen al limpiarse; la app informa el error y no afirma un borrado completo.

### Posibles datos remotos o residuales

- Rutas públicas y sus fotos/POI si la eliminación no las elimina en cascada ni existe una limpieza operativa separada.
- Comentarios, valoraciones, favoritos, marcas, duelos o alias si no están vinculados con cascada y no se eliminan por otro proceso.
- Eventos de cuotas que no sean relaciones al usuario.
- Backups y snapshots.
- Logs de PocketBase, proxy, Valhalla, correo, CDN, mapas o servidor.
- Archivos descargados por otras personas o servicios externos.
- Avatares públicos que terceros hayan descargado.

**No confirmar:** existe un procedimiento efectivo para purgar cada categoría anterior.

## Matriz Data Safety propuesta

Esta matriz es una redacción de trabajo, no una declaración aprobada.

| Categoría | Recogida en app | Compartida | Obligatoria/opcional | Finalidad |
|---|---|---|---|---|
| Datos personales | correo, apodo, edad, peso, altura, localidad | Cuenta PocketBase; apodo en comunidad/grupos | Registro obligatorio; perfil ampliado según usuario | Cuenta, seguridad y sincronización |
| Ubicación aproximada/precisa | GPS y ubicación viva | PocketBase; miembros del grupo mientras esté activo; terceros solo por acciones explícitas | Aproximada/precisa según función | Grabación, navegación y Guardian Mode |
| Actividad física | recorridos, distancia, altura, tiempo, pulso, potencia | PocketBase privado; contenido comunitario si el usuario publica | Usuario decide la sincronización/publicación | Estadísticas y comunidad |
| Fotos y vídeos | avatar, foto de bici y fotos de ruta | PocketBase según función; terceros pueden ver avatares/rutas públicas | Opcional | Perfil y contenido comunitario |
| Mensajes/contenido | comentarios, valoraciones y descripción | Usuarios autenticados según reglas comunitarias | Opcional | Interacción comunitaria |
| Información financiera | no se encontró en el repositorio una categoría de pago | No aplica | No aplica | No existe evidencia de cobros |
| Salud y fitness | edad, peso, altura, pulso, potencia, cadencia | PocketBase si se sincroniza/publica | Opcional | Rendimiento y estadísticas |
| IDs/dispositivos | UID, ID BLE, IDs de archivo/sesión | PocketBase para cuenta/rutas | Necesario para funciones | Autenticación y compatibilidad |
| Diagnóstico | logs locales/errores y estado de red | No se confirmó un SDK; el servidor puede registrar acceso | No confirmado | Resolución de errores |

Faltan confirmar en Play Console:

- Si se declara ubicación en segundo plano; el código no declara `ACCESS_BACKGROUND_LOCATION`, pero usa un foreground service de ubicación.
- Si los datos se cifran en tránsito y reposo.
- Si se comparte cada categoría con terceros.
- Retención efectiva y método de eliminación.
- Si el anuncio de salud/deporte corresponde a una declaración específica.

## Archivos clave revisados

- [app/config.js](../../app/config.js)
- [app/cloud-api.js](../../app/cloud-api.js)
- [app/cloud.js](../../app/cloud.js)
- [app/profile.js](../../app/profile.js)
- [app/account-avatar.js](../../app/account-avatar.js)
- [app/cloud-preferences.js](../../app/cloud-preferences.js)
- [app/storage.js](../../app/storage.js)
- [app/cloud-routes-sync.js](../../app/cloud-routes-sync.js)
- [app/recording.js](../../app/recording.js)
- [app/groups.js](../../app/groups.js)
- [app/safety.js](../../app/safety.js)
- [app/sensors.js](../../app/sensors.js)
- [src/ble.js](../../src/ble.js)
- [app/community-routes.js](../../app/community-routes.js)
- [app/garage.js](../../app/garage.js)
- [app/elevation-correction.js](../../app/elevation-correction.js)
- [pb_hooks/account.pb.js](../../pb_hooks/account.pb.js)
- [pb_hooks/live_locations_author.pb.js](../../pb_hooks/live_locations_author.pb.js)
- [pb_hooks/live_cleanup.pb.js](../../pb_hooks/live_cleanup.pb.js)
- [pb_hooks/navigation.pb.js](../../pb_hooks/navigation.pb.js)
- [pb_hooks/elevation-height.pb.js](../../pb_hooks/elevation-height.pb.js)
- [pb_hooks/community_routes.pb.js](../../pb_hooks/community_routes.pb.js)
- [pb_hooks/groups.pb.js](../../pb_hooks/groups.pb.js)
- [android/app/src/main/AndroidManifest.xml](../../android/app/src/main/AndroidManifest.xml)
- [SECURITY.md](../../SECURITY.md)
- [SECURITY_AND_PRIVACY.md](../../SECURITY_AND_PRIVACY.md)
- [POCKETBASE.md](../../POCKETBASE.md)

## Pendientes reales antes de publicar

1. Obtener confirmación de PocketBase desplegado, migraciones, reglas de colección y hooks.
2. Confirmar la política de retención de perfil, rutas privadas, comunidad, archivos, logs y backups.
3. Confirmar el proveedor SMTP real y la entrega/retención de OTP y recuperación.
4. Confirmar qué instancia, operador y retención usa Valhalla.
5. Confirmar retención y cabeceras de Mapas, IGN e IDEE.
6. Ejecutar una cuenta de prueba de eliminación completa y revisar datos remotos/locales restantes.
7. Confirmar el borrado de rutas públicas, comentarios, valoraciones, duelos y archivos asociados.
8. Confirmar si los grupos administrados tienen un proceso alternativo de transferencia/eliminación.
9. Confirmar las declaraciones exactas de Data Safety a partir de tráfico real y de la configuración de producción.
10. Publicar una política de privacidad que reproduzca esta auditoría sin inventar plazos ni garantías.
