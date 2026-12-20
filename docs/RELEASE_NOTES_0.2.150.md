# SENDA MTB 0.2.150

## Cambios

- Se amplía a 120 segundos el margen del watchdog para recibir el primer fix GPS; después de adquirirlo, se conserva el umbral de silencio de 45 segundos.
- Los callbacks nativos quedan vinculados a la sesión que los creó, evitando que respuestas tardías de sesiones anteriores alteren la adquisición o los diagnósticos de la sesión actual.
- Los diagnósticos GPS incluyen la mejor precisión observada, sin registrar coordenadas.
- `npm run android:aab` usa el Gradle Wrapper del proyecto y no requiere Gradle instalado globalmente.
- Se actualizan el protocolo de adquisición GPS, el análisis de límites físicos y la documentación de construcción y validación.

## Validación

- `npm test`: 1.334 aprobadas, 0 fallidas.
- `npm audit --audit-level=high`: 0 vulnerabilidades.
- `npm run build` y `npm run test:browser`: correctos.
- `node scripts/run-android-gradle.js :app:testDebugUnitTest assembleDebug`: `BUILD SUCCESSFUL`.
- No se realizó prueba física GPS; la observación de campo sigue pendiente de GPX/Logcat verificables.
- El AAB de release se genera y firma en GitHub Actions al publicar la etiqueta; no se subió a Google Play Console.
