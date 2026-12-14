# SENDA MTB · Protocolos BLE estándar

Este módulo contiene decodificadores puros, independientes del fabricante y de la plataforma, para los perfiles BLE estándar de frecuencia cardíaca, velocidad/cadencia y potencia ciclista.

## Archivos
- `sensor-protocols.js`: UUID estándar, decodificación de Heart Rate Measurement, CSC Measurement y Cycling Power Measurement, y mapeo inicial de capacidades por servicio.
- `tests/sensor-protocols.test.js`: pruebas de tramas válidas, rollover de contadores y datos incompletos.

## Límites deliberados
- No realiza escaneo, emparejamiento ni conexiones BLE.
- No solicita permisos ni modifica el adaptador BLE actual de SENDA.
- La velocidad en km/h requiere conocer la circunferencia de rueda y calcularla con los contadores de rueda CSC; este módulo expone contadores y RPM, no inventa esa configuración.
- La cadencia CSC solo puede calcularse después de recibir dos muestras válidas de biela.
- FTMS queda identificado para descubrimiento, pero su decodificación/control se implementará por separado tras cubrir flags y negociación de características.
- El control de resistencia no se deduce de la mera presencia de FTMS: debe verificarse la característica de control, sus flags y el procedimiento de control.

Pruebas: `node --test tests/sensor-protocols.test.js`.
