# SENDA MTB 0.2.153

**Fecha de release:** 2026-12-23

## Cambios

- Los parsers BLE compartidos se usan de forma coherente desde la app y el núcleo.
- El mapa inicial usa Santiago de Compostela como respaldo y solo restaura una ubicación guardada reciente y válida.
- Se incorpora `pb_public/.well-known/assetlinks.json` para preparar el despliegue App Links en PocketBase.

## Validación registrada

- Resultados registrados en el `CHANGELOG.md` para esta release; la revisión documental del 2026-12-25 no reejecutó estas validaciones.
- `npm test`: 1.349 pruebas aprobadas, 0 fallidas.
- `npm run test:browser`: smoke offline aprobado.
- `npm run build`: build web y sincronización Capacitor completados.
- No se verificó el login con credenciales reales ni se realizó una prueba física.
- La publicación y comprobación pública de App Links siguen pendientes.
