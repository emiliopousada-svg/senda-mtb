# Planificador de rutas offline

## Alcance

El planificador está disponible en la pestaña **Realizadas** de la pantalla de rutas. Calcula en el dispositivo y no envía el recorrido a un servicio de routing. Requiere una posición GPS válida para fijar el inicio y un grafo regional compatible que ya esté descargado en el dispositivo.

El planificador crea su propio motor Valhalla para cada cálculo. No reutiliza ni sustituye el motor que pueda estar activo para seguir otra ruta. Al terminar —incluida una cancelación— libera el motor y sus recursos.

## Tipos de recorrido

- **Punto a punto:** se elige una dirección de referencia en el mapa. El destino final se ajusta mediante hasta tres solicitudes para aproximarse a la distancia indicada.
- **Circular:** la salida y llegada coinciden con la posición inicial. Se evalúan órdenes alternativos de puntos de paso para preferir una ruta con menos solapamiento.
- **Actividad:** MTB usa el coste de bicicleta con preferencia de bicicleta de montaña; senderismo usa el coste peatonal.
- **Distancia:** el valor objetivo admitido es de 2 a 100 km. La ruta calculada es una aproximación y puede quedar fuera de ese objetivo si la red de caminos o los límites del grafo no permiten acercarse más.

La selección de caminos depende de la cartografía disponible en OpenStreetMap y de las preferencias del motor. El planificador no garantiza que todos los caminos sean ciclables, transitables o legalmente accesibles. Revisa el trazado antes de seguirlo. La dificultad mostrada es una estimación física basada en distancia y desnivel; no representa dificultad técnica ni seguridad del terreno.

## Cancelación y estado

Durante el cálculo, el botón **Calcular ruta offline** cambia a **Cancelar cálculo**. Al cancelar, el planificador aborta las solicitudes de routing compatibles, deja de esperar la consulta del grafo en curso, descarta cualquier resultado tardío y vuelve a un estado que permite iniciar otro cálculo. No presenta una ruta parcial como resultado.

Las lecturas de grafos usan Cache Storage, cuya API no ofrece una señal de cancelación. La espera del planificador se cancela inmediatamente, aunque la lectura subyacente puede terminar en segundo plano; su resultado se ignora. Si el motor ya se creó, se libera en el bloque de finalización.

Un fallo de cobertura, del motor o del cálculo se muestra en el estado del planificador y no publica una ruta parcial.

## Validación

Pruebas automatizadas enfocadas:

```powershell
node --test tests/route-planner.test.js tests/route-following.test.js tests/routes-virtual-tab.test.js
```

La suite verifica la cancelación tanto durante una consulta de grafo como durante el routing, el aislamiento de motores, la visibilidad por pestaña y los cálculos punto a punto y circulares. En la revisión manual de interfaz, comprueba la legibilidad de las etiquetas en un teléfono estrecho y en orientación horizontal.
