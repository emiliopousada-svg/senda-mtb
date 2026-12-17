# Inventario y plan de evidencias

**Auditoría:** 2026-12-17 · **Versión:** `0.2.141` · **Rama de trabajo:** `audit/google-play-remediation-2026-12-17` · **Base:** `a0851e6fce8bd4d1da6b9b08fa6ff11b51302662`

## Seguimiento de remediación — 2026-12-17

- Se creó [GUIA_EVIDENCIAS_FISICAS.md](GUIA_EVIDENCIAS_FISICAS.md) con pasos exactos, tipo de grabación, resultado esperado y nombres de archivos recomendados.
- Añadir a las capturas requeridas el aviso de ubicación de primera apertura y, después de aceptar, el permiso Android. Una captura no demuestra que GPS o segundo plano funcionen.
- No se han creado capturas ni vídeos nuevos; no hay teléfono físico conectado. La página web de eliminación está empaquetada pero no publicada, por lo que su evidencia debe esperar a la publicación externa.

## Material encontrado

En el repositorio hay iconos, ilustraciones/hero images, iconos de actividad, splash screen y recursos de launcher Android. Hay iconos PWA de 192×192 y 512×512, más uno maskable de 512×512.

No se encontraron capturas de pantallas de la app ni archivos de grabación de vídeo aprovechables (`mp4`, `mov`, `webm`). Los recursos gráficos existentes no son evidencia de que una función haya operado.

Se comprobó la captura real de la UI Inicio desde el AVD `mtb_test` (Android API 36 x86_64). El archivo de prueba fue temporal y se eliminó. Solo demuestra que el mecanismo de captura desde un emulador funciona y que la pantalla Inicio se dibuja; **no** demuestra GPS, Bluetooth, navegación o comportamiento de campo. No se conserva ni se propone como activo de tienda.

## Capturas necesarias

Obtenerlas con el build candidato a release y sin datos personales, rutas/domicilios reconocibles, correo, teléfonos, códigos de invitación, notificaciones de otras apps o credenciales:

| Evidencia | Pantalla/acción que debe mostrarse | Estado |
|---|---|---|
| Inicio | Dashboard con tarjetas de actividad y accesos a Centro de control/Cockpit. | PENDIENTE: captura de tienda real. |
| Divulgación/consentimiento de ubicación | En instalación limpia mostrar el aviso antes de la solicitud Android; capturar también la opción de declinar. | PENDIENTE: solo hay prueba automatizada. |
| Mapa/GPS | Mapa con métricas y estado GPS; documentar si es una prueba simulada o física. | PENDIENTE. |
| Grabación | Controles de iniciar/pausar/reanudar/finalizar y actividad guardada. | PENDIENTE; la evidencia funcional debe ser de teléfono real. |
| Seguimiento | Track activo, perfil de elevación, progreso y aviso de desvío/reincorporación. | PENDIENTE; verificar en salida segura. |
| Rutas offline | Selector punto a punto/circular, puntos de paso y resultado orientativo. | PENDIENTE. |
| Mapas descargados | Región y nivel de detalle, progreso y estado de teselas/grafo instalado. | PENDIENTE. |
| Paquete de grafo y POI | Descarga del paquete regional, estado de instalación, POI disponibles y cálculo offline en modo avión. | PENDIENTE: la evidencia HTTP puntual no demuestra descarga/instalación completa en el dispositivo. |
| Estadísticas | Resumen, gráficos y perfil de elevación de una actividad de prueba. | PENDIENTE; ruta anonimizada. |
| Garaje | Bicicleta, historial y avisos de mantenimiento. | PENDIENTE; retirar coste/notas personales. |
| Comunidad | Rutas/grupo/segmento/temporada con cuentas de prueba y consentimiento. | PENDIENTE; no mostrar datos reales de miembros. |
| Guardian Mode | Transmisión desactivada inicialmente; controles de seguridad y mensaje SOS de prueba. | PENDIENTE; ocultar contactos y coordenadas reales. |
| Sensores BLE | Estado emparejado y datos de un sensor de prueba real. | PENDIENTE; anotar marca y modelo. |
| Cuenta | Perfil, sincronización automática, cierre y flujo de borrado. | PENDIENTE; usar cuenta de prueba. |
| Servicio con pantalla bloqueada | Notificación foreground y estado al volver desde bloqueo. | PENDIENTE; solo teléfono real, no representa calidad GPS por sí sola. |

Las capturas de la ficha de Play deben cumplir tamaños y contenido aceptados por Play, mostrar la app real y corresponder a la versión que se publica. No reutilizar ilustraciones como si fueran pantallas.

## Vídeos que hacen falta

Grabar el teléfono y la pantalla de forma legible; incluir fecha, modelo, Android y si hay cobertura/ahorro de batería. Evitar edición que oculte interrupciones o mensajes:

1. **Grabación GPS:** abrir Mapa, comprobar permiso/estado GPS, iniciar una actividad de prueba, recorrerla, pausar/reanudar y guardar; mostrar actividad resultante y métricas.
2. **GPS en segundo plano y pantalla apagada:** iniciar actividad en primer plano, mostrar notificación foreground, bloquear pantalla 20–30 minutos, desbloquear y revisar continuidad y huecos. No presentar el AVD como prueba de cobertura física.
3. **Descarga y uso offline:** con Wi-Fi descargar mapa IGN y grafo; activar modo avión, reiniciar la app, recorrer mapa y calcular ruta offline; mostrar el límite de área/zoom.
4. **Navegación:** seguir ruta importada o guardada, mostrar indicaciones/perfil, desviarse de forma segura para probar aviso/reincorporación y detener seguimiento; confirmar que la capa activa desaparece.
5. **Sensores:** enlazar dentro de SENDA un pulsómetro, sensor CSC y/o potenciómetro real, mostrar datos recibidos y una actividad guardada. Registrar marca/modelo; no inferir compatibilidad Wahoo a partir de una simulación.
6. **Guardian Mode:** con grupo y miembros de prueba, iniciar actividad con compartir desactivado; activar explícitamente para un grupo, mostrar alcance y luego detener. No usar ubicaciones o contactos reales.
7. **Notificaciones de mantenimiento:** aceptar el permiso, activar aviso y comprobar recepción del recordatorio en el dispositivo. Registrar permisos de alarma especiales que Android solicite.

Para la declaración FGS de Play, el vídeo debe mostrar el paso de usuario que inicia el caso de uso de ubicación, la notificación visible y explicar qué ve el usuario si el sistema interrumpe o retrasa el servicio.

## Instrucciones concretas para prueba del usuario

Se necesita teléfono Android real para completar las evidencias GPS/BLE. En el teléfono de prueba:

1. Instala el build candidato; abre **Mapa**, acepta ubicación precisa y notificaciones. No iniciar en una ruta peligrosa para la prueba.
2. Inicia **MTB** desde el botón de actividad; espera a que el estado GPS deje de indicar búsqueda y graba al menos 10 minutos.
3. Bloquea el teléfono durante 20–30 minutos; captura la notificación foreground sin revelar datos personales. Desbloquea, comprueba el track, pausa/reanuda y finaliza.
4. Repite con pérdida GPS controlada y con ahorro de batería. Anota cualquier aviso, hueco, reinicio o detención; no rellenes puntos faltantes.
5. Para mapas, abre **Centro de control → Mapas**, descarga una región IGN y su grafo por Wi-Fi, activa modo avión y calcula una ruta en **Rutas → Crear ruta offline**.
6. Para BLE, abre **Centro de control → Sensores Bluetooth**, añade el sensor dentro de la app y registra marca/modelo y lecturas durante una salida corta.
7. Envía los vídeos originales, modelo de móvil, versión Android y resultado de cada paso. No incluir números privados, contraseñas, OTP, códigos de grupo, domicilios ni identificadores de cuenta.

Estas pruebas las debe ejecutar una persona con el teléfono y sensores reales. La auditoría no inventa ni sustituye esos resultados.

