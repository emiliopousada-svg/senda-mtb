# SENDA MTB 0.2.143

## Cambios incluidos

- Endurecimiento del borrado de cuenta en el dispositivo: GPS nativo, borradores, IndexedDB, garaje, preferencias, contactos, sensores y sesión.
- Protección conservadora de rutas locales `device`, rutas sin propietario identificable y preferencias/estadísticas generales no vinculadas.
- Coordinación de borrado entre pestañas, reintentos persistentes y comprobación de identidad antes de cerrar sesiones.
- Reactivación automática del seguimiento GPS del mapa tras diez segundos sin interacción manual.
- Pruebas de regresión para borrado de cuenta, sesiones, borradores, interacciones del mapa y recuperación.

## Validación

- Suite completa: 1307 pruebas aprobadas, 0 fallidas.
- Smoke offline de navegador: correcto.
- Build web/Android: correcto.
- Android `assembleDebug`: `BUILD SUCCESSFUL`.
- `git diff --check`: correcto.
- Revisión CodeRabbit final: 0 hallazgos.

## Limitaciones

- Algunas comprobaciones físicas siguen pendientes: Android real, Bluetooth real, varias pestañas reales y PocketBase desplegado.
- El tag `v0.2.143` está publicado; la creación de la página de Release de GitHub requiere autenticación en el navegador.
