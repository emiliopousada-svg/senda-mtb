# SENDA MTB 0.2.154

**Fecha de release:** 2026-12-28

## Cambios

- El objetivo semanal de Inicio se puede ajustar entre 5 y 1000 km; el valor se conserva en el dispositivo y se encola para sincronizar las preferencias de la cuenta.
- El Mapa indica cuando el dispositivo queda sin conexión.
- Rutas consulta los grafos de caminos instalados, muestra sus regiones y explica dónde descargar un grafo que falte.
- El Ranking incluye un acceso directo a Mi grupo, con redirección a Perfil cuando no hay sesión.
- Cockpit vuelve al Mapa y expande sus controles de actividad.
- La navegación usa nombres coherentes en español y las Estadísticas muestran un estado vacío cuando el periodo no tiene salidas.
- Los textos de SOS explican que se abre un borrador, que puede incluir la última ubicación conocida y que el envío es manual.

## Validación registrada

- `npm test`: 1.354 pruebas aprobadas, 0 fallidas.
- `npm run test:browser`: smoke offline aprobado, inicialización sin errores de navegador.
- `npm audit --audit-level=high`: 0 vulnerabilidades.
- `npm run prepare-web`: completado para producción.
- `npm run build`: la fase `npx cap sync` falló localmente con Node 26.15.1 al llamar a `os.userInfo()` (`uv_os_get_passwd: ENOMEM`). El workflow usa Node 22 y debe confirmar el build de release.
- La generación firmada y publicación del APK/AAB dependen del workflow de GitHub Actions y de sus secretos de firma; resultado pendiente.
- No se ha realizado una prueba física Android ni validado hardware GPS/BLE.
- La publicación y comprobación pública de App Links siguen pendientes.
