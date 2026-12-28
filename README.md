# senda-mtb

App de ciclismo de montaña con GPS, registro de actividades, mapas offline, importación de rutas GPX/KML/GeoJSON/FIT, exportación GPX/TCX, estadísticas, sensores Bluetooth y funciones sociales.

Versión indicada en el proyecto: **0.2.154**

> Revisión documental: 28 de diciembre de 2026. Esta versión mantiene las fotografías históricas de auditorías anteriores y las limita a sus fechas y alcances. Los estados vigentes se contrastan con `package.json`, `app/config.js`, `CHANGELOG.md` y el expediente Play Store.

## Identidad y alcance

senda-mtb es un proyecto independiente y dedicado a MTB. Usa negro grafito y naranja deportivo, con azul eléctrico para navegación y trazados del mapa. El almacenamiento local usa `mtb_camboya_pro_db` y claves `mtb_pro_*`; no importa ni limpia datos de otras apps.

## Cuenta y sesiones

El alta de una cuenta nueva requiere correo y contraseña y, después, un código OTP de seis cifras enviado por PocketBase. La aplicación no abre la sesión ni inicia la sincronización hasta que el servidor confirma que el correo está verificado. El cierre de sesión normal es local al dispositivo: borra la sesión del móvil o pestaña actual, no elimina los datos guardados en PocketBase y no cierra automáticamente las sesiones de otros dispositivos.

## Documentación del proyecto

El proyecto cuenta con especificaciones completas para cada área técnica y de producto:

- [Especificación de Producto (PRODUCT_SPEC.md)](PRODUCT_SPEC.md): Visión, pilares, mapa de pantallas, reglas funcionales y de negocio.
- [Inventario de funciones (FEATURES_PRO.md)](FEATURES_PRO.md): Estado de las funciones implementadas, dependencias externas y propuestas futuras.
- [Arquitectura del Sistema (ARCHITECTURE.md)](ARCHITECTURE.md): Capas modulares, motores de dominio, flujo unidireccional y build.
- [Modelo de Datos (DATA_MODEL.md)](DATA_MODEL.md): Entidades y esquemas de IndexedDB y colecciones remotas de PocketBase.
- [Proveedores de Mapas y Política Offline (MAP_PROVIDERS.md)](MAP_PROVIDERS.md): Capas, condiciones de uso de teselas y límites offline.
- [Seguridad y Privacidad (SECURITY_AND_PRIVACY.md)](SECURITY_AND_PRIVACY.md): Aislamiento, permisos Android, Guardian Mode y protección de ubicación.
- [Plan de Pruebas (TEST_PLAN.md)](TEST_PLAN.md): Pruebas automatizadas, de hardware y criterios de aceptación por fase.
- [Contrato de GPS nativo (docs/GPS_NATIVE_CONTRACT.md)](docs/GPS_NATIVE_CONTRACT.md): API Kotlin/Capacitor, cola SQLite, recuperación y límites de Android.
- [Auditoría de arquitectura Android (docs/ANDROID_NATIVE_DEVICE_AUDIT.md)](docs/ANDROID_NATIVE_DEVICE_AUDIT.md): Estado actual de GPS, BLE, ciclo de vida y validaciones pendientes.
- [Historial de Cambios (CHANGELOG.md)](CHANGELOG.md): Registro de versiones y cambios del proyecto.
- [Notas de la versión 0.2.153 (docs/RELEASE_NOTES_0.2.153.md)](docs/RELEASE_NOTES_0.2.153.md): Cambios y límites de validación registrados.
- [Notas de la versión 0.2.154 (docs/RELEASE_NOTES_0.2.154.md)](docs/RELEASE_NOTES_0.2.154.md): Mejoras de pantallas, estados offline y accesos de navegación.
- [Revisión de pantallas y mejoras UX (docs/REVISION_PANTALLAS_2026-12-28.md)](docs/REVISION_PANTALLAS_2026-12-28.md): Puntuaciones actuales, cambios aplicados y mejoras pendientes.
- [Plan de Extracción (EXTRACTION_PLAN.md)](EXTRACTION_PLAN.md): Trazabilidad de código y aislamiento respecto al repositorio original.
- [Guía de PocketBase (POCKETBASE.md)](POCKETBASE.md): Configuración de colecciones y hooks en el servidor independiente.

## Desarrollo

Requisitos: Node.js 22; para Android, JDK 21 y Android SDK 36. Los comandos Android del proyecto usan el Gradle Wrapper (Gradle 8.13); no hace falta instalar Gradle globalmente.

La fusión automática de PR está desactivada: GitHub debe configurar la protección de `main` para exigir la compilación Android y los análisis CodeQL antes de habilitarla de nuevo. Mientras tanto, revisa los resultados de CI antes de fusionar manualmente; desactivar la automatización no impide una fusión manual sin las comprobaciones.

```sh
npm ci
npm test
npm run build
npm run android:aab
```

`npm run build` prepara `www/` y sincroniza Capacitor con Android. Para generar el APK debug usa `node scripts/run-android-gradle.js assembleDebug`; queda en `android/app/build/outputs/apk/debug/app-debug.apk`.
`npm run android:aab` prepara los recursos y genera el AAB release; requiere que las variables de firma Android estén configuradas en el entorno.

### Desarrollo web

Para desarrollar en navegador, ejecuta `npm run dev`. El comando prepara `www/` con el entorno `development` y sirve la app en `http://127.0.0.1:4173`; abre esa dirección, no el `index.html` del repositorio. El servidor escucha solo en loopback y desactiva la caché. Inicia PocketBase local aparte con `pocketbase serve` (puerto predeterminado `8090`). Puedes cambiar el puerto web con `MTB_DEV_PORT` o indicar otro servidor con `MTB_CLOUD_SERVER`.

### APK y AAB en GitHub Actions y Releases

Cada subida a `main` ejecuta **senda-mtb checks** y publica el APK de pruebas como artefacto `senda-mtb-debug-apk`. Para generar un APK firmado de distribución y un Android App Bundle (AAB) firmado para Play Store, y adjuntarlos a una GitHub Release, crea y sube una etiqueta `vX.Y.Z` que coincida con la versión de `package.json`. La versión siguiente se prepara mediante un pull request a `main` (incluyendo `package.json`, `package-lock.json`, `README.md`, `app/config.js` y `CHANGELOG.md`); el workflow no intenta escribir directamente en la rama protegida. El workflow conserva el APK y el AAB firmados como artefactos de Actions y puede ejecutarse manualmente para generar los artefactos sin publicar una Release. La subida del AAB a Google Play Console y su publicación siguen siendo manuales.

El APK firmado requiere estos secretos del repositorio en **Settings > Secrets and variables > Actions**:

- `MTB_SIGNING_KEYSTORE_BASE64`: almacén de claves de firma codificado en Base64.
- `MTB_SIGNING_STORE_PASSWORD`
- `MTB_SIGNING_KEY_ALIAS`
- `MTB_SIGNING_KEY_PASSWORD`

Para la nueva firma de release, crea un keystore PKCS12 dedicado; no reutilices ningún keystore debug. En PowerShell:

```powershell
keytool -genkeypair -v `
  -keystore "$env:USERPROFILE\.android\senda-mtb-release-v2.p12" `
  -storetype PKCS12 `
  -alias senda-mtb-release `
  -keyalg RSA `
  -keysize 4096 `
  -validity 10000 `
  -dname "CN=senda-mtb release"
```

Cuando `keytool` lo solicite, usa contraseñas fuertes, únicas y de al menos 16 caracteres; no las incluyas en los argumentos del comando. Comprueba la huella del certificado:

```powershell
keytool -list -v `
  -keystore "$env:USERPROFILE\.android\senda-mtb-release-v2.p12" `
  -storetype PKCS12 `
  -alias senda-mtb-release
```

En **Settings > Secrets and variables > Actions**, actualiza los cuatro secretos anteriores con el keystore nuevo, su Base64, el alias `senda-mtb-release` y las contraseñas. Si tienes GitHub CLI autenticada, puedes enviar el Base64 directamente como secreto sin imprimirlo:

```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("$env:USERPROFILE\.android\senda-mtb-release-v2.p12")) | gh secret set MTB_SIGNING_KEYSTORE_BASE64
```

Configura además la variable de Actions `MTB_SIGNING_CERT_SHA256` con el SHA-256 del certificado, en 64 caracteres hexadecimales sin dos puntos. La workflow compara esa huella con el keystore antes de firmar.

Guarda una copia de recuperación cifrada y con acceso restringido fuera de Actions. No subas el keystore ni sus contraseñas al repositorio. La clave actual de release solo está disponible en los secretos existentes de Actions; no se puede recuperar desde la interfaz de GitHub. Al cambiar a la nueva firma, Android no permitirá actualizar las instalaciones firmadas con la anterior: habrá que desinstalar y reinstalar la app. Esto borra sus datos locales; exporta o sincroniza lo que quieras conservar antes de desinstalar. Después de la transición, conserva siempre el nuevo keystore para futuras actualizaciones.

La aplicación apunta al PocketBase independiente `https://mtbpro.ddns.net`. Consulta [POCKETBASE.md](POCKETBASE.md) para las colecciones y reglas requeridas. No se incluyen credenciales ni datos del proyecto de origen.

## Entornos

La configuración que cambia según el entorno está en `APP_ENVIRONMENTS`, dentro de `app/config.js`. `npm run prepare-web` (y `npm run build`) elige el entorno con la variable `MTB_APP_ENV`; si no se indica, compila para producción.

| `MTB_APP_ENV` | Servidor PocketBase | Uso |
| --- | --- | --- |
| `production` (por defecto) | `https://mtbpro.ddns.net` | APK de pruebas, APK firmado y releases. |
| `staging` | El que indiques en `MTB_CLOUD_SERVER` (obligatorio, HTTPS) | Probar contra un PocketBase de pruebas sin tocar datos reales. |
| `development` | `http://127.0.0.1:8090` o `MTB_CLOUD_SERVER` | Desarrollo en el navegador con `pocketbase serve` local. Solo en este entorno se admite `http://` y únicamente para `localhost`/`127.0.0.1`. |

Opcionalmente, `MTB_GRAPH_SERVER` configura la base URL que usa el Service Worker para descargar catálogos y paquetes de grafos offline; debe usar HTTPS, puede incluir un prefijo de ruta (por ejemplo, `https://mtbpro.ddns.net/graphs`) y, si se omite, usa el servidor PocketBase del entorno. La descarga regional de mapas intenta instalar también el grafo de routing aunque la descarga de teselas sea parcial, salvo cancelación manual. La disponibilidad del grafo depende de que el catálogo, el manifiesto y los archivos de esa región estén publicados y verificados.

```sh
# Linux / macOS
MTB_APP_ENV=staging MTB_CLOUD_SERVER=https://pruebas.example.com npm run build
MTB_GRAPH_SERVER=https://mtbpro.ddns.net/graphs npm run build
npm run dev
```

```powershell
# Windows PowerShell
$env:MTB_APP_ENV = 'staging'; $env:MTB_CLOUD_SERVER = 'https://pruebas.example.com'; npm run build
Remove-Item Env:MTB_APP_ENV, Env:MTB_CLOUD_SERVER -ErrorAction SilentlyContinue
$env:MTB_GRAPH_SERVER = 'https://mtbpro.ddns.net/graphs'; npm run build
Remove-Item Env:MTB_GRAPH_SERVER -ErrorAction SilentlyContinue
Remove-Item Env:MTB_CLOUD_SERVER -ErrorAction SilentlyContinue
npm run dev
```

La compilación falla si el entorno no existe, si `staging` no tiene servidor o si la URL no es válida. Las etiquetas `vX.Y.Z` solo se compilan en producción y sin `MTB_CLOUD_SERVER`. Fuera de producción, Ajustes muestra el entorno junto a la versión (por ejemplo, `v0.2.35 (build local) · Pruebas`). Android bloquea el tráfico `http://`, así que en el móvil usa `staging` con un servidor HTTPS; `development` es para el navegador. El CSP del HTML fuente y del build de producción no permite conexiones HTTP locales; solo el `www/` generado por `npm run dev` las habilita.

