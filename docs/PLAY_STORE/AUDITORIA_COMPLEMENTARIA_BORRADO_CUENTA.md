# Auditoría complementaria del borrado de cuenta

**Fecha:** 17 de diciembre de 2026  
**Rama:** `main`  
**Commit de referencia:** `b0883d80926c029e49448878259ccfccda476306`  
**Tipo:** inspección estática de código, migraciones y documentación del repositorio.

## Alcance y límites

Se revisaron el flujo de borrado de cuenta, las limpiezas del cliente, la persistencia GPS nativa, las relaciones de PocketBase, los hooks de grupos y comunidad, las tablas SQL operativas y las pruebas existentes. No se modificó código, permisos, backend ni datos; no se contactó a PocketBase ni a producción o staging, no se ejecutaron pruebas y no se realizaron operaciones Git de escritura.

Este informe describe lo que define el código versionado. No confirma que todas las migraciones o tareas cron estén aplicadas en un servidor, ni demuestra la eliminación física de archivos, copias de seguridad o datos retenidos por proveedores. La prueba anterior de staging está documentada en [PRUEBA_REAL_BORRADO_CUENTA_STAGING.md](./PRUEBA_REAL_BORRADO_CUENTA_STAGING.md); no se repitió como parte de esta revisión.

Las secciones 1–5 describen el estado auditado en el commit de referencia. La implementación posterior en `fix/account-delete-local-cleanup`, sus validaciones y los pendientes actuales se detallan en la sección 6; el informe histórico no debe leerse como una descripción del código actual de esa rama.

### Estados

- **CORRECTO:** el código contempla el comportamiento indicado; no implica que se haya verificado en el servidor desplegado.
- **RIESGO:** hay una posible exposición, retención, bloqueo o dependencia que debe resolverse.
- **NO IMPLEMENTADO:** el flujo examinado no realiza la acción descrita.
- **NO VERIFICABLE:** el repositorio no permite confirmar el resultado operativo.

## Resumen ejecutivo

| Estado | Hallazgo |
|---|---|
| **RIESGO — alto** | El borrado no detiene la grabación GPS ni elimina el borrador local. El trazado y sus fragmentos pueden recuperarse desde la misma instalación después de borrar la cuenta, incluso con otra cuenta. |
| **NO IMPLEMENTADO** | La orquestación de borrado no llama a `clearDraft()`, `MtbNativeGps.stop()` ni `MtbNativeGps.discardSession()`. La limpieza de IndexedDB omite la clave `draft` y sus fragmentos. |
| **RIESGO** | Persisten claves locales de ubicación y datos personales no incluidos en las tareas de limpieza: última posición GPS, localidad del perfil, zonas privadas, contactos no sincronizados/configuración de seguridad y registro de sensores BLE. |
| **CORRECTO, condicionado a las migraciones aplicadas** | El servidor borra explícitamente ubicaciones vivas y membresías, bloquea el borrado mientras la cuenta sea propietaria de grupos y elimina el usuario dentro de una transacción. Las relaciones declaradas con `cascadeDelete` cubren la mayoría de los registros dependientes. |
| **NO IMPLEMENTADO** | No se encontró un flujo de anonimización de contenido comunitario. El código define su eliminación por cascada junto con comentarios, valoraciones, favoritos, segmentos y esfuerzos relacionados. |
| **NO VERIFICABLE** | No hay en el repositorio una política operativa de retención/purga de copias de seguridad, logs del servidor, almacenamiento físico o colecciones de autenticación adicionales. |

## 1. Limpieza local Android

### 1.1 Orquestación del cliente

`deleteCloudAccount()` envía primero `POST /api/mtb/account/delete` con la contraseña y, si el servidor responde correctamente, ejecuta las limpiezas locales de garaje, preferencias/contactos, datos de IndexedDB, avatar y estado de grupo. Después llama a `Cloud.clearSession()`. Cada tarea se captura por separado: los errores se muestran al usuario, pero el flujo continúa y cierra la sesión. La operación también trata algunos helpers ausentes como éxito (`Promise.resolve()`).

**Estado: RIESGO.** Si una limpieza falla, la cuenta del servidor ya está borrada y la sesión local se elimina igualmente; el flujo no deja un mecanismo de reintento local claramente asociado a la cuenta. Si falta un helper por un problema de empaquetado/integración, puede saltarse sin registrarse como error.

Evidencia: [app/cloud.js](../../app/cloud.js), `deleteCloudAccount()` y `Cloud.clearSession()`.

### 1.2 Rutas, borradores y fotos locales

`DB.deleteAccountData(server, uid)` borra rutas de IndexedDB cuando coincide la identidad de propietario y no tienen `localDataScope === 'device'`. Borra también las fotos de ruta asociadas a esas rutas. Conserva expresamente rutas exclusivas del dispositivo o sin propietario identificable, tal como advierte el diálogo de borrado. Limpia claves enumeradas de sincronización, borrados pendientes, ubicación viva y caché del garaje.

**CORRECTO, con alcance limitado.** La eliminación local de rutas/fotos vinculadas se basa en los metadatos de propietario disponibles; las rutas de dispositivo se conservan intencionadamente y seguirán accesibles desde esa instalación.

**RIESGO — alto / NO IMPLEMENTADO.** La misma función abre el store `kv`, pero no elimina `draft` ni las claves `draft:points:*`, `draft:pois:*` o `draft:sensor-samples:*`. `recording.js` guarda en ese borrador puntos GPS, actividad, estadísticas, identidad del propietario y el identificador de sesión nativa. `maybeRestoreDraft()` no compara `accountOwnerIdentity` con la cuenta actual: si encuentra el borrador, ofrece recuperarlo. Por tanto, las coordenadas del titular eliminado pueden seguir en IndexedDB y resultar visibles/recuperables por quien use después la misma instalación.

`clearDraft()` sí elimina los fragmentos de IndexedDB y, si conoce el identificador de sesión nativa, llama a `discardSession()`. Sin embargo, no aparece en la lista de tareas de `deleteCloudAccount()`.

Evidencia: [app/storage.js](../../app/storage.js), `DB.deleteAccountData()` y `kvClearDraft()`; [app/recording.js](../../app/recording.js), `saveDraft()`, `clearDraft()` y `maybeRestoreDraft()`; [tests/storage-upgrade.test.js](../../tests/storage-upgrade.test.js).

### 1.3 Servicio y base de datos GPS nativos

Android persiste sesiones y eventos en `senda_location.db`, mediante `SQLiteOpenHelper`. La tabla `events` contiene latitud, longitud, altitud, precisión, velocidad, rumbo y fecha/hora. El plugin proporciona operaciones `stop`, `acknowledgeEvents` y `discardSession`. La cola se elimina al confirmarse (`acknowledge`) o descartarse una sesión; `discardSession` rechaza la eliminación si la sesión sigue activa.

**RIESGO — alto.** El flujo de borrado de cuenta no invoca esas operaciones. Tampoco comprueba `isRecording` ni para el servicio GPS. Si la cuenta se elimina durante una actividad, el servicio puede seguir activo y la base nativa puede conservar posiciones pendientes; la limpieza de la sesión de PocketBase no equivale a detener el servicio del dispositivo.

**NO VERIFICABLE.** El código usa SQLite de Android sin una capa de cifrado de aplicación visible en este almacenamiento. No se inspeccionó un dispositivo ni su protección a nivel de sistema de archivos. `allowBackup="false"` en [AndroidManifest.xml](../../android/app/src/main/AndroidManifest.xml) limita Android Auto Backup; no acredita el borrado de la base ni afecta a copias del servidor.

Evidencia: [SendaLocationStore.kt](../../android/app/src/main/java/com/emiliopousada/sendamtb/SendaLocationStore.kt), [SendaLocationPlugin.kt](../../android/app/src/main/java/com/emiliopousada/sendamtb/SendaLocationPlugin.kt), [SendaLocationService.kt](../../android/app/src/main/java/com/emiliopousada/sendamtb/SendaLocationService.kt) y [app/recording.js](../../app/recording.js).

### 1.4 Otras claves locales que sobreviven

| Dato persistido | Evidencia y comportamiento observado en código | Estado |
|---|---|---|
| Última posición GPS, coordenadas | `gps.js` escribe `mtb_pro_last_pos` en `localStorage`; `map.js` la lee para centrar el mapa. No está en las tareas de borrado. | **RIESGO** |
| Localidad habitual del perfil y valores pendientes | `profile.js` usa `mtb_pro_profile_location`, `mtb_pro_profile_location_owner` y claves por UID para datos guardados/pendientes. La rutina de borrado no las elimina; `profileRender()` lee la localidad global incluso sin sesión. | **RIESGO** |
| Zonas privadas, coordenadas | `community-private-zones-v1` almacena latitud/longitud localmente para proteger publicaciones. No está ligada a la identidad de cuenta ni se elimina al borrar. | **RIESGO** |
| Contactos de seguridad no sincronizados | `clearDeletedAccountPreferences()` conserva en `mtb_pro_safety_contacts` contactos marcados como no sincronizados. Esa decisión mantiene datos en el dispositivo y pueden quedar disponibles tras el borrado. | **RIESGO** |
| Teléfono principal/configuración de seguridad | `safetySetContacts()` corrige el teléfono principal en memoria y guarda la lista de contactos, pero no escribe `mtb_pro_safety_settings`; la clave de ajustes no forma parte de la limpieza enumerada. Puede persistir el teléfono previo. | **RIESGO** |
| Identificadores y nombres de sensores BLE | `sensors.js` conserva el registro `mtb_pro_ble_sensors_v1` y el identificador antiguo `mtb_pro_hr_device`. No se limpian en `deleteCloudAccount()`. | **RIESGO** |
| Rutas exclusivas del dispositivo | `DB.deleteAccountData()` y el diálogo de confirmación las excluyen intencionadamente. | **CORRECTO como retención explícita; riesgo de acceso en dispositivo compartido** |
| Token y sesión | `Cloud.clearSession()` elimina identidad de sesión en almacenamiento local y solicita borrar el token de SecureStorage Android; los errores de SecureStorage se propagan a la limpieza y se notifican. | **CORRECTO en código; resultado físico NO VERIFICABLE** |
| Garaje, avatar, perfil deportivo | Hay funciones específicas para borrar cachés/fotos del garaje y avatar de la cuenta; los datos deportivos locales y `statsHeartRateMax` también tienen limpieza. | **CORRECTO en código; resultado físico NO VERIFICABLE** |

### Clasificación previa de datos locales para la corrección

Se conserva el criterio de no borrar por inferencia datos sin propietario probado. El propietario ha indicado que las rutas `localDataScope === 'device'` y las rutas sin propietario identificable deben conservarse siempre, y que también deben conservarse estadísticas históricas y preferencias generales exclusivamente locales. Se aplican estas reglas:

| Claves/datos | Vínculo observado | Decisión |
|---|---|---|
| Rutas y fotografías de ruta con `localDataScope === 'device'` o sin identidad de propietario | Ámbito dispositivo o propietario desconocido | **Conservar siempre**, sin excepción. |
| Rutas y fotografías con identidad de cuenta coincidente | Cuenta PocketBase concreta | Eliminar con los datos de esa cuenta. |
| Borrador y fragmentos `draft:*` con la identidad que se elimina, o sin identidad atribuible | Datos GPS temporales de grabación; no son rutas guardadas expresamente excluidas | Eliminar junto con la sesión GPS y su cola. Antes de borrar el servidor, bloquear si el borrador pertenece a otra identidad. |
| `mtb_pro_stats_weight`, `mtb_pro_stats_age`, `mtb_pro_stats_height_cm` y `statsHeartRateMax` | Perfil estadístico local sin clave de propietario; los tres primeros se guardan en localStorage y el último puede usar SecureStorage | Conservar; la implementación no demuestra que estén vinculados a la cuenta eliminada. |
| Estadísticas históricas de actividades | Se derivan de rutas locales; la propiedad se decide por los metadatos de cada ruta | Conservar si la ruta es de dispositivo o carece de propietario; borrar solo con una ruta cuya identidad coincida. |
| `mtb_pro_stats_ftp` y preferencias de `mtb_user_preferences` | FTP se incluye en el objeto de preferencias sincronizado; `mtb_pro_preferences_owner` identifica el titular de la instantánea local | Si el marcador coincide con la cuenta eliminada, retirar la instantánea sincronizada y restablecer sus preferencias a valores predeterminados; si no coincide, conservar. No borrar otras claves estadísticas. |
| `mtb_pro_preferences_pending_<servidor>_<uid>` y entradas de outbox asociadas | Claves con servidor/UID explícitos | Eliminar solo para la identidad borrada. |
| `mtb_pro_route_sound`, `mtb_pro_map_style`, `mtb_pro_weekly_goal_km` y demás preferencias que forman parte de `mtb_user_preferences` | Su vínculo depende de `mtb_pro_preferences_owner`; sin ese marcador son preferencias locales no atribuibles | Conservar si no pertenecen a la identidad borrada; si pertenecen, restablecer solo el conjunto sincronizado. |
| `mtb_pro_profile_location_user_<uid>` y `mtb_pro_profile_location_pending_<uid>` | UID explícito, sin servidor | Eliminar las claves del UID borrado, según decisión del propietario. Existe una limitación: el mismo UID en otro servidor no se puede distinguir. |
| `mtb_pro_profile_location` | Valor global con `mtb_pro_profile_location_owner`; las versiones antiguas pueden no tener propietario | Eliminar si el propietario coincide o no está identificado (localidad personal citada en esta auditoría); conservar si pertenece a otro UID. La variante sin propietario es ambigua y se resuelve a favor de eliminar esta localidad, no de borrar datos generales o rutas. |
| `mtb_pro_last_pos` y `community-private-zones-v1` | Ubicación personal/zona privada sin propietario explícito, expresamente enumeradas en la auditoría | Eliminar, por decisión expresa del propietario; no se consideran estadísticas históricas ni una ruta guardada. |
| Contactos de emergencia, `mtb_pro_safety_settings` y claves offline/pendientes de contactos | Contienen teléfonos y/o el teléfono principal; se relacionan con Guardian/SOS, aunque el intervalo de seguimiento es una preferencia general dentro del mismo objeto | Eliminar contactos y teléfonos. Conservar el intervalo general de seguimiento al reescribir los ajustes sin el teléfono principal. |
| `mtb_pro_ble_sensors_v1` y `mtb_pro_hr_device` | Identificadores/nombres de dispositivos Bluetooth; no tienen UID, pero fueron enumerados expresamente | Desconectar los sensores y eliminar sus identificadores. |
| `mtb_pro_profile_setup_complete` y preferencias ajenas a las claves sincronizadas anteriores | Estado de instalación/configuración local, sin identidad de cuenta | Conservar. |

Las claves citadas usan `localStorage` o IndexedDB, no un almacén segregado por usuario Android. Una persona que use después otra cuenta en la misma instalación puede acceder a algunos restos mediante la app. Esto no implica acceso desde otro perfil de usuario independiente del sistema operativo Android.

## 2. Datos comunitarios

El hook de borrado valida la contraseña, aplica un límite a intentos fallidos y ejecuta la operación dentro de una transacción. Rechaza con `409` el borrado si la cuenta es propietaria de uno o más grupos. Si no hay ese bloqueo, elimina expresamente `live_locations` y `mtb_group_members` asociados y luego elimina el registro de `users`.

**CORRECTO en la lógica del hook; dependiente de migraciones y comportamiento PocketBase desplegados.** La mayoría del resto de las eliminaciones dependen de `cascadeDelete`, no de una lista manual en el hook.

### Relaciones declaradas

En [1794835000_create_mtb_app_collections.js](../../pb_migrations/1794835000_create_mtb_app_collections.js), las relaciones propietarias de `routes`, `map_pois`, `mtb_groups`, `mtb_group_members`, `live_locations`, `mtb_group_ranking_entries`, `community_routes`, `community_segments`, esfuerzos, favoritos, valoraciones y comentarios usan `cascadeDelete` (el helper lo establece como `true` por defecto). `mtb_user_preferences` y `mtb_garages` definen la relación propietaria en [1794829123_create_mtb_user_preferences.js](../../pb_migrations/1794829123_create_mtb_user_preferences.js) y [1796400000_create_mtb_garages.js](../../pb_migrations/1796400000_create_mtb_garages.js), respectivamente; ambas también declaran `cascadeDelete: true`.

Las tablas de `community_route_efforts` y `community_segment_efforts` relacionan la ruta privada de origen; [1794837004_add_verified_community_effort_fields.js](../../pb_migrations/1794837004_add_verified_community_effort_fields.js) configura `sourceRoute` con cascada. Favoritos, valoraciones, comentarios, segmentos y esfuerzos también referencian su contenido comunitario con cascada.

**Consecuencia: CORRECTO como eliminación asociada, NO IMPLEMENTADO como anonimización.** No se encontró un paso que sustituya el autor por una identidad anónima. Al borrar la cuenta, se elimina la ruta comunitaria cuya relación `owner` apunta al usuario y, por cascada, el contenido dependiente y sus interacciones. Los archivos adjuntos al registro también dejan de estar asociados a ese registro; la purga física del almacenamiento no se comprobó.

### Grupos, clasificaciones, retos y duelos

- La cuenta propietaria de un grupo no se puede borrar por este endpoint; debe resolver la propiedad del grupo antes. El hook no transfiere automáticamente la administración.
- Las membresías del usuario se eliminan explícitamente.
- Las entradas de ranking tienen relaciones con propietario, grupo y, si existe, ruta. Se configuran con cascada, de modo que se eliminan las entradas del usuario, grupo o ruta afectados.
- Los retos de grupo relacionan grupo y creador con cascada en [1794836000_create_group_challenges.js](../../pb_migrations/1794836000_create_group_challenges.js).
- Los duelos relacionan grupo, segmento, retador y oponente con cascada; sus intentos relacionan duelo, propietario y ruta de origen con cascada en [1796240301_create_group_duels.js](../../pb_migrations/1796240301_create_group_duels.js). Eliminar a una persona puede, por tanto, borrar un duelo compartido en el que participaba también otra persona; el código no lo anonimiza ni conserva como histórico.
- `mtb_group_ranking_entries.reviewedBy` se define con `cascadeDelete: false` y es opcional en [1796240300_add_group_ranking_review_fields.js](../../pb_migrations/1796240300_add_group_ranking_review_fields.js). No se encontró limpieza o anonimización explícita de esa referencia cuando se elimina a quien revisó la entrada. El efecto final debe verificarse con la versión real de PocketBase y el esquema aplicado.

**NO VERIFICABLE.** Las relaciones y triggers se leen en migraciones, pero esta auditoría no ejecutó la cascada ni comprobó qué versión se encuentra desplegada. La prueba de staging anterior no creó comunidad, grupos, comentarios, valoraciones, favoritos o duelos y, por tanto, no demuestra esos casos.

## 3. Backups, logs y tablas operativas

### Copias de seguridad

**NO VERIFICABLE.** No se encontró en `pb_hooks`, `pb_migrations` ni en la configuración versionada una política de backup, retención, rotación, restauración o purga de copias tras borrar una cuenta. El borrado de registros del PocketBase activo no modifica por sí mismo snapshots o copias externas. `allowBackup="false"` afecta al backup automático de Android, no a las copias del servidor.

La prueba anterior de staging documenta que el propietario generó una copia desde el panel, pero no se descargó, restauró ni inspeccionó su contenido o retención. No puede afirmarse que una cuenta eliminada haya desaparecido de backups.

### Tablas SQL de limitación

| Tabla | Campos/datos demostrados en código | Limpieza definida | Estado y límites |
|---|---|---|---|
| `mtb_community_write_quota_events` | `owner` (UID), `quota`, `created_at`; incluye intentos fallidos de contraseña del borrado. | Un trigger `AFTER DELETE ON users` borra eventos del UID. `community_quota_cleanup.pb.js` elimina filas de más de 24 horas cada 15 minutos; los triggers de cuota también purgan filas antiguas. | **CORRECTO en migración/código. NO VERIFICABLE en despliegue.** No hay retención global más allá de lo que ese trigger/código define; no se comprobó que la tarea cron corra. |
| `mtb_navigation_rate_limit_events` | `client_ip`, `timestamp_ms`, `work_units`, ID de petición; no contiene UID en el esquema. | El limitador purga eventos fuera de la ventana de 60 segundos en las peticiones; hay un cron cada cinco minutos que borra eventos de más de un minuto. | **RIESGO / CORRECTO en código.** La IP es dato potencialmente identificable y no se vincula directamente con el usuario en esta tabla. La duración real depende de que se ejecuten peticiones/crons; no se midió en servidor. |
| `mtb_auth_sessions`, `mtb_auth_rate_limits` | No aparecen definidos en las migraciones ni manipulados por los hooks versionados revisados. | No hay regla de limpieza versionada localizable. | **NO VERIFICABLE.** La prueba anterior registró que existían elementos con esos nombres en el panel de staging; esa observación no revela su esquema completo, relación, expiración ni comportamiento en producción. |

### Logs

- El hook de borrado registra únicamente el mensaje de error interno, normalizado y truncado a 200 caracteres; no se encontró una instrucción que escriba directamente la contraseña, el cuerpo de la petición o el UID en ese mensaje.
- Algunos hooks registran objetos de error sin una sanitización visible, por ejemplo `groupsHandleError()` en [groups_utils.js](../../pb_hooks/groups_utils.js) y la captura de errores de esfuerzos en [community_performance.pb.js](../../pb_hooks/community_performance.pb.js). El código no demuestra que esos objetos contengan datos personales, pero tampoco permite asegurar su redacción en los logs.
- El servicio GPS registra cambios de estado y errores; no se encontró logging deliberado de cada coordenada.
- No hay configuración versionada que permita conocer retención, acceso o contenido de los logs de PocketBase, proxy, NAS, sistema operativo, correo o proveedor de Valhalla.

**RIESGO / NO VERIFICABLE.** Revisar los mensajes/logs producidos en producción y staging, los logs de acceso de infraestructura y sus plazos de retención con el operador. No prometer borrado de logs sin esa comprobación.

## 4. Pruebas existentes revisadas (no ejecutadas)

No se ejecutaron pruebas por la restricción de inspección únicamente.

- [tests/account-delete-client.test.js](../../tests/account-delete-client.test.js) simula el servidor y comprueba que el cliente llama a sus helpers de limpieza; no crea una IndexedDB real ni verifica borrado del borrador o del servicio GPS nativo.
- [tests/storage-upgrade.test.js](../../tests/storage-upgrade.test.js) comprueba rutas/fotos con propietario, colas y cachés seleccionadas; el caso de `deleteAccountData()` no incluye `draft` ni fragmentos GPS.
- [tests/account-delete-hook.test.js](../../tests/account-delete-hook.test.js) prueba contraseña, cuota de intentos, bloqueo por propiedad de grupo y borrado explícito de membresías/ubicación viva usando un entorno simulado; no verifica las cascadas reales de PocketBase.
- [tests/recording-lifecycle.test.js](../../tests/recording-lifecycle.test.js) prueba `clearDraft()` y fallos de descarte nativo, pero no su integración con `deleteCloudAccount()`.
- La prueba real descrita en [PRUEBA_REAL_BORRADO_CUENTA_STAGING.md](./PRUEBA_REAL_BORRADO_CUENTA_STAGING.md) fue limitada a una cuenta sintética y no probó la limpieza local del dispositivo ni las relaciones comunitarias/grupos indicadas.

**Conclusión de cobertura: PARCIAL.** Las pruebas actuales sustentan piezas aisladas del flujo; no verifican que el borrado integral sea completo en un Android real ni ante un borrador/grabación activa.

## 5. Correcciones recomendadas (no implementadas)

1. **Prioridad alta — GPS y borradores.** Impedir o coordinar el borrado con una grabación activa. Detener el servicio nativo, descartar su cola y eliminar el borrador y todos sus fragmentos locales como parte del borrado; no enviar datos pendientes al servidor después de eliminar la cuenta. Evitar que un borrador de una identidad pueda recuperarse con otra.
2. **Prioridad alta — restos locales identificables.** Definir el ámbito de cuenta y la política de borrado para `mtb_pro_last_pos`, todas las claves de localidad por UID, contactos/configuración de seguridad, zonas privadas y sensores BLE. Diferenciar explícitamente los datos que el propietario desea conservar en el dispositivo y evitar mostrarlos a otra cuenta sin consentimiento.
3. **Prioridad alta — fallos de limpieza.** No tratar helpers ausentes como éxito y ofrecer una forma segura de reintentar limpieza local después de que el borrado remoto haya terminado. Mostrar con claridad qué datos locales no se pudieron eliminar.
4. **Servidor — relaciones.** Añadir una prueba de integración con PocketBase que cree y borre registros de todas las colecciones dependientes; decidir y documentar el tratamiento de `reviewedBy`, duelos compartidos y cualquier colección no versionada. Confirmar las migraciones desplegadas.
5. **Servidor — cuentas propietarias de grupos.** Documentar y verificar el camino disponible para transferir/eliminar los grupos antes de solicitar el borrado; el endpoint actual responde `409` y no completa esa operación.
6. **Operación — backups, logs y colecciones de autenticación.** Obtener del operador el esquema y retención reales de `mtb_auth_sessions`/`mtb_auth_rate_limits`, la política de logs/backups y el comportamiento de borrado/restauración. No afirmar purga de copias hasta comprobarla con el proceso operativo.
7. **Calidad — verificación física.** En un teléfono de prueba, verificar una grabación interrumpida, una sesión GPS nativa con cola pendiente, la eliminación de cuenta, el cierre del foreground service y el comportamiento de un segundo usuario en la misma instalación. No se realizaron estas pruebas en esta auditoría.

## Conclusión

El borrado del lado servidor está implementado con confirmación de contraseña, transacción, bloqueo de cuentas propietarias de grupos y relaciones de cascada declaradas para la mayoría de colecciones versionadas. Esto no basta para afirmar que el borrado completo esté resuelto: hay una deficiencia estática importante en el cliente, porque no se elimina ni se invalida el borrador GPS y no se detiene el servicio nativo; además, varias claves locales sensibles quedan fuera de las limpiezas actuales. La retención de datos en backups, logs e instalaciones reales de PocketBase sigue pendiente de comprobación externa.

## 6. Implementación posterior y estado actual

### Cambios realizados

La corrección se implementó en la rama independiente `fix/account-delete-local-cleanup`, basada en `b0883d80926c029e49448878259ccfccda476306`. `HEAD` continúa en ese commit; no se creó commit ni se hizo push o merge. No se accedió a PocketBase, staging ni producción.

**Comportamiento anterior:** la aplicación podía enviar el borrado remoto sin preparar la grabación GPS; no limpiaba `draft` ni sus fragmentos; helpers de limpieza ausentes podían pasar inadvertidos; si fallaba la limpieza posterior no había un reintento persistente seguro.

**Comportamiento nuevo implementado:**

- Antes de enviar la petición con contraseña, comprueba que la grabación/borrador no pertenece a otra identidad, pausa y detiene GPS sin drenar la cola, y conserva el borrador si el servidor rechaza la petición. Si no puede completar esta preparación, no solicita el borrado remoto.
- Tras confirmación del servidor, descarta la sesión GPS nativa y su cola, elimina el borrador y sus fragmentos GPS/POI/sensores, limpia datos locales atribuibles a esa identidad y cierra la sesión. Las rutas y fotos con ámbito `device` o propietario no identificable se conservan.
- Bloquea sincronización y peticiones cloud mientras el resultado del borrado es incierto o queda limpieza pendiente. Un marcador persistente permite reintentar; los fallos de helpers, IndexedDB y SecureStorage se notifican y no se presentan como limpieza correcta.
- Antes de enviar el borrado, espera a que terminen las peticiones cloud ya iniciadas; las que estaban esperando la renovación de sesión vuelven a comprobar el bloqueo antes de hacer `fetch`.
- Conserva estadísticas históricas de rutas preservadas y preferencias/estadísticas generales que no tienen vínculo probado con la cuenta. Elimina las preferencias sincronizadas solo si su marcador de propietario coincide con servidor y UID de la cuenta eliminada; mantiene preferencias de otra cuenta.
- Elimina los datos personales expresamente enumerados: última posición, zonas privadas, contactos y teléfono principal, registro BLE y localidad asociada. Conserva el intervalo general de seguimiento de Guardian al retirar el teléfono.

La localidad guardada en `mtb_pro_profile_location_user_<uid>` y `..._pending_<uid>` solo identifica el UID, no el servidor. Por decisión expresa del propietario, se elimina por UID; el código no puede excluir una coincidencia del mismo UID en otro servidor. Es una limitación residual documentada, no una prueba de que esos datos pertenezcan a varias cuentas.

### Resolución de los cinco hallazgos de la revisión independiente

Estos cambios complementan la implementación descrita arriba y son el estado actual inspeccionado en `fix/account-delete-local-cleanup`:

1. **Garaje — CORREGIDO.** La limpieza ya no omite IndexedDB cuando no está inicializada: intenta abrir/inicializar el almacenamiento y falla explícitamente si no puede verificarlo. Prueba: `account deletion fails closed when IndexedDB garage storage cannot be initialized`.
2. **Preferencias — CORREGIDO.** El marcador de propietario se conserva mientras se aplican los valores predeterminados y solo se retira al completar el restablecimiento. La prueba provoca un fallo parcial y confirma que el segundo intento termina la limpieza sin perder el marcador.
3. **Borradores sin propietario — POLÍTICA CONSERVADORA IMPLEMENTADA.** Una cuenta autenticada no recupera automáticamente un borrador legado sin propietario; se conserva y bloquea el inicio de una grabación nueva para evitar sobrescribirlo. El borrador puede recuperarse como dato del dispositivo al cerrar sesión. Los borradores explícitamente `device` se mantienen en ese ámbito. En borrado de cuenta, los borradores `device`, ajenos o sin propietario bloquean la operación antes de tocar GPS o enviar la petición remota.
4. **Varias pestañas — COORDINACIÓN IMPLEMENTADA.** Se escribe un marcador persistente `preparing` antes de preparar GPS. El bloqueo compartido impide iniciar nuevas peticiones cloud en otras pestañas; Web Locks usa exclusión compartida/exclusiva para que el borrado espere las peticiones cloud ya iniciadas. Antes del `fetch` remoto se vuelve a verificar el marcador/operación. Si Web Locks no está disponible, el borrado falla antes de enviar la petición. Al cerrar sesión, se compara servidor y UID con el marcador; una sesión distinta no se cierra.
5. **Cambio de `authGeneration` — CORREGIDO.** Si la identidad cambia mientras se espera a las solicitudes, el cliente no envía el borrado, retira solo su propio marcador y libera el bloqueo únicamente si no queda otro borrado persistente en curso.

El bloqueo se comparte por origen del navegador, por lo que también detiene temporalmente la sincronización de otra cuenta abierta en el mismo origen hasta que se resuelva el marcador. Es una decisión conservadora de aislamiento. La coordinación y las sesiones se probaron con dobles automatizados; no con varias pestañas de un dispositivo físico.

### Archivos modificados

- Orquestación, sesión y bloqueo de sincronización: `app/account-deletion-cleanup.js` (nuevo), `app/cloud.js`, `app/cloud-api.js`, `app/cloud-preferences.js`, `app/cloud-routes-sync.js`, `app/sync-outbox.js`.
- GPS, borrador y almacenamiento: `app/recording.js`, `app/gps.js`, `app/storage.js`.
- Datos asociados: `app/profile.js`, `app/community-routes.js`, `app/safety.js`, `app/sensors.js`.
- Integración de bundle e interfaz/reintento: `scripts/prepare-web.js`, `index.html`.
- Pruebas y documentación: `tests/account-delete-client.test.js`, `tests/account-deletion-cleanup.test.js` (nuevo), `tests/cloud-api-account-deletion.test.js` (nuevo), `tests/cloud-auth-sessions.test.js`, `tests/cloud-preferences.test.js`, `tests/garage-sync.test.js`, `tests/recording-lifecycle.test.js`, `tests/restricted-feature-access.test.js`, `tests/safety.test.js`, `tests/storage-upgrade.test.js` y este informe.

### Validación ejecutada

| Comando | Resultado |
|---|---|
| Pruebas focalizadas de borrado, API, grabación, garaje y preferencias | **184 aprobadas, 0 fallidas** en la última ejecución. Incluyen bloqueo inter-pestañas, espera de solicitudes, cancelación previa al envío, identidad de sesión, borradores protegidos, recuperación y reintento parcial. |
| `npm test` | **1279 aprobadas, 0 fallidas**. |
| `npm run test:browser` | **Correcto**: smoke test offline; inicialización sin errores de navegador. |
| `npm run build` | **Correcto**: preparación web y sincronización Capacitor Android. El proceso solo generó artefactos/configuración; no se conectó al servidor indicado por la configuración. |
| `.\gradlew.bat assembleDebug` desde `android\` | **BUILD SUCCESSFUL**; Gradle mostró avisos sobre `flatDir`. |
| `git diff --check` | **Correcto**, sin errores de whitespace. |

Las pruebas son automatizadas/simuladas: no prueban una instalación física, el comportamiento real de SQLite/servicios Android ni el borrado en un PocketBase desplegado.

### Estado de hallazgos y pendientes

| Área | Estado actual |
|---|---|
| GPS, sesión activa y cola nativa | **IMPLEMENTADO, SIN PRUEBA FÍSICA**. Pruebas automatizadas verifican grabación activa de la cuenta, cola pendiente y rechazo sin detener GPS de una grabación local/no atribuible. Falta comprobar servicio Android real. |
| Borrador y fragmentos | **IMPLEMENTADO, SIN PRUEBA FÍSICA**. Incluye la política conservadora de borradores sin propietario, bloqueo de sobrescritura, preservación `device`, fallos de limpieza y reintento; falta el ciclo en dispositivo. |
| Limpieza IndexedDB y conservación de rutas | **IMPLEMENTADO, SIN PRUEBA FÍSICA**. Garaje falla explícitamente si IndexedDB no puede verificarse; rutas `device` o sin propietario identificable y sus fotos se conservan. |
| Preferencias locales e históricas | **IMPLEMENTADO, SIN PRUEBA FÍSICA**. El marcador de propietario permanece durante un reset parcial; estadísticas generales no vinculadas se conservan. Las claves UID-only de localidad tienen la limitación descrita arriba. |
| Contactos, zona privada, última posición y sensores | **IMPLEMENTADO, SIN PRUEBA FÍSICA**. No se probó la desconexión de sensores BLE en hardware real. |
| Multi-pestaña y cambio de sesión | **IMPLEMENTADO, SIN PRUEBA FÍSICA**. Marcador compartido, Web Locks exclusivo para borrado, revalidación antes del fetch y cierre de sesión limitado a servidor/UID coincidentes. Falta probar en navegadores/dispositivos reales. |
| Limpieza tras respuesta incierta y SecureStorage | **IMPLEMENTADO, SIN PRUEBA FÍSICA**. Marcador y reintento se verificaron con dobles; no se simuló una pérdida física de proceso/red ni fallo real del plugin nativo. |
| Relaciones, cascadas y archivos en PocketBase | **PENDIENTE / NO VERIFICABLE**. No se cambió ni probó el servidor; hace falta verificar migraciones y cascadas en un entorno autorizado no productivo. |
| Cuenta propietaria de grupo, `reviewedBy`, duelos compartidos | **PENDIENTE**. La rama no modifica la política del servidor ni resuelve la transferencia de propiedad/análisis de relaciones compartidas. |
| Backups, logs y tablas operativas del servidor | **NO VERIFICABLE**. Debe confirmarlo el operador; no se establece una retención ni purga que el repositorio no demuestre. |
| Uso con otra cuenta en el mismo teléfono | **PENDIENTE DE PRUEBA FÍSICA**. Las pruebas unitarias verifican aislamiento de algunos datos, no el comportamiento completo de Android. |

No se ejecutó `test:pocketbase:staging`: esta implementación se limitó al cliente y no autorizaba operaciones con datos. No se debe afirmar que la eliminación remota, sus cascadas, los backups o la limpieza física del dispositivo están verificados. El borrado de cuenta exige Web Locks; si el navegador no ofrece esa API, el cliente no envía la solicitud remota.
