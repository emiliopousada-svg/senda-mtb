# SENDA MTB · Protocolos BLE estándar

Este módulo contiene decodificadores puros, independientes del fabricante, para frecuencia cardíaca, velocidad/cadencia, potencia ciclista y Fitness Machine Service (FTMS). El adaptador de conexión de esta etapa está dirigido a la aplicación Android mediante Capacitor BLE.

## Archivos
- `sensor-protocols.js`: UUID estándar y decodificación de Heart Rate Measurement, CSC Measurement, Cycling Power Measurement, FTMS Indoor Bike Data, Fitness Machine Feature, rangos de resistencia e inclinación, respuestas del punto de control y estado FTMS.
- `tests/sensor-protocols.test.js` y `tests/ftms-protocols.test.js`: pruebas de tramas válidas, rollover, capacidades FTMS, codificación de comandos, límites y datos incompletos.
- `src/ble.js`: adaptador Capacitor BLE que utiliza el gestor de conexiones existente de SENDA para compartir una conexión física entre canales, sin cerrar sensores ajenos al entrenamiento virtual.

## Integración Android
- La inicialización consulta si el Bluetooth del teléfono está encendido.
- La interfaz permite solicitar la activación de Bluetooth mediante el diálogo del sistema Android.
- La selección del dispositivo se ejecuta desde la pulsación explícita de «Buscar rodillo» o «Conectar sensor».
- Los permisos BLE Android están declarados en el manifiesto. Los permisos de ubicación existentes se conservan para el GPS y no se modifican desde este módulo.

## FTMS implementado
- Lee Indoor Bike Data (0x2AD2) y entrega las métricas que realmente están presentes en cada trama.
- Identifica las funciones anunciadas en Fitness Machine Feature (0x2ACC).
- Lee Supported Resistance Level Range (0x2AD6) y valida los límites y pasos.
- Lee Supported Inclination Range (0x2AD5), seis bytes SINT16, si el rodillo lo expone. En su ausencia, aplica un límite local conservador de ±10 % cuando la simulación está anunciada.
- Escucha Fitness Machine Status (0x2ADA) para retirar el permiso local ante Control Permission Lost (0xFF).
- El Control Point (0x2AD9) requiere escritura e indicaciones. SENDA solicita control con opcode 0x00 y solo permite enviar objetivos tras confirmación satisfactoria. Una respuesta ausente, inválida o desordenada bloquea el control hasta reconectar.
- La simulación FTMS (0x11) transmite viento, pendiente, Crr y Cw con sus resoluciones del perfil.
- La telemetría y el rango de resistencia se reciben como UINT8. Set Target Resistance Level (0x04) se codifica como SINT16 en décimas por defecto; UINT8 solo puede seleccionarse explícitamente para un modelo antiguo verificado.

## API disponible en `window.MtbBle`
- `init()`: inicializa el adaptador BLE.
- `isEnabled()`: informa si Bluetooth está encendido.
- `requestEnable()`: solicita al sistema Android activar Bluetooth tras una acción explícita del usuario.
- `pickFitnessMachine()` y `connectFitnessMachine(...)`: selección, conexión y lectura de capacidades FTMS.
- `requestFitnessMachineControl(deviceId)`: solicita permiso FTMS explícito.
- `setFitnessMachineResistance(deviceId, level)`: valida rango/pasos y envía el objetivo solo con permiso concedido.
- `setFitnessMachineSimulation(deviceId, parameters)`: envía pendiente y parámetros de rodadura solo con capacidad y permiso.
- `disconnectFitnessMachine(deviceId)`: cierra únicamente las suscripciones FTMS, conservando otros canales de la misma conexión.
- `pickIndoorSensor(type)`, `connectIndoorSensor(...)` y `disconnectIndoorSensor(...)`: sensores de pulso, CSC y potencia mediante perfiles BLE estándar.

## Límites deliberados
- Los decodificadores puros no realizan escaneo ni conexión BLE.
- El adaptador utiliza el plugin BLE de Capacitor en Android; la disponibilidad depende del hardware, versión del sistema y permisos concedidos.
- La velocidad derivada de CSC necesita circunferencia de rueda; no se inventa.
- La cadencia CSC solo puede calcularse después de dos muestras válidas de biela.
- El control de resistencia no se deduce de la mera presencia de FTMS. Si faltan capacidades, rango, Control Point o avisos de estado, la telemetría puede funcionar pero el control queda deshabilitado.
- La validación final de conexión y control requiere rodillo y sensores físicos Android.

La compilación y las pruebas automatizadas se ejecutan mediante `npm test` y `npm run build` en la validación de la rama. El resultado correcto de CI no sustituye las pruebas Bluetooth en el teléfono.
