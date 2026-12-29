# SENDA MTB — Auditoría de eliminación de cuenta (staging)

**Fecha de ejecución:** 18-12-2026  
**Entorno probado:** staging — `https://sendatest.ddns.net`  
**Producción:** `https://mtbpro.ddns.net` (no se ejecutó ninguna eliminación ni prueba destructiva en producción)  
**Estado:** prueba E2E parcial satisfactoria; quedan verificaciones de alcance y documentación legal pendientes.

> Este informe registra lo que se ejecutó y observó. No debe interpretarse como certificación legal ni como prueba de que todas las colecciones, archivos, copias de seguridad o dispositivos quedan eliminados.

## 1. Objetivo

Verificar en staging el flujo de eliminación de una cuenta SENDA MTB, incluyendo la autenticación, la invalidación de credenciales/sesión y la eliminación o inaccesibilidad de los datos de prueba relacionados. Dejar constancia reproducible para futuras revisiones de Play Store y privacidad.

## 2. Preparación y entorno

- El endpoint de staging respondió correctamente: `GET /api/health` → **HTTP 200**.
- El host utilizado fue `sendatest.ddns.net`, servido mediante Nginx hacia PocketBase staging (contenedor `pocketbase-staging`, puerto interno publicado en el host como 8092).
- El contenedor staging utiliza estos volúmenes:
  - `/volume2/docker/pocketbase-staging/pb_data` → `/pb_data`
  - `/volume2/docker/pocketbase-staging/pb_hooks` → `/pb_hooks`
  - `/volume2/docker/pocketbase-staging/pb_migrations` → `/pb_migrations`
- Base de datos staging: `/volume2/docker/pocketbase-staging/pb_data/data.db`. PocketBase usa WAL; no copiar ni manipular en caliente el fichero SQLite aislado ni sus ficheros WAL/SHM.
- Se comprobó que la cuenta observadora era distinta de la cuenta QA que se iba a eliminar.
- El script requiere HTTPS, identifica explícitamente el entorno staging y bloquea el host de producción. La ejecución destructiva se habilita expresamente mediante `--account-deletion` o `PB_STAGING_RUN_ACCOUNT_DELETION=1`.

## 3. Ejecución realizada

Comando ejecutado en PowerShell desde la rama local `staging-account-deletion-audit`:

```powershell
node scripts/pocketbase-staging-smoke.js --account-deletion
```

El resultado del smoke fue satisfactorio. Se registraron estos pasos:

| Comprobación | Resultado |
|---|---|
| Health de staging | PASS — HTTP 200 |
| Autenticación de cuenta QA | PASS |
| Autenticación de cuenta observadora | PASS |
| Preparación de garaje | PASS — revisión 5 |
| Preparación de preferencias | PASS |
| Preparación de ruta y archivo GPX/track de prueba | PASS |
| Preparación de POI | PASS |
| Preparación de ruta comunitaria, comentario y valoración | PASS |
| Preparación de grupo y ubicación en vivo | OMITIDA — no había grupo dedicado de staging configurado |
| Solicitud de eliminación | PASS — `POST /api/mtb/account/delete` → HTTP 200, `{ ok: true }` |
| Re-login de la cuenta eliminada | PASS — denegado, HTTP 400 |
| Renovación del token | PASS — denegada, HTTP 401 |
| Acceso al garaje | PASS — denegado, HTTP 401 |
| Acceso al archivo de track | PASS — HTTP 404 |
| Segundo intento de borrado | PASS — rechazado limpiamente, HTTP 401 |
| Cascada de comunidad | PASS — rutas comunitarias, comentarios y valoraciones: 0 registros |

La salida final del script fue:

```text
PocketBase staging account deletion smoke OK
```

La cuenta QA eliminada tenía identificador `d98cxwag4bczmqz`. La cuenta observadora tenía identificador `u5sx0gmirtavp1b` y no se eliminó.

**Importante:** la cuenta QA eliminada ya no existe. No volver a ejecutar esta prueba con esa identidad ni repetir el flujo destructivo salvo que se cree y prepare una nueva cuenta QA específica.

## 4. Comprobación adicional en SQLite (solo lectura)

Se consultó `data.db` de staging en modo readonly para comprobar la ausencia de registros asociados al ID de la cuenta eliminada:

| Colección | Registros encontrados |
|---|---:|
| `mtb_garages` (campo `owner`) | 0 |
| `mtb_user_preferences` (campo `owner`) | 0 |
| `routes` (campos `owner` o `createdBy`) | 0 |
| `map_pois` (campos `owner` o `createdBy`) | 0 |
| `mtb_community_write_quota_events` (campo `owner`) | 0 |

También se ejecutó una búsqueda de archivos bajo `/volume2/docker/pocketbase-staging/pb_data/storage`; el usuario informó que no obtuvo resultados. Se conserva como observación, no como certificación exhaustiva del almacenamiento.

## 5. Qué queda demostrado y qué no

### Evidencia positiva obtenida

- El endpoint de eliminación funciona en el entorno staging para el escenario QA probado.
- La petición autenticada devuelve éxito.
- La cuenta eliminada no puede volver a autenticarse ni renovar el token.
- El garaje y el archivo de track preparados para la prueba dejan de ser accesibles.
- Las colecciones de comunidad preparadas para el caso de prueba quedan vacías para los registros creados.
- Las consultas SQLite adicionales no encontraron registros de esa identidad en las cinco colecciones indicadas.

### Límites de la prueba

La prueba **no** cubrió todos los datos o relaciones posibles. En particular:

- No se probó la eliminación de `mtb_group_members` ni `live_locations`, porque no se configuró un grupo dedicado de staging.
- No se verificaron de extremo a extremo todas las colecciones secundarias, relaciones y cascadas. Entre las relaciones pendientes de revisar están `mtb_group_ranking_entries.reviewedBy` (cascade false), `mtb_group_challenges.createdBy` (cascade true), duelos/intentos, segmentos comunitarios, esfuerzos y favoritos.
- No se inspeccionó el contenido ni la política de retención de `pb_data/backups`, logs, snapshots o copias externas.
- No se acreditó la purga de copias de seguridad ni un plazo concreto de borrado de backups.
- No se realizó una prueba E2E desde la aplicación Android instalada.
- No se validó que la página pública de eliminación de cuenta responda correctamente en Internet.
- No se verificó aquí el flujo especial de cuentas propietarias de grupos que puedan recibir HTTP 409 y deban transferir o eliminar el grupo antes de borrar la cuenta.
- La búsqueda en el directorio de storage se registra como observación, no como evidencia suficiente de que no existan copias o ficheros en otros destinos.

## 6. Comportamiento del endpoint y del cliente conocido en la revisión

La revisión del código realizada antes de esta prueba identificó:

- Endpoint: `POST /api/mtb/account/delete`.
- La identidad se obtiene de la sesión autenticada (`e.auth.id`), no de un ID de usuario aportado por el cliente.
- El flujo solicita la contraseña actual y aplica controles de frecuencia.
- La eliminación utiliza una transacción y se apoya en las relaciones/cascadas configuradas en PocketBase/SQLite.
- La operación puede bloquearse con HTTP 409 cuando la cuenta es propietaria de un grupo que requiere resolver esa propiedad antes de eliminar.
- El flujo del cliente incluye confirmación, contraseña, tratamiento de resultado incierto y limpieza local.

Estos puntos describen la revisión del código, pero no todos han sido validados individualmente por la prueba E2E descrita.

## 7. Documentación y obligaciones pendientes

Antes de considerar cerrado el apartado de privacidad/Play Store:

1. Publicar y comprobar por HTTPS la política de privacidad, con un enlace visible dentro de la aplicación.
2. Publicar y comprobar la página de eliminación de cuenta. La URL prevista/referenciada en la revisión es `https://mtbpro.ddns.net/delete-account.html`; **no se da por verificado que esté publicada ni que responda HTTP 200** hasta realizar una comprobación real.
3. Explicar claramente el proceso de eliminación y qué datos se borran, qué datos pueden conservarse temporalmente y por qué.
4. Definir y documentar los plazos reales de retención de backups, logs y datos sujetos a obligaciones legales o de seguridad. No publicar plazos inventados: deben corresponder a la configuración y operativa real.
5. Revisar todas las colecciones y relaciones de PocketBase, incluidos grupos, ubicaciones en vivo, comunidad y datos derivados.
6. Preparar un grupo de prueba aislado y repetir las pruebas de cascada de grupos/ubicaciones con identidades QA nuevas.
7. Probar desde Android el flujo completo, incluida la respuesta ante pérdida de conexión o resultado incierto.
8. Verificar el caso HTTP 409 y que el usuario entienda cómo resolver la propiedad de un grupo.
9. Repetir las pruebas únicamente con datos y cuentas QA desechables en staging; nunca con producción.

## 8. Estado de Git y alcance de esta documentación

- La ejecución se hizo desde la rama local `staging-account-deletion-audit`.
- En esa rama se añadieron/ajustaron el smoke test y sus pruebas automatizadas para permitir una ejecución destructiva explícita y protegida contra producción.
- A fecha de este informe, esa rama **no se había localizado publicada en GitHub**. Por tanto, este documento no afirma que el script ni sus tests estén integrados en `main`.
- Este cambio de documentación se publica separadamente desde `main` en la rama `docs/account-deletion-audit-2026-12-18`, para no mezclar ni integrar código de auditoría sin revisión.
- No se ha modificado ni desplegado producción.
- Los resultados de esta auditoría también se conservaron en el expediente de verificación backend de la Biblioteca de ChatGPT; este archivo añade el registro directamente al repositorio.

## 9. Criterio para futuras revisiones

Al retomar esta auditoría, empezar por este documento y actualizar cada punto con fecha, entorno, comando, resultado y evidencia. No repetir pruebas destructivas sobre cuentas ya eliminadas. Crear nuevas identidades QA aisladas para cualquier repetición y mantener producción fuera del alcance.

**Conclusión:** eliminación de cuenta satisfactoria para el escenario parcial ejecutado en staging. Auditoría global de todas las colecciones, retención de backups, publicación de páginas legales y validación Android: pendientes.
