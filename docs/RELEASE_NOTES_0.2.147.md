# SENDA MTB 0.2.147

## Cambios incluidos

- El respaldo IGN del mapa carga teselas como imágenes directas si falla el proveedor de estilo, evitando errores CORS. Las teselas cargadas por esta vía no se guardan en la caché offline.
- El workflow manual de PocketBase staging ofrece una opción explícita para probar el borrado real de una cuenta QA desechable; por defecto continúa ejecutando solo el smoke habitual.
- La prueba de borrado protege las cuentas permanentes de smoke, acepta la identificación QA por apodo, solo usa grupos QA aislados y activos y muestra las comprobaciones manuales restantes.

## Validación

- `npm test`: 1.327 pruebas aprobadas, 0 fallidas.
- `npm run test:browser`: smoke offline aprobado.
- `npm run build`: build web de producción y sincronización Capacitor correctos.
- `npm audit --audit-level=high`: 0 vulnerabilidades.
- `git diff --check`: correcto.
- No se ejecutó el borrado real contra staging; la opción requiere una cuenta QA configurada y es permanente.

## Limitaciones

- El fallback IGN directo no almacena la tesela en la caché offline.
- La eliminación física de archivos en el NAS, snapshots y copias de seguridad requiere las comprobaciones manuales documentadas.
