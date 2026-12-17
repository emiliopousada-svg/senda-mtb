# senda-mtb — inventario de funciones y roadmap

**Estado revisado:** 17 de diciembre de 2026 · aplicación `0.2.141`.

Este inventario separa lo que está implementado en el repositorio, lo que depende de desplegar hooks/migraciones o servicios externos y las propuestas futuras. Una función que existe en el código no se considera operativa en producción hasta comprobar también su configuración de servidor cuando la necesita.

## Decisiones técnicas

- Mantener JavaScript, HTML y CSS con Capacitor 8, Leaflet y Chart.js durante la primera fase; estabilizar el núcleo antes de valorar una migración de framework.
- Separar presentación, lógica de dominio y acceso a datos. Reducir dependencias cruzadas entre módulos y documentar sus interfaces.
- Consolidar servicios comunes para GPS, archivos, permisos, conectividad y sincronización en iteraciones compatibles con la aplicación actual.
- Mantener las actividades locales disponibles sin conexión y sincronizarlas cuando la red vuelva, sin perder cambios locales.
- Usar el PocketBase propio de senda-mtb (`https://mtbpro.ddns.net`) y mantener sus credenciales, cuentas y datos separados de cualquier instalación heredada u otros proyectos.

## Cockpit MTB de grabación

- Priorizar velocidad como lectura principal y mostrar distancia, tiempo, desnivel positivo y velocidad media como datos grandes y legibles en marcha.
- Mostrar frecuencia cardíaca, cadencia y potencia solo si llega una lectura válida de un sensor compatible; los datos ausentes deben verse como no disponibles.
- Mantener el perfil de elevación en directo cuando existan altitudes GPS válidas.
- Ofrecer pausar, reanudar y finalizar con objetivos táctiles amplios, además de bloqueo de controles contra toques accidentales.
- Al finalizar, presentar resumen con mapa, métricas y gráficos; sincronización y récords solo cuando existan datos y conexión adecuados.

| Función | Estado |
| --- | --- |
| GPS nativo Android outdoor | Implementado: `SendaLocationService` adquiere posiciones en foreground y las conserva en cola SQLite; el puente JS persiste el checkpoint en el borrador IndexedDB antes de confirmar eventos. Las interrupciones del sistema requieren recuperación y, en ciertos casos, reanudación explícita. |
| Panel de grabación configurable | Implementado en el Centro de control: ordenar y mostrar u ocultar métricas (incluye velocidad media, cadencia y potencia); preferencias guardadas en el dispositivo. |
| Perfil de elevación durante la grabación | Implementado: perfil SVG en directo y altitud reciente cuando hay lecturas GPS válidas. |
| Objetivo semanal del inicio | Implementado: objetivo de distancia editable y barra de progreso local. |
| Perfil de elevación interactivo | Disponible: el perfil de ruta permite seleccionar puntos y el mapa sincroniza la posición. |
| Navegación por voz | Con conexión y servicio Valhalla disponible: instrucciones giro a giro con nombres de vías/sendas mediante map matching, anunciadas antes del giro. Sin servicio o sin conexión: conserva la guía geométrica y los avisos de desvío y reincorporación; no equivale a instrucciones cartográficas completas. |
| Capas globales del mapa | Disponibles online: topográfica, ciclismo, callejero y satélite; selector del mapa en el Centro de control y acceso rápido dentro del mapa. |
| Mapas offline por regiones | El Centro de control ofrece áreas de descarga para España y Portugal continental mediante la capa IGN. La cobertura offline de IGN documentada corresponde a España; no se debe prometer cobertura en Portugal. La descarga regional intenta instalar también el grafo de routing aunque las teselas tengan errores o queden pendientes, salvo cancelación manual; depende de que los paquetes de grafos estén publicados para esa región. |
| Planificador offline | Punto a punto con hasta tres puntos ordenados y distancia aproximada; las rutas circulares cierran en el GPS, prueban varios órdenes para reducir solapamiento y no se generan si todas las alternativas superan el umbral estimado. |
| Capas de ruta seguida | Dejar de seguir una ruta offline, comunitaria o importada retira del mapa la ruta activa y sus vistas previas asociadas, sin quitar otras rutas comunitarias mostradas. |
| Comparación de rutas | Implementada: compara perfiles de altitud y métricas de dos rutas guardadas. |
| Récords y logros | Ya disponible para récords personales y medallas. |
| Perfil deportivo | Totales desde Stats, bicicleta y kilómetros desde Garaje, logros por hitos verificables y parámetros de entrenamiento. La localidad es local; las rutas compartidas se consultan con sesión y conexión. |
| POI regionales offline | Implementados como `pois.json` estático asociado al paquete regional de grafos y descargados por el flujo de grafos de PocketBase; no dependen de Overpass para la instalación offline. La disponibilidad depende de publicar catálogo, manifiesto y paquete compatibles. La búsqueda POI online es un flujo separado. |
| Panel de sensores Bluetooth | Ya disponible; necesita un sensor BLE compatible y permisos del dispositivo. |
| Reconexión entre actividades | Implementada: vuelve a intentar conectar los sensores registrados al iniciar una nueva actividad y permite hasta 10 segundos para completar la conexión GATT. La validación en sensores físicos sigue pendiente. |
| Sincronización de preferencias | Sincronización privada por cuenta para ajustes de mapa, panel, métricas y entrenamiento; requiere aplicar la migración PocketBase `mtb_user_preferences`. |
| Estado de sincronización del perfil | Muestra sincronización automática, elementos pendientes y estado sin conexión; el botón permite iniciar un intento manual. |
| Clasificaciones de grupos | Ya disponible cuando se configura un backend PocketBase propio y la cuenta tiene acceso. |
| Menú Comunidad | Implementado con seis pestañas: Ranking, Segmentos, Desafíos, Mi grupo, Logros y Actividad. |
| Marcas de segmentos | Los tiempos se calculan desde rutas sincronizadas y se etiquetan como no verificados; la coincidencia no certifica el GPS. |
| Navegación principal | Seis accesos inferiores (Inicio, Rutas, Mapa, Comunidad, Stats y Perfil); el Centro de control reúne Seguridad, Garaje, Calendario, panel de grabación, sensores Bluetooth, mapas sin conexión, cartografía y ajustes varios. |
| Liga privada de cuatro semanas | Implementada en el cliente, hooks y migraciones: temporadas de cuatro semanas, clasificación, títulos, palmarés y desafíos por grupo. Para funcionar en una instalación debe desplegarse `pb_hooks/group_league.pb.js`, `pb_hooks/groups_utils.js` y la migración de `mtb_group_challenges`, además del resto de requisitos de PocketBase. |
| Modo nocturno automático | Pendiente de programación horaria; la interfaz actual mantiene el tema oscuro. |
| Transiciones entre pantallas | Disponibles en el carrusel de páginas, con soporte de movimiento reducido del sistema. |
| Vibración de grabación | Implementada al iniciar, pausar, reanudar y finalizar cuando el dispositivo ofrece vibración y la preferencia está activa. |
| GPS y conexión | Indicadores visibles de estado GPS y conexión online/offline en el inicio. |
| Reordenación del dashboard | Implementada para métricas y tarjetas; guarda el orden localmente. |
| Gráficos interactivos | Chart.js para evolución, perfiles y comparación. |
| Diseño adaptable y estados de red | Incluye tamaños móvil/tablet/escritorio y mensajes de conexión, error, permisos y datos no disponibles en las áreas correspondientes. |

## Próximas funciones PRO

Estas propuestas forman parte del alcance de producto. No se deben mostrar como funciones operativas hasta que exista la implementación y, cuando corresponda, el soporte del servidor.

### Inteligencia de entrenamiento

- Mantener VAM, zonas de frecuencia cardíaca y zonas de potencia basadas en datos medidos. Las zonas de potencia requieren FTP configurado por el ciclista.
- Incorporar TSS y las tendencias CTL, ATL y TSB solo con muestras de potencia suficientes, FTP válido, cobertura temporal comprobable e historial adecuado. Indicar la cobertura y el periodo disponible; si faltan datos, mostrar “sin datos suficientes”.
- No presentar VO₂ como medición. Cualquier estimación futura requerirá un método documentado, datos válidos y una etiqueta explícita de estimación.
- El entrenador inteligente será descriptivo y prudente: cambios de volumen/desnivel, mejora en un segmento y periodos de menor actividad. No formular diagnósticos ni recomendaciones médicas.

### Competiciones avanzadas

- Extender las ligas privadas con categorías de nivel, copas mensuales, temporadas, equipos, campeonatos, récords históricos y Hall of Fame.
- Permitir clasificaciones por edad únicamente si el usuario decide compartirla y según su visibilidad configurada. La categoría de bicicleta también será voluntaria y editable.
- Añadir duelo directo: elegir un miembro y un segmento para comparar mejores tiempos, velocidad, desnivel y evolución. Comparar actividades será otra vista, basada en actividades verificadas y métricas disponibles en ambas.
- Las clasificaciones oficiales requieren validación en PocketBase, control de duplicados, privacidad por grupo e historial auditable. La interfaz no debe fabricar temporadas, resultados ni puntos cuando falte el esquema del servidor.

### Guardian Mode y seguridad del ciclista

- Diseñar una sesión con contacto(s) de emergencia, duración prevista, confirmación de llegada, ubicación compartida y coordenadas fáciles de comunicar.
- Hacer visible el último momento de conexión y distinguir pérdida de señal, falta de GPS y emergencia confirmada. La ausencia de señal por sí sola no prueba una caída.
- Las alertas por demora deben permitir confirmar que todo está bien y cancelar falsos positivos. La detección de caída será opcional, dependiente de sensores compatibles y nunca la única vía de aviso.
- Mostrar de antemano si la sesión depende de conexión, permisos y seguimiento en segundo plano. No afirmar que un contacto está siguiendo la ruta hasta confirmar el envío y recepción real en un backend independiente.

### Inteligencia y planificación de rutas

- Crear búsqueda con distancia, desnivel, pendientes, circularidad, proximidad, favoritos, listas y rutas recomendadas; permitir comparar alternativas y planificar con varios puntos.
- Separar siempre dificultad física de dificultad técnica. La técnica y el tipo de terreno solo se puntuarán cuando haya etiquetas o datos de superficie fiables; en otro caso se mostrarán como desconocidos.
- Route Score deberá explicar sus factores (distancia, ascenso, pendientes y, si existen, datos técnicos), mostrar los datos ausentes y evitar aparentar precisión universal. No sustituye la dificultad técnica local ni una evaluación del sendero.
- La navegación giro a giro y el recálculo necesitan un proveedor/servicio de rutas compatible. Una línea GPX por sí sola no contiene instrucciones fiables de giro ni permite inferir el terreno.

### Fotografía y diario de aventuras

- Asociar fotografías y vídeos a una actividad o ruta; permitir notas del diario, lugares favoritos y álbumes por salida.
- Mostrar las fotos geolocalizadas sobre el mapa y generar un resumen visual con mapa, distancia, desnivel, duración y fotografía principal.
- Crear una tarjeta de actividad para compartir, con vista previa y control explícito de los datos incluidos.
- La ubicación precisa, las fotos y los vídeos serán privados por defecto. Antes de compartir, permitir ocultar coordenadas, elegir imágenes y revisar la tarjeta. Los archivos multimedia deben almacenarse aparte de los registros GPS y con límites de tamaño claros.
- Si una imagen no tiene coordenadas válidas o el usuario no concede permiso para leerlas, permitir asociarla manualmente sin inventar la ubicación.

### Ecosistema profesional

- Calendario para planificar salidas; eventos para quedadas y marchas; clubes con administración de varios grupos y mensajería entre miembros.
- Inventario personal de material y comparador de bicicletas/configuraciones, manteniendo estos datos separados del registro de rendimiento.
- Exportación avanzada de GPX, FIT y otros formatos solo cuando la estructura pueda validarse y conservarse correctamente.
- Integración con sensores de potencia, pulso y cadencia según perfiles Bluetooth compatibles, indicando conexión y calidad/disponibilidad de lecturas.
- Sincronización multidispositivo móvil/web con cuenta y almacenamiento propios; resolver conflictos sin sobrescribir silenciosamente actividades.
- Panel web para análisis ampliado en ordenador, con las mismas reglas de privacidad y métricas verificables que la aplicación móvil.
- Eventos, mensajería y clubes ampliados requieren endpoints y colecciones adicionales en el PocketBase propio, controles de acceso, retención definida y mecanismos para exportar o borrar los datos del usuario.

## Límites de mapas

No se descargan mosaicos del servidor estándar de OpenStreetMap para uso offline. Su política prohíbe la descarga masiva y el uso offline de ese servicio: [política oficial de teselas de OpenStreetMap](https://operations.osmfoundation.org/policies/tiles/). Para ampliar regiones hay que seleccionar un proveedor y respetar sus condiciones de descarga, atribución y almacenamiento.

