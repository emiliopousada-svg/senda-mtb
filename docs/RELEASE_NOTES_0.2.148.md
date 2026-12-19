# SENDA MTB 0.2.148

## Mejoras

- La pausa automática continúa detectando movimiento y reanudando la actividad, con una solicitud GPS menos frecuente (5 segundos, distancia mínima de 5 m) y sin mantener el wake lock parcial de CPU. La transición a grabación activa restaura el intervalo de 1 segundo. La detección automática puede tardar varios segundos más.
- El puente reduce el sondeo JS a 5 segundos durante auto-pausa y vuelve al intervalo normal al reanudar.
- Los recuentos de posiciones pendientes se guardan como contador transaccional SQLite. La migración de base v4 inicializa el valor desde las colas existentes.
- Los borradores evitan reescribir los chunks de sensores sin cambios.
- Los perfiles SVG de rutas largas conservan el detalle de máximos/mínimos locales y acotan la cantidad de nodos al tamaño visible.

## Validación

- `npm test`: 1.329 pruebas aprobadas, 0 fallidas.
- `npm run test:browser`: smoke offline aprobado.
- `npm run build`: build web de producción y sincronización Capacitor completados.
- `:app:assembleDebug`: APK de depuración compilado correctamente; servicio Android y pruebas instrumentales compilan.
- No se ha medido el consumo real de batería ni se han realizado pruebas físicas de GPS.
