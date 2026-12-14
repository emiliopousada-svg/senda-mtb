# SENDA MTB · Compatibilidad de sensores y rodillos indoor

## Principio de diseño

La conexión es independiente del fabricante. Wahoo es un ejemplo de equipo que puede usar el propietario, no una dependencia del código ni un fabricante preferente.

La aplicación debe detectar capacidades y servicios Bluetooth, no decidir compatibilidad por el nombre comercial del dispositivo.

## Perfiles BLE estándar a implementar

| Perfil/servicio | UUID del servicio | Datos/capacidades |
|---|---:|---|
| Heart Rate | 0x180D | Frecuencia cardíaca |
| Cycling Speed and Cadence | 0x1816 | Velocidad de rueda y/o cadencia de biela, según lo que anuncie el sensor |
| Cycling Power | 0x1818 | Potencia medida y, si el dispositivo la ofrece, cadencia/velocidad |
| Fitness Machine Service (FTMS) | 0x1826 | Datos de bicicleta indoor/rodillo y capacidades de control anunciadas |
| Battery Service | 0x180F | Nivel de batería, opcional |

Estos perfiles y servicios están asignados por Bluetooth SIG. La presencia de un servicio no garantiza que todos los datos estén disponibles: hay que leer las características y flags que anuncie cada dispositivo.

Referencias:
- Assigned Numbers: https://www.bluetooth.com/specifications/assigned-numbers/
- Heart Rate Service: https://www.bluetooth.com/specifications/specs/heart-rate-service-1-0/
- Cycling Speed and Cadence Service: https://www.bluetooth.com/specifications/specs/cycling-speed-and-cadence-service/
- Cycling Power Service: https://www.bluetooth.com/specifications/specs/cycling-power-service/
- Fitness Machine Service: https://www.bluetooth.com/specifications/specs/fitness-machine-service-1-0/

## Situación comprobada en SENDA

El adaptador Bluetooth BLE actual de SENDA ya contiene decodificadores para:
- Heart Rate Measurement (0x2A37).
- Cycling Speed and Cadence Measurement (0x2A5B).
- Cycling Power Measurement (0x2A63).

Su selección y conexión se basa en los servicios BLE estándar, no en la marca del sensor.

**Pendiente de implementar para el entrenamiento virtual:**
- Descubrimiento de servicios y características para construir un mapa de capacidades por dispositivo.
- Decodificador FTMS Indoor Bike Data (0x2AD2): velocidad, cadencia, distancia, resistencia reportada, potencia, pulso, energía y tiempos cuando estén presentes en la trama.
- Lectura de Fitness Machine Feature (0x2ACC) y de las características de control antes de habilitar cualquier comando.
- Diferenciar rodillos que solo transmiten telemetría de los que aceptan control de resistencia.
- Negociar y validar las capacidades de control antes de enviar comandos.
- Adaptadores específicos opcionales cuando algún fabricante use un protocolo propietario.

No se debe afirmar que todos los rodillos son controlables solo por tener Bluetooth. La resistencia que aparece en Indoor Bike Data es solo una lectura reportada por el rodillo; no demuestra que SENDA pueda modificarla. El control requiere comprobar Fitness Machine Feature, Control Point (0x2AD9), respuesta de control y los rangos/procedimientos admitidos. Hasta completar esa validación, SENDA solo leerá datos FTMS y no enviará comandos de resistencia.

## Alcance multiplataforma

El plugin BLE instalado en el proyecto, `@capacitor-community/bluetooth-le`, declara soporte para Android, iOS y web. La disponibilidad práctica de cada operación BLE depende del sistema operativo, del navegador y de sus permisos.

- **Android (APK):** vía nativa BLE de Capacitor.
- **iOS (cuando se publique una versión iOS):** vía CoreBluetooth del plugin en un dispositivo real; el simulador iOS no sirve para probar BLE.
- **Web:** depende del soporte Web Bluetooth del navegador; no se debe asumir que todos los navegadores lo ofrecen.

La implementación no debe depender de una API exclusiva de Chrome ni de una marca concreta.

## Límites de compatibilidad que deben explicarse al usuario

- El alcance inicial es Bluetooth Low Energy (BLE) con perfiles estándar.
- Bluetooth Classic y ANT+ directo no están cubiertos por el adaptador BLE actual. ANT+ solo se podría contemplar mediante hardware/puente compatible y un adaptador adicional.
- Un dispositivo con protocolo propietario requerirá un adaptador validado; no debe bloquear los demás sensores.
- Se permite combinar sensores de marcas distintas: por ejemplo, un pulsómetro, un sensor de cadencia y un rodillo de fabricantes diferentes.

## Normalización de datos

Todas las entradas se convierten al modelo común:
- `speedKmh`
- `cadenceRpm`
- `heartRateBpm`
- `powerWatts`

Cada métrica conserva su procedencia:
- `measured`: dato recibido del sensor.
- `estimated`: valor calculado, claramente etiquetado.
- `unavailable`: no disponible; nunca se rellena con un valor inventado.

La sesión guarda fabricante/modelo como metadatos opcionales, perfiles detectados y capacidades. Estos campos son descriptivos, no condiciones de compatibilidad.

## Regla de aceptación

La lista de dispositivos compatibles se publica por capacidades verificadas, no por una promesa de “cualquier dispositivo”. Antes de declarar compatible un equipo se prueba:
1. Detección y emparejamiento.
2. Lecturas estables durante una sesión prolongada.
3. Desconexión, reconexión y recuperación de lecturas.
4. Procedencia y unidades correctas.
5. En rodillos controlables, respuesta de resistencia solo tras validar FTMS/control support.
