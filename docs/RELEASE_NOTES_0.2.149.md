# SENDA MTB 0.2.149

## Cambios

- Las rutas calculadas con grafos offline pueden mostrar un perfil de elevación obtenido del DEM activo. La ruta sigue calculándose localmente; consultar elevaciones requiere conexión. Si el DEM no está disponible, se conserva la ruta y se informa de que el perfil no pudo generarse.
- Las alturas muestreadas se interpolan sobre los puntos originales sin modificar sus coordenadas, por lo que el perfil también se puede mostrar al seguir la ruta.
- El perfil SVG acota sus puntos al ancho visible y conserva los máximos y mínimos locales en rutas largas.
- El enlace de eliminación de cuenta del Perfil abre la página pública `https://www.senda-mtb.es/eliminar-cuenta.html`. Los builds de desarrollo y staging siguen apuntando a sus propios servidores.
- Se actualizó la documentación de Play Store para reflejar que la página pública está accesible; el borrado real con cuenta QA y la gestión de cuentas que administran grupos siguen pendientes de verificación.

## Validación

- `npm test`: 1.334 aprobadas, 0 fallidas.
- `npm run build`: correcto; sincronización de Capacitor Android completada.
- `npm run test:browser`: smoke offline correcto.
- `gradlew :app:assembleDebug`: compilación correcta.
- `git diff --check`: sin errores.
- No se ejecutó una eliminación real de cuenta ni una prueba física del dispositivo.
