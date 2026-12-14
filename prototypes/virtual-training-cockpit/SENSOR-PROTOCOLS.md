# SENDA MTB · Protocolos BLE estándar

Este módulo contiene decodificadores puros, independientes del fabricante y de la plataforma, para los perfiles BLE estándar de frecuencia cardíaca, velocidad/cadencia, potencia ciclista y Fitness Machine Service (FTMS).

## Archivos
- `sensor-protocols.js`: UUID estándar y decodificación de Heart Rate Measurement, CSC Measurement, Cycling Power Measurement, FTMS Indoor Bike Data, Fitness Machine Feature, rango de resistencia, respuestas del punto de control y estado FTMS.
- `tests/sensor-protocols.test.js` y `tests/ftms-protocols.test.js`: pruebas de tramas válidas, rollover, capacidades FTMS, codificación de comandos, límites y datos incompletos. `tests/ble.test.js` comprueba la conexión compartida, la negociación del control, la pérdida de permiso y el bloqueo tras una respuesta ausente.
- `src/ble.js`: adaptador Capacitor BLE que utiliza el gestor de conexiones existente de SENDA para compartir una conexión física entre canales, sin cerrar sensores ajenos al entrenamiento virtual.

## FTMS implementado
- Lee Indoor Bike Data (0x2AD2) y entrega las métricas que realmente están presentes en cada trama.
- Identifica las funciones anunciadas en Fitness Machine Feature (0x2ACC).
- Lee Supported Resistance Level Range (0x2AD6) y valida los límites y pasos.
- Escucha Fitness Machine Status (0x2ADA) para retirar el permiso local cuando el rodillo notifica Control Permission Lost (0xFF).
- El Control Point (0x2AD9) requiere escritura e indicaciones. SENDA solicita control con opcode 0x00 y solo permite enviar objetivos después de recibir confirmación satisfactoria. Cada operación espera una respuesta 0x80 con el mismo opcode; las respuestas negativas o la pérdida de permiso bloquean el cambio. Ante una confirmación ausente, inválida o desordenada, el control queda bloqueado hasta desconectar y volver a conectar, evitando asociar una respuesta tardía con una orden nueva.
- Detecta Indoor Bike Simulation Parameters Supported (bit 13 de Target Setting Features). Cuando se anuncia, permite enviar Set Indoor Bike Simulation Parameters (0x11): viento SINT16 en milésimas de m/s, pendiente SINT16 en centésimas de porcentaje, Crr UINT8 en diezmilésimas y Cw UINT8 en centésimas. La pendiente debe indicarse explícitamente; si no se proporcionan los otros parámetros se usan valores iniciales documentados: viento 0 m/s, Crr 0,0040 y Cw 0,51 kg/m.
- La resistencia recibida en Indoor Bike Data es un SINT16 de dos bytes con resolución de 0,1. Supported Resistance Level Range contiene seis bytes: mínimo SINT16, máximo SINT16 e incremento UINT16, también con resolución de 0,1. El comando Set Target Resistance Level (0x04) envía un SINT16 en décimas; SENDA valida el rango y el incremento anunciados antes de escribir.

## API disponible en `window.MtbBle`
- `init()`: inicializa el adaptador BLE antes de mostrar la acción de conexión.
- `pickFitnessMachine()`: abre el selector de dispositivo FTMS (debe llamarse desde una acción explícita del usuario).
- `connectFitnessMachine(device, onData, onDisconnect, options)`: descubre servicios/características, recibe telemetría y devuelve capacidades verificadas.
- `requestFitnessMachineControl(deviceId)`: solicita permiso FTMS explícito.
- `setFitnessMachineResistance(deviceId, level)`: valida rango/pasos y envía el objetivo solo con permiso concedido.
- `setFitnessMachineSimulation(deviceId, parameters)`: envía pendiente y parámetros de rodadura solo tras detectar la capacidad FTMS y obtener el permiso de control.
- `disconnectFitnessMachine(deviceId)`: cierra únicamente las suscripciones FTMS, conservando otros canales si comparten el dispositivo.
- `pickIndoorSensor(type)`: selecciona un pulsómetro (`heartRate`), sensor de velocidad/cadencia (`speedCadence`) o potenciómetro (`power`).
- `connectIndoorSensor(device, type, onData, onDisconnect, options)`: lee perfiles HR, CSC o Cycling Power y conserva la procedencia medida.
- `disconnectIndoorSensor(deviceId, type)`: cierra solo la suscripción del sensor indoor seleccionado.

## Límites deliberados
- Los decodificadores puros no realizan escaneo ni conexión BLE.
- El adaptador utiliza la biblioteca BLE de Capacitor; la disponibilidad real depende del sistema operativo, permisos y navegador.
- La velocidad derivada de CSC necesita circunferencia de rueda; no se inventa.
- La cadencia CSC solo puede calcularse después de dos muestras válidas de biela.
- El control de resistencia no se deduce de la mera presencia de FTMS. Si faltan capacidades, rango, Control Point o avisos de estado, la telemetría puede funcionar pero el control queda deshabilitado.
- El código de protocolo está implementado; la integración final del cockpit y la validación con rodillos físicos siguen pendientes.

Pruebas previstas: `npm test` y `npm run build`. Aún deben ejecutarse en CI o en el entorno local de la aplicación.