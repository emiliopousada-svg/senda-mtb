# SENDA MTB 0.2.152

## Cambios

- Se actualiza `@capacitor/cli` a 8.7.1 en el lockfile.
- Se fija `plist` en 5.0.1 mediante `overrides` para resolver las alertas altas de dependencias transitivas sin degradar Capacitor.

## Validación

- `npm audit --audit-level=high`: 0 vulnerabilidades.
- `npm test`: 1.342 aprobadas, 0 fallidas.
- `npm run test:browser`: smoke offline aprobado.
- `npm run build`: completado correctamente.
- `node scripts/run-android-gradle.js :app:testDebugUnitTest assembleDebug`: `BUILD SUCCESSFUL`.
- No se ha generado AAB firmado localmente ni se ha probado BLE con un dispositivo físico; el workflow de release debe generar el artefacto firmado.
