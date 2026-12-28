# senda-mtb — Seguridad y Privacidad (SECURITY_AND_PRIVACY.md)

**Versión del documento:** 1.0  
**Fecha de creación:** 16 de noviembre de 2026  
**Última revisión:** 25 de diciembre de 2026 · aplicación `0.2.153`
**Referencia:** Seguridad y privacidad de senda-mtb  

> Fotografía técnica contrastada inicialmente para `0.2.139`, revisada documentalmente el 25 de diciembre de 2026 contra `0.2.153`. No sustituye una política pública ni acredita configuración externa desplegada. Para el inventario Play Store vigente, consultar `docs/PLAY_STORE/PENDIENTES.md`; no se verificó Play Console ni el servidor de producción en esta revisión.

---

## 1. Principio Fundamental de Aislamiento

> [!IMPORTANT]
> **Aislamiento Total del Repositorio y Datos Originales:**
> El proyecto original `senda-mtb` permanece completamente intacto. No se comparten secretos, claves privadas, bases de datos, tokens de sesión, identificadores de aplicación, nombres de caché de Service Worker ni instancias de servidor entre ambas aplicaciones.

### Checklist de Aislamiento Técnico:
* **Identificador de Aplicación Android:** `com.emiliopousada.sendamtb` (frente a `com.emiliopousada.mtbcamboya`).
* **Base de Datos Local:** `mtb_camboya_pro_db` (IndexedDB versión 3 independiente).
* **Almacenamiento Local (LocalStorage):** Claves con prefijo exclusivo `mtb_pro_*`.
* **Caché PWA / Service Worker:** Nombre y espacio de nombres de caché independientes para evitar colisiones en navegadores que visiten ambos dominios.
* **Backend Cloud:** Instancia independiente de PocketBase en `https://mtbpro.ddns.net` con sus propias tablas y credenciales maestras.

---

## 2. Modelo de Permisos y Privilegios en el Dispositivo

La aplicación solicita únicamente los permisos estrictamente necesarios para su funcionamiento, siguiendo el principio de mínimo privilegio:

### 2.1. Android (`AndroidManifest.xml`)
* `ACCESS_FINE_LOCATION` y `ACCESS_COARSE_LOCATION`: Necesarios para la adquisición de coordenadas GPS de alta precisión en ruta.
* `FOREGROUND_SERVICE` y `FOREGROUND_SERVICE_LOCATION`: Permiten mantener la grabación de la ruta activa con la pantalla apagada o con la aplicación en segundo plano, informando al usuario mediante una notificación persistente.
* `BLUETOOTH_SCAN` (Android 12+ / API 31+) declara `neverForLocation`, y `BLUETOOTH_CONNECT` permite la comunicación con sensores BLE; el escaneo no se usa para posicionamiento.
* `WAKE_LOCK`: Evita la suspensión del procesador durante la grabación activa.
* `POST_NOTIFICATIONS`: Alertas de desvío de ruta, mantenimiento del garaje y avisos de Guardian Mode.
* `usesCleartextTraffic="false"`: Bloquea a nivel de sistema operativo cualquier conexión HTTP no cifrada.

---

## 3. Guardian Mode y Manejo de Ubicación en Directo

El modo de seguridad Guardian Mode introduce capacidades críticas de salvaguarda física para el ciclista solitario:

1. **Consentimiento Explícito:**
   * La compartición de ubicación en tiempo real requiere activación consciente al iniciar cada actividad y empieza desactivada.
   * Se puede elegir un único grupo entre las membresías de la cuenta. Si se elige otro grupo, la app también cambia el grupo activo; no se publica simultáneamente en varios grupos.
   * La interfaz indica claramente cuándo la posición se está transmitiendo. La frecuencia se puede elegir en este dispositivo: cada 30 o 60 segundos; se comparte la coordenada precisa, no una zona aproximada.
2. **Ciclo de Vida Efímero de las Coordenadas:**
   * Las posiciones transmitidas en vivo (`live_locations`) se eliminan al finalizar la salida o abandonar el grupo cuando hay conexión.
   * Los reintentos locales de posición se aíslan por servidor y UID; al borrar una cuenta solo se elimina su propio pendiente.
   * Al iniciar, se intenta eliminar la clave global de ubicación pendiente de versiones antiguas, que no identificaba servidor. Si falla la limpieza, pueden quedar datos locales legacy; las ubicaciones pendientes actuales se conservan aisladas por identidad.
   * La colección solo permite lectura directa al propietario. El endpoint de grupo verifica que el solicitante y cada propietario pertenecen exactamente al mismo grupo y limita las respuestas a posiciones actualizadas en los últimos dos minutos. Si el servidor no ofrece ese endpoint, el cliente falla de forma cerrada y no consulta la colección directamente.
   * La frecuencia de publicación no amplía la ventana de lectura: el endpoint oculta posiciones de más de dos minutos y la selección de 60 segundos sigue dentro de ese límite.
   * El backend ejecuta cada minuto el cron `live_cleanup.pb.js`, que purga registros sin actualizaciones durante más de cinco minutos.
3. **Descargo de Responsabilidad SOS:**
   * Los contactos de emergencia (nombre y teléfono) se guardan en las preferencias privadas de la cuenta (`mtb_user_preferences`, solo accesibles por su propietario) para no tener que volver a introducirlos en otro dispositivo. Sin sesión iniciada se guardan solo en el móvil; las ediciones y eliminaciones de contactos de una cuenta conocida quedan aisladas por servidor y UID y solo se sincronizan al volver a esa cuenta.
   * La aplicación advierte explícitamente que el mensaje SOS por WhatsApp depende de cobertura celular y batería suficiente en el terminal móvil. No sustituye un dispositivo de rescate satelital dedicado (ej. Garmin inReach / SPOT) en zonas remotas sin señal.

---

## 4. Protección de Datos Personales y Comunidad

1. **Privacidad del Domicilio (Trimming de Rutas Comunitarias):**
   * El hook de backend `community_routes.pb.js` recorta automáticamente **150 metros** del inicio y del final de cualquier trazado GPS publicado para evitar que se identifique la vivienda o punto habitual de salida del usuario.
   * Se descartan los POIs situados a menos de 150 metros de dichos extremos.
2. **Anonimización de Archivos Multimedia:**
   * Las fotos adjuntadas a rutas son re-procesadas en el cliente, eliminando metadatos EXIF sensibles (marcas de cámara, fecha exacta y coordenadas de disparo incrustadas).
3. **Perfiles de Usuario:**
   * El registro de perfil (`email`, edad, peso, `groupCode` y el avatar privado) está protegido por reglas de PocketBase que impiden el listado público o la lectura por terceros no autorizados. Un avatar solo se publica como `publicAvatar` tras marcar la casilla de consentimiento explícito; cualquier persona que conozca su URL podrá descargarlo, también fuera de los grupos. Al retirar el consentimiento, el servidor elimina la copia pública y conserva el avatar privado. No se pueden retirar copias que terceros ya hayan descargado.
   * Las cachés locales de avatar están aisladas por servidor y UID; borrar una cuenta no elimina el avatar local de otra cuenta con el mismo UID en un servidor distinto.
   * Al abrir el almacenamiento local, se intenta eliminar cachés y pendientes legacy de avatar sin servidor y UID. Si falla la limpieza, pueden quedar datos locales legacy; las claves actuales con identidad completa se conservan.
   * La foto de la bici del Garaje se almacena separada del avatar, como archivo JPEG protegido de `users.bikePhoto`; se recupera con un token temporal y solo el propietario puede acceder a ella.

---

## 5. Comunicaciones y Red

* Las conexiones al backend de PocketBase usan **HTTPS**. La versión TLS negociada y sus parámetros dependen de la configuración del servidor y no se certifican desde este repositorio.
* La función cliente `cloudApi()` implementa validación estricta de dominios, control de cabeceras, rechazo de redirecciones inesperadas y `cache: 'no-store'` para evitar que respuestas con datos privados queden registradas en cachés compartidas del navegador.
* Al seguir una ruta con conexión, la app envía al PocketBase propio una versión simplificada de sus coordenadas para solicitar indicaciones giro a giro; los hooks `navigation.pb.js` y `navigation-recalculate.pb.js` reenvían los datos de ruta o el tramo de reincorporación al Valhalla configurado en la red del servidor y no los guardan en colecciones. Los registros del servidor/proxy y la retención del servicio Valhalla dependen de la configuración del operador. El recálculo prioriza un grafo regional instalado; si no está disponible y hay conexión, envía la posición actual y el punto de reincorporación previsto al endpoint online. Sin conexión y sin un grafo que cubra ambos puntos, conserva la ruta original y avisa que no pudo recalcular. El worker de routing ejecuta WebAssembly: la CSP de `lib/worker.js` debe permitirlo con `script-src 'self' 'wasm-unsafe-eval'`, sin habilitar `eval` de JavaScript. El servidor de desarrollo ya aplica esta política al worker; el hosting de producción debe conservarla en la respuesta del recurso.
* Los endpoints públicos de indicaciones, recálculo, elevación y POI limitan conjuntamente a **20 solicitudes por IP cada 60 segundos**; las solicitudes a Valhalla también comparten un máximo de **120 unidades de trabajo cada 60 segundos**. El límite se aplica mediante transacciones en la base de datos de PocketBase, compartida entre sus runtimes, y necesita la migración `1797360000_share_navigation_rate_limits.js`. La tabla interna conserva temporalmente la IP de las solicitudes aceptadas; los eventos caducados se eliminan al procesar nuevas solicitudes y mediante una tarea programada cada cinco minutos. Si PocketBase está detrás de un proxy inverso, configura sus proxies de confianza para que `realIP()` identifique a cada cliente; conserva además límites de tráfico en el proxy/infraestructura para despliegues con bases de datos independientes.

## 6. Autenticación y Sesiones

* En web/PWA, el token bearer, el UID, los metadatos de cuenta (correo, apodo, grupo y estado de sincronización) y el servidor asociado se guardan en `sessionStorage` por pestaña; el token se envía en la cabecera `Authorization`. Las solicitudes autenticadas se rechazan si el destino no coincide con el servidor de esa sesión. Al cerrar la pestaña/sesión del navegador, estos datos dejan de persistir. Los valores heredados de `localStorage` se migran a la sesión de la pestaña y se eliminan del almacenamiento persistente. Cualquier JavaScript que se ejecute en el origen de la aplicación todavía puede leer el token durante esa sesión. La CSP reduce la superficie de inyección, pero no protege el token frente a un XSS efectivo ni frente a extensiones con acceso al sitio. Esta exposición no constituye por sí misma evidencia de un XSS explotable.
* En la aplicación nativa, el token se guarda mediante SecureStorage; los tokens heredados de `localStorage` se migran y se eliminan del almacenamiento web. El token sigue disponible en memoria mientras se ejecuta la aplicación.
* La migración `pb_migrations/1796240295_set_users_auth_token_duration.js` configura los tokens nuevos de `users` para durar 12 horas (el valor predeterminado de PocketBase es 5 días). Afecta tanto a PWA como a Android; los tokens ya emitidos conservan su expiración original. Despliega la migración en PocketBase para aplicar el límite. El cliente intenta renovar cinco minutos antes del vencimiento, comparte las renovaciones concurrentes y vuelve a comprobar el token antes de solicitudes autenticadas. Si se agota la sesión, debe iniciarse sesión de nuevo.
* El alta de cuentas nuevas usa OTP de seis cifras. La aplicación conserva el registro pendiente y no instala la sesión ni inicia sincronización hasta que PocketBase devuelve el usuario con `verified = true`. La configuración de OTP y SMTP del servidor se describe en `POCKETBASE.md`.
* El cierre de sesión normal es local al dispositivo: `logoutCloudAccount()` intenta detener la compartición del grupo como operación de mejor esfuerzo y después ejecuta `Cloud.clearSession()` en el dispositivo actual. No llama a `/api/mtb/account/logout`, no rota el `tokenKey` y no revoca las sesiones de otros dispositivos. Si falla la limpieza del almacenamiento seguro, muestra el error y no da por completado el cierre. Los datos de rutas, perfil y demás contenido guardado en PocketBase no se eliminan. La expiración ordinaria de los tokens y la eliminación de cuenta son procesos distintos.
* `sessionStorage` reduce la persistencia entre sesiones del navegador, pero no impide que JavaScript del mismo origen lea el token. Una cookie `HttpOnly; Secure; SameSite` con proxy compatible reduciría esa exposición, pero requiere soporte del backend y cambios en el flujo de autenticación.
* **SENDA-SEC-01 — mitigación parcial:** el token web ya no persiste en `localStorage`, aunque sigue accesible para JavaScript del origen durante la sesión. La duración de 12 horas y el almacenamiento temporal reducen la ventana de exposición, pero no eliminan el riesgo de robo por XSS; un BFF con cookie `HttpOnly` sigue siendo la mitigación futura. El CSP de producción excluye HTTP local y el build de desarrollo lo habilita únicamente para localhost/127.0.0.1.
* **Plan de remediación web:** antes de cambiar el cliente, desplegar un BFF/proxy en el mismo origen de la PWA que gestione la sesión y reenvíe las llamadas permitidas a PocketBase. El BFF debe mantener el bearer de PocketBase fuera del navegador y entregar una cookie de sesión opaca `Secure; HttpOnly; SameSite`, con `Path=/`, sin `Domain` y con expiración definida. Restringir los servidores de destino a una lista permitida para que el proxy no se convierta en un proxy abierto. Proteger escrituras con validación de `Origin`/Fetch Metadata y controles CSRF; no depender solo de `SameSite`.
* **Despliegue y verificación:** definir primero el host y la configuración del proxy, migrar la PWA a llamadas del mismo origen y conservar SecureStorage bearer en Android. Probar inicio, renovación, restauración tras recargar, cierre local, flags de cookie, rechazo CSRF y ausencia del token en `localStorage` y respuestas del navegador. La migración puede requerir volver a iniciar sesión y revocar sesiones bearer anteriores. Servir además la CSP como cabecera HTTP desde el hosting y revisar los sinks DOM; la CSP no sustituye al BFF ni a la corrección de un XSS.
* El repositorio versiona la duración de `users.authToken`; la expiración solo queda activa en servidores que hayan aplicado las migraciones. La validación de origen y los límites de intentos de contraseña siguen dependiendo de la configuración desplegada de PocketBase/proxy.
* La recuperación de contraseña usa los endpoints estándar `request-password-reset` y `confirm-password-reset` de PocketBase. La app muestra el mismo mensaje de solicitud para evitar revelar si una dirección está registrada y procesa el token del enlace desde el fragmento URL (`#password-reset=...`), que no se envía en solicitudes HTTP. Configura la plantilla de restablecimiento para enlazar a la app y verifica SMTP/URL pública en PocketBase; si no se entrega correo, el usuario no podrá completar el flujo.
* El perfil permite borrar la cuenta mediante un endpoint autenticado que vuelve a validar la contraseña y elimina el registro de usuario dentro de una transacción. PocketBase elimina en cascada los datos relacionados con ese usuario. Para no borrar datos compartidos de terceros, el endpoint rechaza cuentas que todavía administran grupos; hay que transferir o eliminar cada grupo antes. Las rutas, estadísticas y preferencias almacenadas únicamente en el dispositivo se conservan; se limpia la caché local del avatar de la cuenta. La instancia desplegada debe incluir `pb_hooks/account.pb.js` para ofrecer esta función. La eliminación de la base activa no purga copias de seguridad ni registros operativos: su retención depende del operador del servidor.
* El servidor limita las nuevas interacciones comunitarias a 10 comentarios y valoraciones combinados por usuario/hora, 5 publicaciones de rutas por usuario/24 horas y 1 grupo nuevo por usuario/24 horas. Además, rechaza los intentos de unión con códigos de invitación desconocidos al alcanzar cinco intentos por cuenta en 15 minutos; unirse correctamente borra los intentos previos de esa cuenta. Los eventos se conservan solo durante la ventana diaria y se eliminan al borrar la cuenta. Las rutas oficiales importadas por el servidor están exentas de la cuota de publicaciones. Son cuotas de contenido, no sustituyen límites de tráfico del proxy o de la infraestructura.
* Los tiempos de duelos se calculan desde archivos GPX controlados por quien los sube. Se presentan como no verificados y no asignan un ganador; la validación del servidor comprueba coherencia y procedencia del archivo sincronizado, no la autenticidad del dispositivo GPS.
* La sincronización de rutas compara la versión remota con la última versión conocida. Si hay cambios simultáneos, conserva la copia local y bloquea la sobrescritura automática; el reemplazo remoto requiere confirmación manual y una comprobación nueva de la versión. No equivale a una transacción condicional del servidor, por lo que conflictos concurrentes durante esa ventana deben verificarse y resolverse con cuidado.

