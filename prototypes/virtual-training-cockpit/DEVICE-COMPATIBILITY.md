# SENDA MTB · Compatibilidad de sensores y rodillos indoor

## Principio de diseño

La conexión es independiente del fabricante. Wahoo es un ejemplo de equipo que puede usar el propietario, no una dependencia del código ni un fabricante preferente.

La aplicación detecta servicios, características y propiedades BLE; no decide la compatibilidad por el nombre comercial.

## Perfiles BLE estándar

| Perfil/servicio | UUID | Datos/capacidades |
|---|---:|---|
| Heart Rate | 0x180D | Frecuencia cardíaca |
| Cycling Speed and Cadence | 0x1816 | Contadores de rueda y biela |
| Cycling Power | 0x1818 | Potencia medida |
| Fitness Machine Service (FTMS) | 0x1826 | Telemetría de máquina indoor y, si está anunciada, capacidad de control |
| Battery Service | 0x180F | Nivel de batería, opcional |

Estos perfiles están asignados por Bluetooth SIG. La presencia de un servicio no garantiza que estén disponibles todos los datos o controles.

## FTMS implementado

El adaptador del entrenamiento virtual:
- Se suscribe a Indoor Bike Data (0x2AD2) y decodifica los campos presentes: velocidad, cadencia, distancia, nivel de resistencia reportado, potencia, pulso, energía y tiempos.
- Lee Fitness Machine Feature (0x2ACC) para conocer los objetivos que declara admitir el rodillo.
- Lee Supported Resistance Level Range (0x2AD6), cuando se expone, para validar límites e incrementos.
- Comprueba que Fitness Machine Control Point (0x2AD9) permita escribir y recibir indicaciones.
- Detecta si el bit 13 de Target Setting Features anuncia Indoor Bike Simulation Parameters y lee Supported Inclination Range (0x2AD5), codificado como seis bytes SINT16 en décimas de porcentaje. El ajuste de pendiente solo se habilita con un rango de inclinación verificable; cada orden se limita a ese mínimo, máximo e incremento. Entonces puede enviar viento, pendiente, resistencia a la rodadura y coeficiente aerodinámico mediante el comando FTMS 0x11.
- Escucha Fitness Machine Status (0x2ADA). Una notificación Control Permission Lost (0xFF) revoca inmediatamente el permiso local.
- Solicita el control mediante Request Control (0x00). No envía el objetivo de resistencia (0x04) hasta recibir una respuesta satisfactoria.
- La resistencia de telemetría se recibe como un UINT8 de un byte (nivel informado). El rango admitido contiene tres UINT8: mínimo, máximo e incremento. El comando Set Target Resistance Level (0x04) se envía como SINT16 en décimas (resolución 0,1), y se valida contra el rango de tres UINT8 publicado por el rodillo antes de escribirlo.

Si el rodillo transmite datos pero no cumple todos los requisitos de control, SENDA conserva la telemetría y deshabilita el ajuste de resistencia. La resistencia leída del rodillo no se considera prueba de que sea controlable.

## Alcance multiplataforma

El plugin `@capacitor-community/bluetooth-le` declara soporte Android, iOS y web. La disponibilidad práctica de cada operación depende del sistema operativo, del navegador y de sus permisos.

- **Android (APK):** conexión mediante BLE nativo de Capacitor.
- **iOS:** conexión mediante CoreBluetooth a través del plugin, en dispositivo físico.
- **Web:** requiere un navegador compatible con Web Bluetooth; no debe asumirse que todos los navegadores lo ofrecen.

En todos los casos, el usuario debe iniciar la selección/emparejamiento desde una acción explícita de la interfaz.

## Límites de compatibilidad

- El alcance inicial cubre Bluetooth Low Energy (BLE) y perfiles estándar.
- Bluetooth Classic y ANT+ directo no están cubiertos; ANT+ requeriría hardware/puente y un adaptador adicional.
- Los protocolos propietarios necesitan un adaptador validado y no deben bloquear sensores estándar.
- Se permite combinar sensores de marcas diferentes: por ejemplo pulsómetro, sensor de cadencia y rodillo de fabricantes distintos.

## Normalización y procedencia

Las métricas comunes son:
- `speedKmh`
- `cadenceRpm`
- `heartRateBpm`
- `powerWatts`

Cada métrica conserva su procedencia:
- `measured`: dato recibido del sensor/rodillo.
- `estimated`: valor calculado, claramente etiquetado.
- `unavailable`: dato no disponible; nunca se rellena con un valor inventado.

La sesión indoor guarda sus sensores y capacidades en almacenamiento separado. No incorpora coordenadas, tracks ni puntos GPS de rutas exteriores.

## Validación antes de declarar compatibilidad

1. Detección y emparejamiento en cada plataforma.
2. Lecturas estables durante una sesión prolongada.
3. Desconexión, reconexión y recuperación de lecturas.
4. Procedencia y unidades correctas.
5. En rodillos controlables, concesión/revocación de control y respuesta real a cambios de resistencia.

La pantalla de preparación ya permite conectar rodillo FTMS y sensores HR/CSC/potencia independientes, iniciar, pausar, reanudar y guardar un rodaje libre en el historial indoor. Quedan pendientes el cockpit definitivo con recorridos virtuales y desnivel simulado, y las pruebas físicas de compatibilidad/control en cada plataforma.