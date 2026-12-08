# senda-mtb

App de ciclismo de montaÃ±a con GPS, registro de actividades, mapas offline, importaciÃ³n de rutas GPX/KML/GeoJSON/FIT, exportaciÃ³n GPX/TCX, estadÃ­sticas, sensores Bluetooth y funciones sociales.

Versión indicada en el proyecto: **0.2.117**

## Identidad y alcance

senda-mtb es un proyecto independiente y dedicado a MTB. Usa negro grafito y naranja deportivo, con azul elÃ©ctrico para navegaciÃ³n y trazados del mapa. El almacenamiento local usa `mtb_camboya_pro_db` y claves `mtb_pro_*`; no importa ni limpia datos de otras apps.

## DocumentaciÃ³n del proyecto

El proyecto cuenta con especificaciones completas para cada Ã¡rea tÃ©cnica y de producto:

- [EspecificaciÃ³n de Producto (PRODUCT_SPEC.md)](PRODUCT_SPEC.md): VisiÃ³n, pilares, mapa de pantallas, reglas funcionales y de negocio.
- [Arquitectura del Sistema (ARCHITECTURE.md)](ARCHITECTURE.md): Capas modulares, motores de dominio, flujo unidireccional y build.
- [Modelo de Datos (DATA_MODEL.md)](DATA_MODEL.md): Entidades y esquemas de IndexedDB y colecciones remotas de PocketBase.
- [Proveedores de Mapas y PolÃ­tica Offline (MAP_PROVIDERS.md)](MAP_PROVIDERS.md): Capas, condiciones de uso de teselas y lÃ­mites offline.
- [Seguridad y Privacidad (SECURITY_AND_PRIVACY.md)](SECURITY_AND_PRIVACY.md): Aislamiento, permisos Android, Guardian Mode y protecciÃ³n de ubicaciÃ³n.
- [Plan de Pruebas (TEST_PLAN.md)](TEST_PLAN.md): Pruebas automatizadas, de hardware y criterios de aceptaciÃ³n por fase.
- [Historial de Cambios (CHANGELOG.md)](CHANGELOG.md): Registro de versiones y cambios del proyecto.
- [Plan de ExtracciÃ³n (EXTRACTION_PLAN.md)](EXTRACTION_PLAN.md): Trazabilidad de cÃ³digo y aislamiento respecto al repositorio original.
- [GuÃ­a de PocketBase (POCKETBASE.md)](POCKETBASE.md): ConfiguraciÃ³n de colecciones y hooks en el servidor independiente.

## Desarrollo

Requisitos: Node.js 22; para Android, JDK 21, Android SDK 36 y Gradle 8.13.

La fusiÃ³n automÃ¡tica de PR estÃ¡ desactivada: GitHub debe configurar la protecciÃ³n de `main` para exigir la compilaciÃ³n Android y los anÃ¡lisis CodeQL antes de habilitarla de nuevo. Mientras tanto, revisa los resultados de CI antes de fusionar manualmente; desactivar la automatizaciÃ³n no impide una fusiÃ³n manual sin las comprobaciones.

```sh
npm ci
npm test
npm run build
gradle -p android assembleDebug
```

`npm run build` prepara `www/` y sincroniza Capacitor con Android. El APK debug se genera en `android/app/build/outputs/apk/debug/app-debug.apk`.

### Desarrollo web

Para desarrollar en navegador, ejecuta `npm run dev`. El comando prepara `www/` con el entorno `development` y sirve la app en `http://127.0.0.1:4173`; abre esa direcciÃ³n, no el `index.html` del repositorio. El servidor escucha solo en loopback y desactiva la cachÃ©. Inicia PocketBase local aparte con `pocketbase serve` (puerto predeterminado `8090`). Puedes cambiar el puerto web con `MTB_DEV_PORT` o indicar otro servidor con `MTB_CLOUD_SERVER`.

### APK en GitHub Actions y Releases

Cada subida a `main` ejecuta **senda-mtb checks** y publica el APK de pruebas como artefacto `senda-mtb-debug-apk`. Para generar un APK firmado de distribuciÃ³n y adjuntarlo a una GitHub Release, crea y sube una etiqueta `vX.Y.Z` que coincida con la versiÃ³n de `package.json`. La versiÃ³n siguiente se prepara mediante un pull request a `main` (incluyendo `package.json`, `package-lock.json`, `README.md`, `app/config.js` y `CHANGELOG.md`); el workflow no intenta escribir directamente en la rama protegida. El workflow conserva el APK firmado como artefacto de Actions y puede ejecutarse manualmente para generar el artefacto sin publicar una Release.

El APK firmado requiere estos secretos del repositorio en **Settings > Secrets and variables > Actions**:

- `MTB_SIGNING_KEYSTORE_BASE64`: almacÃ©n de claves de firma codificado en Base64.
- `MTB_SIGNING_STORE_PASSWORD`
- `MTB_SIGNING_KEY_ALIAS`
- `MTB_SIGNING_KEY_PASSWORD`

Para la nueva firma de release, crea un keystore PKCS12 dedicado; no reutilices ningÃºn keystore debug. En PowerShell:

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

Cuando `keytool` lo solicite, usa contraseÃ±as fuertes, Ãºnicas y de al menos 16 caracteres; no las incluyas en los argumentos del comando. Comprueba la huella del certificado:

```powershell
keytool -list -v `
  -keystore "$env:USERPROFILE\.android\senda-mtb-release-v2.p12" `
  -storetype PKCS12 `
  -alias senda-mtb-release
```

En **Settings > Secrets and variables > Actions**, actualiza los cuatro secretos anteriores con el keystore nuevo, su Base64, el alias `senda-mtb-release` y las contraseÃ±as. Si tienes GitHub CLI autenticada, puedes enviar el Base64 directamente como secreto sin imprimirlo:

```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("$env:USERPROFILE\.android\senda-mtb-release-v2.p12")) | gh secret set MTB_SIGNING_KEYSTORE_BASE64
```

Configura ademÃ¡s la variable de Actions `MTB_SIGNING_CERT_SHA256` con el SHA-256 del certificado, en 64 caracteres hexadecimales sin dos puntos. La workflow compara esa huella con el keystore antes de firmar.

Guarda una copia de recuperaciÃ³n cifrada y con acceso restringido fuera de Actions. No subas el keystore ni sus contraseÃ±as al repositorio. La clave actual de release solo estÃ¡ disponible en los secretos existentes de Actions; no se puede recuperar desde la interfaz de GitHub. Al cambiar a la nueva firma, Android no permitirÃ¡ actualizar las instalaciones firmadas con la anterior: habrÃ¡ que desinstalar y reinstalar la app. Esto borra sus datos locales; exporta o sincroniza lo que quieras conservar antes de desinstalar. DespuÃ©s de la transiciÃ³n, conserva siempre el nuevo keystore para futuras actualizaciones.

La aplicaciÃ³n apunta al PocketBase independiente `https://mtbpro.ddns.net`. Consulta [POCKETBASE.md](POCKETBASE.md) para las colecciones y reglas requeridas. No se incluyen credenciales ni datos del proyecto de origen.

## Entornos

La configuraciÃ³n que cambia segÃºn el entorno estÃ¡ en `APP_ENVIRONMENTS`, dentro de `app/config.js`. `npm run prepare-web` (y `npm run build`) elige el entorno con la variable `MTB_APP_ENV`; si no se indica, compila para producciÃ³n.

| `MTB_APP_ENV` | Servidor PocketBase | Uso |
| --- | --- | --- |
| `production` (por defecto) | `https://mtbpro.ddns.net` | APK de pruebas, APK firmado y releases. |
| `staging` | El que indiques en `MTB_CLOUD_SERVER` (obligatorio, HTTPS) | Probar contra un PocketBase de pruebas sin tocar datos reales. |
| `development` | `http://127.0.0.1:8090` o `MTB_CLOUD_SERVER` | Desarrollo en el navegador con `pocketbase serve` local. Solo en este entorno se admite `http://` y Ãºnicamente para `localhost`/`127.0.0.1`. |

Opcionalmente, `MTB_GRAPH_SERVER` configura la base URL que usa el Service Worker solo para descargar catÃ¡logos y paquetes de grafos offline; debe usar HTTPS, puede incluir un prefijo de ruta (por ejemplo, `https://mtbpro.ddns.net/graphs`) y, si se omite, usa el servidor PocketBase del entorno. Para las releases de Android, configura la variable de Actions `MTB_GRAPH_SERVER` solo despuÃ©s de desplegar y verificar el servicio independiente.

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

La compilaciÃ³n falla si el entorno no existe, si `staging` no tiene servidor o si la URL no es vÃ¡lida. Las etiquetas `vX.Y.Z` solo se compilan en producciÃ³n y sin `MTB_CLOUD_SERVER`. Fuera de producciÃ³n, Ajustes muestra el entorno junto a la versiÃ³n (por ejemplo, `v0.2.35 (build local) Â· Pruebas`). Android bloquea el trÃ¡fico `http://`, asÃ­ que en el mÃ³vil usa `staging` con un servidor HTTPS; `development` es para el navegador. El CSP del HTML fuente y del build de producciÃ³n no permite conexiones HTTP locales; solo el `www/` generado por `npm run dev` las habilita.
