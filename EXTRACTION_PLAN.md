# Plan inicial de extracción selectiva — senda-mtb (documento histórico)

> Este archivo conserva el plan y la matriz de trabajo de la fase inicial de extracción. Sus estados «pendiente», decisiones y referencias de repositorio son una fotografía histórica, no el inventario actual del producto. Para el estado vigente consulta `README.md`, `FEATURES_PRO.md`, `ARCHITECTURE.md` y `CHANGELOG.md`.

## Decisiones originales del proyecto

- Repositorio destino: `emiliopousada-svg/senda-mtb` (rama `main`; visibilidad pública verificada el 9 de diciembre de 2026).
- El repositorio original `senda-mtb` se consulta en modo solo lectura y no recibe cambios.
- Plataformas: web y Android.
- Actividad: exclusivamente MTB.
- Mapas: cobertura global online; descargas offline solo con proveedores y zonas cuya licencia permita expresamente ese uso.
- Backend: PocketBase independiente en `https://mtbpro.ddns.net`; la aplicación lo usa como servidor predeterminado y no incluye credenciales.
- Identidad local PRO: IndexedDB `mtb_camboya_pro_db`, claves LocalStorage `mtb_pro_*`, base offline separada y caché Service Worker propia.

## Trazabilidad inicial

El repositorio MTBPro existente partió de una base funcional previa. Esta tabla registra únicamente el destino y las decisiones de aquella extracción; no describe el estado técnico de la versión actual ni afirma que los módulos señalados como pendientes sigan pendientes.

| Área / origen candidato | Destino actual en PRO | Decisión | Estado |
| --- | --- | --- | --- |
| `config.js` | `app/config.js` | Adaptado | Identidad y valores MTB aislados; configuración por entorno (`production`, `staging`, `development`) elegida en compilación con `MTB_APP_ENV`. |
| `state.js` | `app/state.js` | Adaptar | Reutilizado; revisar modelos de actividad y recuperación de grabaciones. |
| `storage.js` | `app/storage.js` | Adaptar | Nueva base IndexedDB y fotos de ruta; revisar ciclo de migraciones y fallos. |
| `gps.js` | `app/gps.js` | Reutilizar y auditar | Integrado; falta matriz de precisión, pérdida de señal y segundo plano en dispositivos. |
| `recording.js` | `app/recording.js` | Reutilizar y auditar | MTB; falta validar pausa, reanudación y recuperación en Android real. |
| `map.js` / `offline-maps.js` | `app/map.js`, `app/offline-maps.js` | Adaptar | Capas globales online; descargas y cachés de terceros requieren revisión de términos. |
| `route-files.js` / `lib/fit.js` | `app/route-files.js`, `lib/fit.js` | Reutilizar y probar | GPX/FIT integrados; KML y GeoJSON pendientes de validar extremo a extremo. |
| `routes.js` / `route-following.js` / `route-photos.js` | `app/routes.js`, `app/route-following.js`, `app/route-photos.js` | Adaptar | Integrados; validar navegación, exportación y fotos en Android. |
| `statistics-engine.js` / `stats.js` | `app/statistics-engine.js`, `app/stats.js` | Reutilizar motor y rehacer UI | Dashboard y estadísticas usan actividades guardadas; ampliar cobertura de métricas. |
| `sensors.js` | `app/sensors.js` | Adaptar | BLE integrado; validar compatibilidad con sensores físicos. |
| `groups.js` / `community-*` | `app/groups.js`, `app/community-*` | Evaluar por módulo | Código presente; no activar hasta tener backend PRO, reglas y pruebas de autorización. |
| `cloud.js` | `app/cloud.js` | No copiar directamente | Cliente heredado adaptado con endpoint vacío; antes del backend, definir contratos y conflictos de sync. |
| `navigation.js`, `index.html`, estilos, PWA | `app/dashboard.*`, `app/navigation.js`, `index.html`, `app/styles.css`, `manifest.json`, `sw.js` | Reconstruir/adaptar | Interfaz PRO independiente con identidad MTB. |
| Configuración Capacitor | `capacitor.config.json`, `android/` | Independiente | IDs separados y plataforma Android publicada. |

## Dependencias actuales

Capacitor 8, Leaflet, Chart.js, `fit-file-parser`, plugins de geolocalización en segundo plano, Bluetooth LE, Filesystem, notificaciones, Share y esbuild ya están declarados en `package.json`. No se instala el SDK de PocketBase hasta definir e integrar el backend propio.

## Orden de trabajo

1. Asegurar identidad, almacenamiento, cachés y configuración independientes.
2. Mantener el núcleo GPS/grabación local-first y validar el comportamiento Android.
3. Revisar proveedores de mapas globales, atribución, caché y permisos offline antes de habilitar descargas.
4. Validar GPX/KML/GeoJSON/FIT, seguimiento, fotos y perfiles.
5. Consolidar estadísticas y sensores con datos reales.
6. Instalar y revisar las colecciones y reglas del PocketBase independiente antes de habilitar nuevas funciones competitivas.
7. Estabilizar web y Android.

## Riesgos y límites conocidos

- OpenStreetMap estándar (`tile.openstreetmap.org`) no permite uso offline; se desactiva su persistencia local en PRO.
- OpenTopoMap, CyclOSM, Esri e IGN tienen condiciones propias que deben comprobarse antes de ofrecer descarga/caché offline persistente.
- Nota histórica de la fase de extracción: la sincronización estuvo deshabilitada antes del despliegue del backend propio. Estado actual: la aplicación usa PocketBase `https://mtbpro.ddns.net` como servidor predeterminado; los flujos concretos dependen de sesión, conexión, hooks y migraciones desplegados.
- La prueba local de compilación no sustituye las pruebas de GPS, BLE, mapas offline ni autorización en dispositivos/servidor real.

## Referencias

- Política oficial de teselas OSM: https://operations.osmfoundation.org/policies/tiles/
- Repositorio PRO: https://github.com/emiliopousada-svg/senda-mtb

