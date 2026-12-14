# SENDA MTB · Compatibilidad de sensores y rodillos indoor

## Alcance actual: Android

El objetivo de esta etapa es la aplicación Android distribuida mediante APK. La compatibilidad se valida en teléfonos Android reales; no se considera suficiente que el código compile.

La conexión es independiente del fabricante. Wahoo es un ejemplo de equipo, no una dependencia ni una marca preferente. SENDA detecta servicios, características y propiedades BLE; no decide la compatibilidad por el nombre comercial.

## Perfiles BLE estándar

| Perfil/servicio | UUID | Datos/capacidades |
|---|---:|---|
| Heart Rate | 0x180D | Frecuencia cardíaca |
| Cycling Speed and Cadence | 0x1816 | Contadores de rueda y biela |
| Cycling Power | 0x1818 | Potencia medida |
| Fitness Machine Service (FTMS) | 0x1826 | Telemetría indoor y, si está anunciada, capacidad de control |
| Battery Service | 0x180F | Nivel de batería, opcional |

La presencia de un servicio no garantiza que estén disponibles todos los datos o controles.

## Integración Android

- El adaptador utiliza `@capacitor-community/bluetooth-le` desde la aplicación Capacitor Android.
- El manifiesto declara `BLUETOOTH_SCAN` y `BLUETOOTH_CONNECT`; conserva `BLUETOOTH` y `BLUETOOTH_ADMIN` para versiones Android anteriores a 12.
- Los permisos de ubicación existentes se mantienen para el GPS exterior. Este trabajo no los modifica.
- La pantalla comprueba si el Bluetooth del teléfono está encendido y ofrece una acción explícita para solicitar su activación al sistema Android.
- La selección del rodillo o de cada sensor se inicia únicamente tras una acción del usuario. No hay escaneo ni conexión automática en segundo plano.

## FTMS implementado

El adaptador del entrenamiento virtual:
- Se suscribe a Indoor Bike Data (0x2AD2) y decodifica los campos presentes: velocidad, cadencia, distancia, nivel de resistencia reportado, potencia, pulso, energía y tiempos.
- Lee Fitness Machine Feature (0x2ACC) para conocer los objetivos que declara admitir el rodillo.
- Lee Supported Resistance Level Range (0x2AD6), cuando se expone, para validar límites e incrementos.
- Comprueba que Fitness Machine Control Point (0x2AD9) permita escribir y recibir indicaciones.
- Detecta Indoor Bike Simulation Parameters Supported y lee Supported Inclination Range (0x2AD5), si el rodillo lo publica. Si no publica rango, SENDA usa el límite prudente de ±10 %.
- Escucha Fitness Machine Status (0x2ADA). Control Permission Lost (0xFF) revoca inmediatamente el permiso local.
- Solicita control mediante Request Control (0x00) y no envía objetivos hasta recibir confirmación satisfactoria.
- La telemetría y el rango de resistencia se leen como UINT8. El comando Set Target Resistance Level (0x04) usa SINT16 en décimas por defecto. Un modo UINT8 opcional queda reservado para modelos antiguos verificados explícitamente.

Si el rodillo transmite datos pero no cumple los requisitos de control, SENDA conserva la telemetría y deshabilita el ajuste.

## Sensores combinables

Se permite combinar sensores BLE de fabricantes distintos: por ejemplo, pulsómetro, sensor de cadencia y rodillo de marcas diferentes. Bluetooth Classic, ANT+ directo y protocolos propietarios no forman parte del alcance actual.

## Normalización y procedencia

Las métricas comunes son `speedKmh`, `cadenceRpm`, `heartRateBpm` y `powerWatts`.

Cada métrica conserva su procedencia:
- `measured`: dato recibido del sensor o rodillo.
- `estimated`: valor calculado, claramente etiquetado.
- `unavailable`: dato no disponible; nunca se rellena con un valor inventado.

La sesión indoor guarda sensores y capacidades en almacenamiento separado. No incorpora coordenadas, tracks ni puntos GPS de rutas exteriores.

## Pruebas necesarias en Android real

1. Abrir la preparación con Bluetooth apagado; comprobar el aviso y el botón «Activar Bluetooth».
2. Activar Bluetooth desde el botón y buscar el rodillo FTMS.
3. Conectar por separado el pulsómetro, sensor CSC y potenciómetro.
4. Verificar lecturas, unidades y procedencia durante una sesión prolongada.
5. Probar desconexión, apagado/encendido de Bluetooth y reconexión.
6. Si el rodillo admite control, comprobar autorización, resistencia, pendiente, pérdida de permiso y respuesta real del equipo.

La compilación y los tests automatizados no sustituyen estas pruebas físicas.
