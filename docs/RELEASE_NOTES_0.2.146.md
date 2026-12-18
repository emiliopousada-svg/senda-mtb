# SENDA MTB 0.2.146

## Cambios incluidos

- Aviso opcional en el primer inicio de Android para explicar los ajustes de batería y abrir los ajustes de SENDA MTB. La aplicación no cambia por sí sola la política de batería.
- Indicadores visuales más claros para el seguimiento GPS y la orientación del mapa: cian con halo cuando están activos y oscuro cuando no.
- Controles de actividad con jerarquía visual por función; «Finalizar» permanece visible y deshabilitado sin una actividad. El acceso SOS conserva su énfasis.
- Se reorganizó el enlace web de solicitud de eliminación de cuenta en Perfil para evitar solapamientos en pantallas estrechas.
- Si el aviso de batería de Android no puede presentarse, vuelve a estar disponible para reintento.

## Validación

- `npm test`: 1.323 pruebas aprobadas, 0 fallidas.
- `npm run test:browser`: smoke offline aprobado.
- `npm audit --audit-level=high`: 0 vulnerabilidades.
- `npm run build`: build web de producción y sincronización Capacitor correctos.
- Android `assembleDebug`: `BUILD SUCCESSFUL`.
- `git diff --check`: correcto.
- Se confirmó que un SOS sin coordenadas válidas indica que la ubicación no está disponible y omite el enlace de mapa.

## Limitaciones

- No se ha validado en un teléfono Android físico la continuidad GPS con pantalla apagada, Doze o las políticas de batería de cada fabricante.
- El ajuste de batería es opcional, puede aumentar el consumo y no garantiza continuidad.
- La etiqueta `v0.2.146` activa la workflow de GitHub para compilar APK/AAB firmados y publicar los artefactos en GitHub Releases; esos artefactos dependen de la configuración de firma de Actions.
