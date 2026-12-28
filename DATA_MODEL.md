# senda-mtb — Modelo de Datos (DATA_MODEL.md)

**Versión:** 1.2 · **Fecha:** 24 de noviembre de 2026 · **Última revisión:** 25 de diciembre de 2026 · aplicación `0.2.153` · **Referencia:** Documento Maestro del Proyecto senda-mtb

> Fotografía histórica del modelo contrastada inicialmente para `0.2.140`; revisada documentalmente el 25 de diciembre de 2026 contra la aplicación `0.2.153`. Contrastar el outbox y las migraciones con `app/storage.js`, `app/sync-outbox.js` y `pb_migrations/` antes de usar este documento como especificación vigente.

---

## 1. Estrategia General de Persistencia

La persistencia de **senda-mtb** se reparte entre IndexedDB, `localStorage` y PocketBase. La disponibilidad sin conexión depende de cada función y de los datos guardados localmente; no todas las entidades se almacenan en IndexedDB.

1. **Rutas y grabaciones locales:** Se guardan en IndexedDB, incluyendo puntos GPS y datos de actividad. Las fotos asociadas a POI se almacenan aparte para no cargar todos los blobs al leer rutas. Las rutas que el usuario acepta retirar tras desaparecer del servidor permanecen en `routes` durante 30 días y conservan sus fotos hasta restaurarse o caducar.
2. **Datos auxiliares y preferencias:** `kv` guarda borradores de grabación, cachés, marcadores de sincronización y la flota del garaje con sus copias y baselines por cuenta. Las preferencias pequeñas y algunos datos de perfil se guardan en `localStorage`.
3. **Sincronización:** Un outbox lógico único guarda en `kv` las operaciones pendientes por tipo y clave. Al cargar, el adaptador migra atómicamente IDs antiguos al formato compuesto por tipo/clave y asigna una identidad estable a cada operación. Cada reemplazo tiene un identificador de operación propio; las escrituras atómicas reconcilian entre pestañas operaciones y reintentos, priorizando la marca temporal frente a revisiones locales y usando la identidad observada como precondición al reemplazar. Antes de despachar cada handler, el adaptador comprueba que la misma operación siga almacenada y aplica su plazo de reintento vigente; además, cada ejecución toma una reserva atómica con vencimiento a cinco minutos, renovada cada 30 segundos, para evitar que dos pestañas ejecuten el mismo handler simultáneamente. Las confirmaciones y sustituciones dejan tombstones de identidad durante 30 días (máximo 1000) para impedir que instantáneas atrasadas resuciten trabajo ya consumido. Aplica prioridades, coalescencia, reintentos con backoff y persistencia del lote antes del drenaje; los fallos transitorios de almacenamiento también programan un nuevo intento. Los handlers solo retiran una entrada cuando confirman éxito explícito con `true`; si falta conexión, sesión o queda trabajo parcial, la entrada permanece pendiente. Los drenajes concurrentes se serializan por instancia y una operación nueva con la misma clave no se confunde con un handler anterior. Las ubicaciones pendientes y los trabajos de foto de bicicleta y avatar se identifican por servidor y UID; las cachés y datos pendientes de avatar también usan esa identidad. Las señales antiguas con propietario ambiguo se descartan y regeneran mediante eventos de cuenta/conexión. No es un object store independiente ni un registro genérico de mutaciones `CREATE`/`UPDATE`/`DELETE`: cada handler vuelve a leer el estado local actual y ejecuta la sincronización de su dominio.

---

## 2. Persistencia Local

Versión actual de esquema: **3**. La base `mtb_camboya_pro_db` crea estos cuatro object stores en `app/storage.js`:

### 2.1. ObjectStore: `routes`
Usa `id` como clave primaria y contiene registros de ruta. Las salidas grabadas se representan como rutas con `kind: 'recorded'`; las rutas importadas usan `kind: 'imported'`. El registro habitual incluye `name`, `startedAt`, `movingTimeSec`, `distanceKm`, `elevationGain` y `points`. Los puntos se almacenan como arrays con coordenadas y, cuando existen, altitud, tiempo, frecuencia cardíaca, velocidad, cadencia y potencia. La altitud puede faltar si el dispositivo no la proporciona o su lectura no es fiable; en ese caso el punto conserva `null`, no una elevación estimada. Los perfiles suavizan las lecturas GPS con una mediana de cinco muestras y usan distancia acumulada en el eje horizontal. Para dibujar, el gráfico de detalle une visualmente las muestras válidas dentro del mismo tramo GPS; ese enlace no añade ni persiste altitudes. El resumen de desnivel puede usar la corrección MDT05, que se muestra separada de la curva GPS. `trashedAt` identifica una ruta en la papelera; `remoteDeletionPending` evita que una ruta cuya revisión se pospuso vuelva a subirse automáticamente. Los campos varían según el tipo y el origen de la ruta; no hay un esquema TypeScript rígido en IndexedDB.

### 2.2. ObjectStore: `kv`
Almacén clave-valor auxiliar, sin `keyPath`. Se usa, entre otros casos, para conservar el borrador de grabación y sus bloques de puntos (`draft` y `draft:points:<índice>`), cachés locales, marcadores de sincronización pendientes como `pendingDeletes` y `pendingGroupRankingDeletes`, y el outbox lógico (`syncOutbox`). La ubicación pendiente del grupo se guarda bajo `pendingLiveLocation:<encodeURIComponent(JSON.stringify([servidor, UID]))>`; la clave global `pendingLiveLocation` es un formato heredado y se elimina al abrir la base. En grabaciones outdoor Android, el borrador conserva también el identificador de sesión GPS nativa y el último número de secuencia confirmado (`nativeGpsSessionId` y `nativeGpsLastSequence`); los bloques de puntos append-only permiten persistir el checkpoint antes de confirmar eventos en la cola SQLite. El outbox registra señales de trabajo por tipo/clave, no el contenido autoritativo de cada entidad.

### 2.3. ObjectStore: `routePhotos`
Usa `routeId` como clave primaria. Guarda los blobs de fotos de los POI asociados a una ruta como elementos `{ index, photo }`; los metadatos de los POI permanecen en el registro de `routes`. La migración de la versión 1 a la 2 mueve los blobs existentes desde los registros de ruta a este store. Las fotos se eliminan junto a la ruta cuando se purga la papelera al cumplir 30 días o cuando el usuario la elimina definitivamente.

`activities`, `map_pois`, `bikes`, `components`, `emergency_contacts` y `sync_queue` **no son object stores** de esta base. Las actividades grabadas están representadas en `routes`; los POI personales se gestionan mediante PocketBase; el garaje se serializa bajo claves `garage:fleet:*` de `kv`, sin object store propio. `syncOutbox` es una clave de `kv`, no un object store.

## 2.4. ObjectStore: `avatars`
Almacena cachés locales y avatares pendientes de subir, con claves compuestas por servidor y UID para que cuentas coincidentes en servidores distintos no compartan ni borren sus datos. En el arranque, la limpieza de compatibilidad elimina las claves anteriores sin servidor (`avatar-cache:<UID>` y `avatar-pending:<UID>`); conserva las claves compuestas actuales. La misma limpieza borra de `localStorage` las cachés, referencias remotas y copias pendientes de avatar sin identidad servidor/UID, además de la antigua ubicación pendiente global en `kv`. No cambia la versión del esquema de IndexedDB.

## 2.5. Otros datos locales

`localStorage` conserva preferencias y algunos datos de funcionalidad, por ejemplo:
* Garaje: `mtb_pro_garage` y `mtb_pro_garage_fleet_v1` son claves legacy de migración; la flota activa, hasta dos copias recientes por cuenta y los baselines de sync pasan a `kv` al abrir IndexedDB. Se conserva la clave ligera de propietario en `localStorage`. Las fotos y operaciones de foto pendientes permanecen allí, limitadas por tamaño y cantidad. Las copias de resolución de conflictos se limitan a una.
* Contactos de seguridad y estado de sincronización: `mtb_pro_safety_contacts` y `mtb_pro_safety_contacts_unsynced`. Las ediciones y eliminaciones sin sesión de contactos de una cuenta conocida se guardan en una instantánea identificada por servidor y UID para sincronizarlas únicamente al volver a esa cuenta.
* Cachés y pendientes de avatar tienen claves con identidad completa servidor/UID; al abrir IndexedDB se limpian sus claves legacy sin esa identidad.
* Preferencias de navegación y seguimiento, además de marcas temporales y cursores de sincronización.
* El adaptador temporal `app/state.js` expone el store ESM de `src/app-state.mjs` a los scripts legacy. El cockpit consume actualizaciones de ese store en lugar de observar mutaciones del DOM; otros consumidores de estado global siguen pendientes de migración.

El acceso a `localStorage` no está centralizado en `app/storage.js`; las preferencias y datos auxiliares restantes se leen y escriben desde los módulos que los usan.

## 2.6. Propiedad local de rutas y grabaciones

Las rutas nuevas se vinculan a una cuenta solo cuando la sesión está activa en la app. Si una grabación empieza mientras se restaura la sesión, se conserva localmente con `localDataScope: "device"`; no se asigna al UID en caché mientras la restauración está pendiente. Tras iniciar sesión, el usuario puede reclamar rutas sin propietario identificado desde la pantalla de rutas.

La reclamación asigna todas las rutas elegibles, incluidas las de la papelera, en una sola acción y requiere confirmación de que pertenecen a la cuenta actual. En dispositivos compartidos, debe cancelarse si no se puede confirmar la propiedad de todas. Las rutas con `accountOwnerIdentity`, `garageOwnerIdentity` o cualquier vínculo remoto (`remoteId`, `remoteOwnerId` o `remoteServer`) no se ofrecen para reclamar; los metadatos remotos incompletos también se preservan sin reasignarlos.

---

## 3. Almacenamiento Remoto (PocketBase: `https://mtbpro.ddns.net`)

Las colecciones de PocketBase gestionan usuarios, sincronización y vida social de la comunidad:

| Colección | Tipo | Regla de Acceso | Finalidad |
| :--- | :--- | :--- | :--- |
| `users` | Auth | Registro privado (`id = @request.auth.id`; el cliente no puede cambiar `groupCode`) | Cuenta y perfil del titular. Las altas nuevas verifican el correo mediante OTP de seis cifras antes de crear la sesión autenticada; avatar personal y foto de bici son campos separados. `bikePhoto` es JPEG, máximo 450 KiB, y está protegido para el propietario. |
| `mtb_user_preferences` | Base | Propietario autenticado (`owner = @request.auth.id`) | Preferencias JSON de la cuenta; un registro por propietario. |
| `mtb_garages` | Base | Sin acceso directo; hooks autenticados `/api/mtb/garage` | Bicicletas y mantenimientos privados, con revisión por cuenta para detectar conflictos. |
| `routes` | Base | Propietario (`owner = @request.auth.id`) | Copia de seguridad en la nube de rutas privadas. |
| `map_pois` | Base | Propietario (`owner = @request.auth.id`) | Sincronización de puntos de interés personales. |
| `live_locations` | Base | Miembros autorizados del mismo grupo | Ubicación efímera para seguimiento grupal; lecturas y escrituras requieren membresía vigente, y se purga automáticamente por `live_cleanup.pb.js`. |
| `mtb_groups` | Base | Gestionado vía hooks `/api/mtb/groups/*` | Grupos privados de ciclistas, miembros y roles. |
| `mtb_group_members` | Base | Gestionado vía hooks | Pertenencia y permisos de administración. |
| `mtb_group_ranking_entries` | Base | Gestionado vía hooks | Resultados de actividades y clasificación del grupo. |
| `mtb_group_challenges` | Base | Solo mediante hooks `/api/mtb/groups/*`; reglas directas deshabilitadas | Retos de grupo, métrica, objetivo y periodo. |
| `community_routes` | Base | Lectura pública; escritura autenticada | Rutas comunitarias con comunidad autónoma, POIs y fotos (con recorte de 150 m en extremos para privacidad). El campo remoto `province` se conserva por compatibilidad. |
| `community_route_favorites`, `community_route_ratings`, `community_route_comments` | Base | Lectura pública limitada a rutas publicadas; escritura autenticada propia | Favoritos, valoraciones y comentarios. |
| `community_segments` | Base | Lectura pública; escritura autenticada | Trazados de segmentos competitivos. |
| `community_route_efforts`, `community_segment_efforts` | Base | Lectura autenticada de trazados publicados; escrituras solo mediante hooks | Récord por persona y segmento. El servidor recalcula coincidencias desde una ruta grabada sincronizada; los esfuerzos de segmento quedan marcados como no verificados y se muestran así en rankings. El cliente no envía la pista al endpoint.
| `community_route_import_state` | Base | Sin acceso directo de cliente; uso interno del hook de importación | Firma y ruta de origen utilizadas para reconocer importaciones ya procesadas. |

---

## 4. Políticas de Retención y Privacidad

1. **Ubicaciones en Directo (`live_locations`):**
   * La transmisión exige activación para cada actividad, empieza desactivada y admite un único grupo destino; seleccionar otro grupo cambia también el grupo activo de la app. La frecuencia local es de 30 o 60 segundos y no reduce la precisión de las coordenadas.
   * Se eliminan tras más de 5 minutos sin actualizarse; el cron comprueba las posiciones cada minuto.
   * La finalización de la actividad o salida del grupo emite un `DELETE` inmediato.
   * El cron del hook `live_cleanup.pb.js` borra registros sin actualizar en más de 5 minutos.
2. **Protección de Domicilio:**
   * Al publicar una ruta comunitaria, el hook de PocketBase recorta automáticamente **150 metros** del inicio y del final del track para evitar revelar la dirección residencial del ciclista.
   * Se rechazan POIs situados a menos de 150 metros de los extremos.
3. **Limpieza de Metadatos EXIF:**
   * Las fotos de ruta adjuntas son re-codificadas en cliente en formato WebP/JPEG desprovistas de metadatos de cámara y localización para evitar fugas de privacidad.

