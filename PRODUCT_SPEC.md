# senda-mtb — Especificación de Producto (PRODUCT_SPEC.md)

**Versión del documento:** 1.0  
**Fecha de creación:** 16 de noviembre de 2026  
**Última revisión funcional:** 17 de diciembre de 2026 · aplicación `0.2.141`
**Referencia:** Especificación de producto de senda-mtb  

---

## 1. Visión y Pilares

senda-mtb es una aplicación Web/PWA con versión nativa Android vía Capacitor, orientada exclusivamente al ciclismo de montaña (MTB). Diseñada con enfoque *local-first*, garantiza máxima fiabilidad en la navegación y registro de datos en entornos sin cobertura móvil.

El producto se estructura en tres pilares esenciales:
1. **PEDALEAR:** Planificación, cartografía global, seguimiento de rutas, registro GPS resiliente y seguridad mediante Guardian Mode.
2. **MEJORAR:** Análisis fisiológico y de rendimiento, telemetría de sensores Bluetooth LE (pulso, cadencia, velocidad, potencia) y gestión integral de bicicletas y componentes (Garaje).
3. **COMPETIR Y COMPARTIR:** Comunidad de montaña, ligas por temporadas, segmentos locales, retos individuales y por equipos, eventos y seguimiento grupal en tiempo real.

---

## 2. Sistema de Diseño e Identidad Visual

La interfaz está optimizada para lectura en exteriores con alta luminosidad y manejo táctil en marcha mediante guantes o soporte de manillar:

* **Paleta Oficial:**
  * **Negro grafito (`#101318`):** Fondo de aplicación y contraste máximo.
  * **Panel oscuro (`#202630`):** Superficies elevadas, tarjetas, diálogos y paneles flotantes.
  * **Naranja deportivo (`#FF7417`):** Acciones primarias, botones de grabación, llamadas a la acción y acentos energéticos.
  * **Azul eléctrico (`#00B8FF`):** Trazados de rutas activas, métricas secundarias, navegación y telemetría.
  * **Blanco puro (`#FFFFFF`):** Tipografía principal y valores destacados de telemetría.
  * **Gris suave (`#A1A1AA`):** Metadatos, etiquetas secundarias y textos de apoyo.
* **Componentes UI:**
  * Tarjetas táctiles con esquinas redondeadas de 14 a 18 px.
  * Botones con objetivo táctil mínimo de 48x48 dp.
  * Controles de grabación sobredimensionados para evitar pulsaciones erróneas; las cuatro acciones del panel inferior se organizan en una cuadrícula centrada de dos filas por dos columnas.
  * Indicadores de estado visuales e inequívocos para GPS (precisión en metros), sensores BLE y sincronización.

---

## 3. Arquitectura de Pantallas y Navegación

La aplicación se articula sobre seis accesos principales en la navegación inferior (Inicio, Rutas, Mapa, Comunidad, Stats y Perfil), con paneles y herramientas secundarios accesibles mediante navegación contextual:

### 3.1. Pestañas Principales

1. **Inicio (Dashboard / Centro de Control):**
   * Resumen de actividad semanal (km, desnivel acumulado, tiempo en movimiento).
   * Tarjeta de última actividad realizada con mini-mapa y métricas clave.
   * Acceso rápido destacado a "Grabar Salida" o "Seguir Ruta".
   * Estado de sincronización en la nube y conectividad.
   * Acceso directo a estado de Guardian Mode.

2. **Rutas (Biblioteca y Exploración):**
   * Pestaña "Mis Rutas": Rutas locales guardadas, historial de actividades y favoritos.
   * Pestaña "Comunidad": Rutas públicas aprobadas y compartidas por otros ciclistas.
   * Importador de tracks (GPX, KML, GeoJSON, FIT).
   * Planificador de rutas y visor de perfiles altimétricos con pendientes porcentuales.
   * Planificación offline punto a punto con hasta tres puntos intermedios ordenados y distancia aproximada; las rutas circulares regresan al origen y evitan trazados con solapamiento significativo cuando hay alternativas.

3. **Mapa (Cartografía y Navegación):**
   * Visor cartográfico a pantalla completa con soporte de rotación según rumbo (bearing).
   * Selector de capas: Topográfica (IGN España / OpenTopoMap), Ciclismo (CyclOSM), Estándar y Satélite (ESRI).
   * Puntos de Interés (POIs) orientados a MTB: fuentes de agua, refugios, pasos técnicos, miradores y talleres.
   * Panel de navegación flotante: perfil de elevación dinámico, distancia restante y avisos de desvío.
   * Gestor de mapas descargados y almacenamiento offline.
   * Al dejar de seguir una ruta, retirar del mapa la línea activa y las vistas previas asociadas, sin borrar rutas guardadas ni overlays ajenos.

4. **Comunidad (Competición y Social):**
   * Clasificaciones y ligas privadas por grupo (temporadas de 4 semanas).
   * Filtros opcionales de liga por MTB muscular/e-MTB y nivel autodeclarado, conservando el ranking general.
   * Revisión de métricas de actividad sospechosas por el administrador del grupo antes de contarlas.
   * Duelos 1 contra 1 en segmentos comunitarios: aceptación del rival y siete días de intentos calculados desde rutas sincronizadas.
   * Rankings independientes: kilometraje, desnivel positivo, regularidad y segmentos.
   * Segmentos de montaña: trazado, mejores tiempos y récord personal calculados desde rutas sincronizadas; las coincidencias se muestran como no verificadas y no autentican el GPS.
   * Grupos MTB y seguimiento de compañeros en directo (*Live Tracking*).

5. **Stats (Análisis y Rendimiento):**
   * Evolución cronológica de volumen y desnivel.
   * Métricas de ascenso: VAM (Velocidad Ascensional Media en m/h) y clasificación de subidas.
   * Zonas de Frecuencia Cardíaca (Z1–Z5) configurables según Frecuencia Cardíaca Máxima o de Reserva.
   * Zonas de Potencia Coggan (Z1–Z7) calculadas a partir del FTP del ciclista, diferenciando muestras medidas y estimaciones cuando estas superan los controles de calidad.
   * Historial de récords personales (mayor distancia, mayor desnivel, mejor VAM, potencia máxima en intervalos).

6. **Perfil (Cuenta y configuración personal):**
   * Datos y estado de la cuenta, verificación del correo, preferencias y sincronización.
   * Acceso a las herramientas personales y de configuración agrupadas en el Centro de control.

### 3.2. Secciones y Paneles Secundarios

* **Guardian Mode (Seguridad):** Configuración de contactos SOS, temporizador de seguridad de salida y compartición de enlace de ubicación en vivo.
* **Garaje & Mantenimiento:** Registro de bicicletas, componentes (cadena, cubiertas, pastillas, suspensión) y alertas de desgaste por horas/km.
* **Sensores & Conexiones:** Escaneo y emparejamiento BLE de pulsómetro, sensores de cadencia/velocidad (CSC) y potenciómetro.

---

## 4. Especificación Funcional Detallada

### 4.1. Grabación GPS y Navegación
* **Proveedor Android:** En grabación outdoor, Android usa `SendaLocation`: un servicio foreground Kotlin obtiene posiciones con Fused Location Provider y las conserva en una cola SQLite. El puente JavaScript procesa los eventos en orden, persiste el borrador/checkpoint en IndexedDB y solo después confirma los eventos en SQLite. Web/PWA mantiene el proveedor compatible correspondiente.
* **Continuidad y recuperación:** La notificación persistente y el servicio foreground permiten mantener la adquisición con la pantalla apagada, pero Doze, los límites del fabricante, un force-stop, la revocación de permisos o el apagado del dispositivo pueden interrumpirla. Si el servicio se detiene o pierde heartbeat, la sesión conserva el borrador y exige reanudación explícita cuando corresponda; no se promete continuidad absoluta.
* **Filtrado de señal:** Descarte automático de fixes con precisión peor a 30 metros (`MAX_ACC_M = 30`).
* **Filtro de rebote:** Distancia mínima entre puntos de 4 metros (`MIN_STEP_M = 4`) para evitar dispersión en paradas.
* **Continuidad del track:** la grabación no aplica un límite fijo de velocidad máxima a los puntos GPS. Exige precisión de hasta 30 m (`MAX_ACC_M = 30`) y filtra desplazamientos pequeños con un umbral adaptado a la precisión (mínimo 4 m). Si transcurren más de 120 segundos y el siguiente punto está a más de 100 m, inicia un tramo nuevo y no suma la distancia desconocida. El motor estadístico sí limita a 90 km/h las velocidades usadas para métricas derivadas; ese límite no elimina puntos del track.
* **Auto-pausa inteligente:** pausa tras 20 segundos sin movimiento confirmado. Los umbrales de movimiento y reanudación se adaptan a la precisión GPS; la reanudación exige más desplazamiento y confirmación temporal para reducir oscilaciones.
* **Avisos de navegación:** Detección de fuera de ruta a 60 metros (`OFFROUTE_M = 60`) y reincorporación a 30 metros (`BACKONROUTE_M = 30`).
* **Giro a giro:** Indicaciones con nombres de vías mediante map matching de Valhalla cuando hay conexión; detección geométrica local como respaldo offline.

### 4.2. Guardian Mode (Seguridad en Ruta)
* **Lista de contactos de emergencia:** Máximo de 3 contactos con teléfono y correo.
* **Temporizador de llegada:** El ciclista define la duración estimada; si se sobrepasa el tiempo límite más un margen de cortesía (30 min) sin detener la grabación, se genera una alerta visual y acústica en el móvil antes de activar protocolos externos.
* **Botón SOS de un toque:** Genera un mensaje predefinido con coordenadas exactas en enlace universal (Google Maps / OpenStreetMap).
* **Consentimiento y privacidad:** Los enlaces de localización son efímeros y solo accesibles durante la actividad autorizada.

### 4.3. Garaje y Mantenimiento
**Alcance actual de la app:** Varias bicicletas con nombre e historial independiente; registro de fecha, categoría general de mantenimiento, coste y notas; foto de la bicicleta principal e intervalo configurable para revisión general. Las salidas grabadas se asignan a la bicicleta activa al iniciar la actividad; las rutas importadas no incrementan el uso. Los avisos actuales son cadena (1.500 km), líquido tubeless (4 meses), suspensión (50 horas en movimiento) y frenos (15.000 m de descenso), además del intervalo de revisión general. La flota e historiales se guardan localmente y se sincronizan de forma privada por cuenta.

**Ampliaciones pendientes respecto a la visión objetivo:**
* **Registro de Bicicletas:** Nombre, apodo, disciplina (Rally/XC, Trail, Enduro, Downhill, Gravel, e-MTB), peso y fecha de adquisición.
* **Telemetría de Componentes:**
  * Transmisión (Cadena, Cassette, Plato).
  * Frenos (Pastillas delanteras/traseras, Discos, Líquido).
  * Suspensión (Horquilla: revisión de 50h y 200h; Amortiguador trasero).
  * Neumáticos (Cubierta delantera/trasera, líquido tubeless).
* **Asignación detallada pendiente:** Asociar piezas y datos específicos de servicio a cada bicicleta; la asignación actual de uso de las salidas grabadas ya está implementada.

---

## 5. Reglas de Negocio y Criterios de Calidad

1. **Prioridad Local-First:** La grabación no depende de la conexión al backend. Los puntos se conservan mediante el borrador IndexedDB y, en Android outdoor, una cola SQLite nativa con confirmación posterior al checkpoint. Este diseño reduce la pérdida ante cierres o recreaciones, pero no garantiza recuperar posiciones que el sistema no llegó a entregar ni sobrevivir a cualquier apagado, force-stop o fallo físico.
2. **Aislamiento Absoluto:** Ningún dato, credencial, caché o llamada se comparte con la infraestructura del proyecto legado `senda-mtb`.
3. **Competición Transparente:** Las clasificaciones excluyen trayectos con velocidades anómalas o inconsistencias temporales en ficheros FIT/GPX.

