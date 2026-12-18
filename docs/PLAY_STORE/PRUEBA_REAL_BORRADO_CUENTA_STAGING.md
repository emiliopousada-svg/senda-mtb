# Prueba real de borrado de cuenta en PocketBase STAGING

## Resultado y alcance

- **Fecha:** 2026-12-17
- **Servidor utilizado:** `http://192.168.1.222:8092`
- **Entorno:** el propietario confirmó que la infraestructura Docker del NAS identifica este host como el contenedor `pocketbase-staging`, con directorios separados para `pb_data`, `pb_hooks` y `pb_migrations`. También confirmó que producción usa otro contenedor en el puerto 8091. La comprobación de Docker la aportó el propietario; no se obtuvo acceso directo al NAS.
- **PocketBase observado en el panel:** v0.36.2; el título del panel muestra “Acme”, no una etiqueta STAGING.
- **Rama/commit local:** `main` / `b0883d80926c029e49448878259ccfccda476306`
- **Producción:** no contactada.
- **Código, hooks, migraciones y configuración:** no modificados.
- **Cuenta ficticia creada y borrada:** `qjnxst3zd9etgd5`
- **Contraseña:** omitida deliberadamente.
- **Commit, push o merge:** no realizados.

La API de salud del host permitido respondió HTTP 200. Las solicitudes se dirigieron
solo a ese host y se bloquearon las redirecciones.

## Copia de seguridad previa

En el panel de administración abierto en el host permitido se observó el archivo
`1234.zip`, de 747,89 KB. El panel mostraba copias automáticas habilitadas,
programación `0 0 * * *` en UTC y un máximo de tres copias automáticas.

El propietario confirmó que acababa de generar manualmente `1234.zip` en el panel
del puerto 8092. El panel no mostró una fecha/hora de creación del archivo, por lo
que la recencia se basa en esa confirmación y no en un timestamp inspeccionado.
No se descargó, restauró ni inspeccionó el contenido del backup.

## Inventario previo al borrado

Se creó una cuenta con correo sintético bajo el dominio reservado `.invalid`,
sin asignarle grupo ni administración de grupos. El perfil quedó sin verificar
(`verified: false`) y con `groupCode` vacío.

| Categoría / colección | Identificador | Evidencia previa |
|---|---|---|
| Cuenta `users` y perfil | `qjnxst3zd9etgd5` | Perfil con apodo sintético, edad, peso, altura y localidad ficticia; lectura autenticada HTTP 200. |
| Preferencias y contacto de emergencia (`mtb_user_preferences`) | `phql7ke60sg9z6p` | HTTP 200; incluye preferencias sintéticas y contacto ficticio. No se llamó ni envió mensaje al teléfono. |
| Ruta privada GPS (`routes`) | `wy1dafd7htur9az` | HTTP 200; archivo `track_test_qgzhfs9sml.json`, con dos coordenadas ficticias. |
| POI personal (`map_pois`) | `gmr395f863by8zs` | HTTP 200; punto de fuente ficticio, añadido como relación adicional de prueba. |
| Garaje (`mtb_garages`) | `wxo2kmmt2ebfz1k` | Visible en la tabla administrativa asociado a la cuenta; revisión 1 y bicicleta/entrada de mantenimiento ficticias. El endpoint de garaje devolvió HTTP 200. |
| Avatar privado | `avatar_test_dqw6klhkhr.jpg` | Carga de archivo sintético JPEG aceptada por HTTP 200. |
| Avatar público consentido | `public_avatar_test_aeembvqc7a.jpg` | Carga aceptada por HTTP 200; descarga pública antes del borrado: HTTP 200. |
| Foto de bicicleta | `bike_photo_test_wlxww7nbmx.jpg` | Carga de archivo sintético JPEG aceptada por HTTP 200. |

Las lecturas autenticadas previas del perfil, preferencias, ruta, POI y garaje
respondieron HTTP 200. No se utilizaron fotos personales ni datos de terceros.

## Ejecución del procedimiento de borrado

Se autenticó la cuenta ficticia y se envió su contraseña de confirmación al
endpoint utilizado por la aplicación: `POST /api/mtb/account/delete`, en el
servidor permitido. La respuesta fue **HTTP 200** con `{"ok":true}`.

No se llamó directamente a un borrado administrativo ni se limpiaron manualmente
los registros residuales.

## Verificaciones posteriores

### Registros creados por la prueba

| Registro | Resultado posterior |
|---|---|
| Cuenta/perfil `qjnxst3zd9etgd5` | GET autenticado: HTTP 404; filtro administrativo por ID: 0 resultados. |
| Preferencias `phql7ke60sg9z6p` | GET autenticado: HTTP 404; filtro por `owner`: 0 resultados. |
| Ruta privada `wy1dafd7htur9az` | GET autenticado: HTTP 404; filtro por `owner`: 0 resultados. |
| POI `gmr395f863by8zs` | GET autenticado: HTTP 404; filtro por `owner`: 0 resultados. |
| Garaje `wxo2kmmt2ebfz1k` | Filtro administrativo por `owner`: 0 resultados. |

### Archivos

Tras borrar la cuenta, las solicitudes a PocketBase para el avatar privado, el
avatar público, la foto de bicicleta y el archivo de trazado devolvieron HTTP 404.
El avatar público también había respondido HTTP 200 antes del borrado.

Esto confirma que los archivos ya no se sirven desde sus URLs de PocketBase.
No se tuvo acceso al directorio de almacenamiento del contenedor ni a snapshots
de backup, por lo que no se afirma que cada bloque físico haya sido purgado de
disco, snapshots o copias retenidas.

### Relaciones, comunidad y sesiones

Se consultó el panel PocketBase con filtros específicos por el ID de prueba.
Los resultados fueron cero para:

- `live_locations` (propietario).
- `mtb_auth_sessions` (propietario).
- `mtb_group_members` (usuario), `mtb_groups` (propietario), `mtb_group_ranking_entries`
  (propietario), `mtb_group_duels` (retador/oponente), `mtb_group_duel_attempts`
  (propietario) y `mtb_group_challenges` (creador).
- `community_routes`, `community_segments`, comentarios, valoraciones, favoritos,
  esfuerzos de ruta y esfuerzos de segmento (propietario).

Estos resultados son comprobaciones de ausencia posterior, **no pruebas de
cascada para esas categorías**, porque no se crearon registros de grupo,
ubicación compartida, comunidad, comentarios, valoraciones, favoritos o duelos.
La cuenta no estaba verificada y no pertenecía a un grupo; no se modificaron
grupos existentes ni se forzó la verificación para ampliar la prueba.

La colección `mtb_auth_rate_limits` solo expone un `bucketHash`, sin una relación
visible con el usuario; no es posible atribuir sus registros a esta cuenta. La
tabla SQL interna `mtb_community_write_quota_events` no está expuesta como
colección en el panel utilizado. No se realizaron publicaciones que generasen
eventos comunitarios.

## Clasificación final

| Estado | Hallazgo |
|---|---|
| **Eliminado correctamente** | Cuenta, perfil, preferencias/contacto, ruta privada, garaje, POI y sus archivos probados: registros ausentes en consultas posteriores y endpoints/URLs correspondientes devolvieron 404. |
| **Conservado legítimamente** | No se encontró ningún registro creado por esta prueba que debiera conservarse. |
| **Residuo que requiere limpieza** | No se identificaron residuos atribuibles a la cuenta en las colecciones comprobadas. No se inspeccionaron filesystem, snapshots, backups posteriores ni logs sin relación de propietario; no se puede descartar retención en ellos. |
| **No comprobable con las herramientas disponibles** | Limpieza física de archivos en disco/snapshots; contenido y política de retención de backups; logs y registros de autenticación no atribuibles por usuario; tabla SQL interna de cuotas; registros comunitarios/grupo/duelos que no se crearon; limpieza de datos locales del cliente. |

## Limitaciones

- La ejecución probó el endpoint de servidor con una cuenta autenticada y contraseña
  de confirmación; **no ejecutó la interfaz de la app ni su limpieza local**
  posterior a la respuesta del servidor.
- No hubo pruebas de correo, dispositivo móvil, GPS real, grupos, ubicación viva,
  publicación comunitaria, comentarios, valoraciones, favoritos o duelos.
- Las respuestas HTTP 404 demuestran que los recursos ya no se sirven en esas
  rutas; no demuestran purga de backups, almacenamiento físico o copias de terceros.
- El panel confirmó el listado del backup, mientras que su fecha reciente fue
  confirmada por el propietario; no se validó una restauración.

## Smoke automatizado repetible

El workflow manual `PocketBase staging smoke` ofrece dos modos alternativos:
el smoke habitual, o una prueba de borrado con una cuenta QA desechable. La
opción `run_account_deletion` está desactivada por defecto; al activarla, la
prueba crea datos sintéticos, llama a `POST /api/mtb/account/delete` y comprueba
la desaparición de la sesión, el archivo de ruta, los datos comunitarios y, si
se configura un grupo aislado cuyo nombre contiene `qa`, `test` o `staging`, la
membresía y ubicación en vivo. Este modo no ejecuta las comprobaciones OTP/reset
ni los flujos CRUD del smoke habitual.

Configura en el entorno de Actions `pocketbase-staging`:

- `PB_STAGING_DELETE_QA_EMAIL` y `PB_STAGING_DELETE_QA_PASSWORD`: credenciales
  de una cuenta verificada que se pueda borrar de forma permanente.
- La cuenta debe ser distinta de `PB_STAGING_SMOKE_EMAIL` y
  `PB_STAGING_SMOKE_MEMBER_EMAIL`. Su correo o apodo debe identificarla como
  `qa`, `test` o `staging`.
- Para comprobar la cascada comunitaria, configura también
  `PB_STAGING_SMOKE_EMAIL` y `PB_STAGING_SMOKE_PASSWORD` como cuenta observadora;
  sin ambas credenciales, esas comprobaciones quedan omitidas. Las comprobaciones
  de grupo y ubicación en vivo solo se ejecutan si esa cuenta tiene exactamente
  un grupo QA/test/staging activo que administra.
- Conserva `MTB_STAGING_SERVER` apuntando al servidor de staging confirmado; no
  actives la opción contra una URL de producción.

Una ejecución correcta elimina la cuenta QA y no se puede repetir con esas
mismas credenciales. Si la preparación falla antes de invocar el borrado, la
cuenta de prueba puede conservar algunos datos sintéticos; revisa el resultado y
limpia esa cuenta en staging antes de reintentar. El workflow imprime también
las comprobaciones de base de datos y almacenamiento que aún requieren acceso
manual al NAS; no afirma que la purga física de snapshots o copias esté probada.

## Conclusión para la política de privacidad y Data Safety

En este entorno STAGING, el endpoint de borrado aceptó la contraseña de
confirmación y, en esta cuenta sintética, se comprobó la desaparición de la cuenta,
preferencias, ruta privada, POI, garaje y URLs de archivos probadas.

La prueba **no permite afirmar que todo borrado de cuenta elimine todas las
categorías o copias**: no se probaron datos de comunidad, grupos, duelos,
ubicaciones compartidas, logs, backups ni el almacenamiento local de un
dispositivo. No se deben prometer plazos de retención ni eliminación de backups
sin confirmación operativa independiente.
