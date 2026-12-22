# SENDA MTB 0.2.151

## Cambios

- Las grabaciones que comienzan mientras se restaura una sesión quedan vinculadas al dispositivo hasta que el usuario reclame expresamente las rutas elegibles.
- La reclamación abarca rutas activas y en papelera, excluye rutas con metadatos de propiedad remota y pide confirmar que todas pertenecen a la cuenta actual.
- Los sensores BLE guardados se vuelven a intentar al iniciar o reanudar una grabación. Si falla la conexión directa, la app realiza un escaneo breve del servicio y solo acepta el identificador de dispositivo registrado.
- La reconexión comparte la inicialización BLE y conserva un reintento rápido cuando una actividad empieza mientras hay una conexión en curso.
- Se armoniza la documentación de Play Store y PocketBase, se identifican claramente las auditorías históricas y se omiten datos internos del informe de staging.

## Validación

- `npm test`: 1.342 aprobadas, 0 fallidas.
- `npm run test:browser`: smoke offline aprobado.
- `npm run build`: preparación web y sincronización Capacitor completadas.
- `node scripts/run-android-gradle.js :app:testDebugUnitTest assembleDebug`: `BUILD SUCCESSFUL`.
- No se ha generado AAB firmado: esta sesión no tiene configuradas las variables `MTB_SIGNING_*`.
- No se ha probado reconexión con sensores BLE físicos.
