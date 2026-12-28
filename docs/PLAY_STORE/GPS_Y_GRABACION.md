# GPS, grabación y seguimiento

**Auditoría:** 2026-12-17 · **Versión:** `0.2.141` · **Rama de trabajo:** `audit/google-play-remediation-2026-12-17` · **Base:** `a0851e6fce8bd4d1da6b9b08fa6ff11b51302662`
**Actualización documental:** 2026-12-25 · **Versión actual contrastada:** `0.2.153`

> La auditoría inicial y la actualización de `0.2.146` son registros históricos. El seguimiento de `main` del 2026-12-20 describe `0.2.150`; esta ficha conserva ese corte histórico. Para los cambios de `0.2.153`, consultar las [notas de la release](../RELEASE_NOTES_0.2.153.md) y el [análisis GPS](../GPS_BACKGROUND_OFFLINE_ANALYSIS.md).

## Seguimiento — 2026-12-20

- **Observación del usuario:** la grabación funciona en segundo plano, sin datos móviles y con la pantalla apagada si espera antes de salir a que el GPS tenga buena cobertura; empezar a moverse inmediatamente puede causar una grabación fallida/incompleta. No se aportó GPX, Logcat ni modelo/versión del teléfono, por lo que queda como resultado reportado y no como prueba reproducible adjunta.
- **Causa compatible confirmada en código:** `startRecording()` inicia inmediatamente cronómetro y sesión; el filtro `onPos()` no añade al track fixes con precisión superior a 30 m. El servicio puede estar activo y guardar en SQLite posiciones que luego no forman parte del GPX.
- **Mejora aplicada:** se extendió a 120 s el margen del watchdog antes de recibir el primer fix (45 s después de recibir posiciones), y se añadió `bestAccuracyM` a los diagnósticos agregados sin coordenadas. Esto no bloquea la grabación ni asegura calidad GNSS.
- **Recomendación de uso y evidencia:** en exterior y con vista despejada del cielo, abrir Mapa y activar GPS desde su control; aceptar el aviso de ubicación y el permiso Android si se solicitan. Volver a Inicio y esperar hasta que el estado llegue al menos a «Aceptable» (2 de 4 barras; la interfaz clasifica así la precisión reportada de hasta 20 m) y se estabilice antes de salir. El control de Mapa no muestra las cuatro barras. «Débil» (1 barra) no es un umbral fiable para empezar: aunque el track acepta fixes hasta 30 m, su precisión puede empeorar y dejar huecos iniciales. Esta recomendación no garantiza calidad GNSS. Para validar el síntoma, comparar una grabación iniciada tras esperar señal con otra iniciada inmediatamente, conservando GPX y Logcat anonimizado. El modo avión no desactiva necesariamente el GNSS, pero puede afectar la adquisición asistida.

## Seguimiento de remediación — 2026-12-17

- Se añadió en [app/gps.js](../../app/gps.js) un aviso destacado de ubicación con botones separados para aceptar o declinar, previo al acceso GPS y al permiso Android. El consentimiento aceptado se guarda localmente con versión; si se declina, la app no abre el watcher ni inicia grabación.
- La comprobación se aplica también al recentrado del mapa, al SOS de ubicación reciente y al diagnóstico nativo. No se modificó ningún permiso, servicio ni configuración Android.
- Pruebas: `gps-location-settings.test.js` y `safety.test.js`; junto a pruebas de borrado: 48/48 aprobadas. Suite completa: 1.246/1.246; build Android debug correcto.
- **Pendiente físico:** primera instalación, lectura/aceptación y declinación, solicitud precisa Android, GPS real, servicio foreground, segundo plano y pantalla apagada. No se ha conectado un teléfono ni se afirma continuidad de GPS.

## Actualización incremental — 2026-12-18 · 0.2.146

- En el primer inicio de Android, un aviso opcional explica cómo encontrar el ajuste de batería de SENDA MTB y permite abrir los ajustes de la aplicación. El usuario debe elegir manualmente «Permitir actividad en segundo plano» o «Sin restricciones» si el dispositivo ofrece esas opciones. La app no cambia el ajuste; las etiquetas varían por fabricante, puede aumentar el consumo y no garantiza que Android mantenga la grabación. Si el diálogo no puede mostrarse, el aviso puede reintentarse. La explicación de implementación también figura en [app/README.md](../../app/README.md).
- En el mapa, el control GPS indica con cian y halo cuándo el seguimiento está activo. El control de orientación usa el mismo indicador para «dirección de la ruta»; «Norte arriba» aparece inactivo. El estilo refleja estado de interfaz, no confirma precisión ni disponibilidad de GPS.
- La interfaz mantiene visible «Finalizar» cuando no hay grabación, en cuyo caso permanece deshabilitado. SOS mantiene un tratamiento visual destacado.
- Sin una ubicación GPS válida, el mensaje SOS informa que no hay ubicación conocida y omite el enlace de mapa.
- Suite automatizada: 1.323 pruebas aprobadas; smoke offline del navegador, build web de producción, sincronización Capacitor y `assembleDebug` correctos. No se han realizado pruebas físicas de esta actualización; siguen pendientes pantalla apagada, Doze y restricciones de fabricante.

## Arquitectura localizada

| Función | Componente | Evidencia / estado |
|---|---|---|
| Inicio, pausa, auto-pausa, reanudación y guardado | [app/recording.js](../../app/recording.js) | IMPLEMENTADO; lógica de ciclo de vida cubierta por [tests/recording-lifecycle.test.js](../../tests/recording-lifecycle.test.js). |
| Lectura y filtros GPS en JS | [app/gps.js](../../app/gps.js) | IMPLEMENTADO; calcula/valida fixes para el flujo compartido de actividad y navegación. |
| Puente entre WebView y Android | [app/native-gps.js](../../app/native-gps.js), [SendaLocationPlugin.kt](../../android/app/src/main/java/com/emiliopousada/sendamtb/SendaLocationPlugin.kt) | IMPLEMENTADO; lecturas secuenciadas, confirmación y reconciliación del borrador. |
| FGS y Fused Location Provider | [SendaLocationService.kt](../../android/app/src/main/java/com/emiliopousada/sendamtb/SendaLocationService.kt) | IMPLEMENTADO; tipo `location`, prioridad alta, actualizaciones configuradas a 1 s, notificación persistente y `START_STICKY`. |
| Cola durable de posiciones | [SendaLocationStore.kt](../../android/app/src/main/java/com/emiliopousada/sendamtb/SendaLocationStore.kt) | IMPLEMENTADO; SQLite local, secuencia por fix y eventos pendientes hasta confirmación JS. |
| Wake lock | [SendaCpuWakeLock.kt](../../android/app/src/main/java/com/emiliopousada/sendamtb/SendaCpuWakeLock.kt) | IMPLEMENTADO; mantiene CPU despierta mientras el seguimiento está activo. Supone consumo adicional y no neutraliza Doze ni políticas del fabricante. |
| Recuperación del watcher en segundo plano | [app/gps-background.js](../../app/gps-background.js) | IMPLEMENTADO como camino de recuperación/fallback; puede mostrar aviso y recuperación limitada. No implica que Android permita relanzar el FGS desde cualquier estado. |

La documentación de contrato existente es [docs/GPS_NATIVE_CONTRACT.md](../GPS_NATIVE_CONTRACT.md) y el estado Android previo está en [docs/ANDROID_NATIVE_DEVICE_AUDIT.md](../ANDROID_NATIVE_DEVICE_AUDIT.md). Ambos deben leerse teniendo en cuenta que sus metadatos reflejan una versión anterior.

## Ciclo observado en código

1. La app muestra primero el aviso de uso y espera una acción afirmativa; si se declina, no inicia acceso GPS.
2. Tras aceptación, pide ubicación y comprueba que el proveedor esté habilitado.
3. Inicia el servicio cuando el usuario inicia grabación o seguimiento desde la app.
4. Android publica una notificación foreground y guarda fixes en SQLite.
5. JavaScript consume los eventos por secuencia, actualiza borrador/track y confirma el lote procesado.
6. Pausa manual detiene adquisición para la grabación. La navegación puede seguir activa cuando la ruta continúa en seguimiento.
7. La auto-pausa se basa en movimiento confirmado; no debe confundirse un hueco de señal con una parada real.
8. El watchdog permite hasta 120 s para el primer fix y detecta silencio durante 45 s después de recibir posiciones; el seguimiento sin grabación también vigila la ausencia prolongada de heartbeat JS (15 min). Conserva eventos y comunica el error/estado en vez de fabricar coordenadas.
9. Una parada explícita desde la notificación no debe reiniciar silenciosamente el servicio.

Los detalles de garantías de la cola, checkpoint, límites y transiciones están en el contrato de GPS. Las pruebas unitarias no demuestran callbacks puntuales con pantalla bloqueada.

## Permisos y límites Android

El manifest fuente [AndroidManifest.xml](../../android/app/src/main/AndroidManifest.xml) declara ubicación coarse/fine, `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_LOCATION`, `POST_NOTIFICATIONS` y `WAKE_LOCK`. No declara `ACCESS_BACKGROUND_LOCATION`. `BLUETOOTH_SCAN` y `BLUETOOTH_CONNECT` son para sensores, no ubicación.

La implementación está orientada a iniciar el FGS desde una acción visible del usuario. La continuación durante el uso de otra app o con la pantalla apagada depende de permisos concedidos, restricciones del sistema, energía y fabricante. No se debe presentar `START_STICKY` como garantía de reinicio: un force-stop, revocación de permisos, apagado o limitación del fabricante puede detener la sesión.

El servicio permite hasta 120 s sin ningún fix antes de reconfigurar la solicitud inicial; después de recibir un fix, el silencio de 45 s vuelve a activar el watchdog. El filtro del track acepta solo precisión de 30 m o mejor. Una notificación de grabación activa o un watcher iniciado no prueban que ya exista un punto fiable en el GPX.

La política de FGS de Play requiere declarar el tipo `location`, su finalidad, los efectos si se retrasa/interrumpe y un vídeo que demuestre el flujo. Estado de esa presentación: **EXTERNO / PENDIENTE**; véase [CHECKLIST_PLAY_STORE.md](CHECKLIST_PLAY_STORE.md).

## Verificación realizada

- Auditoría base: `npm test` registró 1.236 aprobadas, 0 fallidas. La suite reejecutada tras la remediación registró 1.246/1.246; véase [PRUEBAS_FUNCIONALES.md](PRUEBAS_FUNCIONALES.md).
- Build debug actual: `:app:assembleDebug` completó correctamente.
- Se instaló y lanzó la app en el AVD `mtb_test`, Android API 36 x86_64. Se verificó que se puede capturar la pantalla Inicio. El emulador no proporciona evidencia de un trayecto GPS real y no se usó para simular una prueba de campo.
- Sin teléfono Android físico conectado. No se probaron permisos runtime en hardware, pérdida real de GPS, Doze, fabricante, batería, navegación ni pantalla apagada.

## Pruebas físicas pendientes

Realizar con un teléfono Android real y anotar marca/modelo, versión Android, nivel de batería y ajustes de ahorro:

1. **Permisos y primer fix:** en instalación limpia, abrir SENDA MTB y registrar el aviso de ubicación; probar «Ahora no» y verificar que no inicia GPS. Reabrir/solicitar GPS desde Mapa, aceptar el aviso, luego aceptar ubicación precisa/notificaciones Android; iniciar actividad de prueba y esperar un fix. Comprobar denegación del permiso por separado.
2. **Grabación normal:** recorrer una ruta de al menos 10 minutos; verificar que el contador y track evolucionan y que al finalizar se guarda una actividad. Registrar si se ven saltos o segmentos desconocidos.
3. **Pantalla apagada:** iniciar grabación, bloquear el teléfono durante 20–30 minutos y volver a abrir. Grabar la notificación GPS persistente antes y después; comparar la continuidad de puntos y tiempos. No asumir precisión por un icono de estado.
4. **Segundo plano/Doze:** con grabación activa, cambiar a otra app, esperar con pantalla apagada y repetir con ahorro de batería activado. Registrar si el sistema pausa/interrumpe; no desactivar optimizaciones como única prueba.
5. **Pausa/reanudación:** probar pausa manual y reanudación; después probar auto-pausa tras detenerse y reanudar movimiento. Verificar que la pausa no conecta puntos con una línea falsa.
6. **Primer fix y pérdida de señal:** para restablecer cada ensayo, finalizar la grabación previa, mantener SENDA en primer plano, desactivar la ubicación del sistema Android durante al menos 20 segundos y confirmar que SENDA indica GPS desactivado/sin señal; volver a activarla y registrar el estado en Inicio antes de iniciar. Este paso restablece el estado observable de la app, pero no demuestra que el receptor GNSS haya perdido datos asistidos ni garantiza un arranque frío. En el ensayo de espera, quedarse quieto hasta «Aceptable» (2 de 4 barras), iniciar la grabación y solo entonces empezar a moverse; en el ensayo inmediato, iniciar mientras aún busca y salir sin esperar. Registrar si la app mostraba búsqueda o ya tenía una posición disponible al pulsar «Iniciar»; si no se puede determinar, anotar el estado como desconocido. No inferir un arranque frío o caliente solo por el indicador. Comparar GPX y `bestAccuracyM`/intervalos de Logcat. Probar pérdida de señal en un lugar seguro y documentar huecos. No force-stopear una salida real sin aceptar que esa prueba puede interrumpirla.
7. **Seguimiento:** iniciar una ruta guardada/importada, comprobar dirección, perfil y aviso de desvío; terminar seguimiento y confirmar que desaparece el trazado activo.
8. **Detención explícita:** comprobar parada desde la notificación y retorno a la app, que se muestra el error y que no se reinicia sin acción explícita.
9. **Recreación controlada del proceso y cola:** en una prueba técnica corta, no durante una salida real, simular una terminación del proceso iniciada por Android (no usar «Forzar detención»), volver a abrir SENDA y comprobar el estado de sesión, la recuperación del borrador y que la cola SQLite se procese sin pérdida ni duplicados. Registrar si Android no recrea el servicio automáticamente; `START_STICKY` no garantiza ese comportamiento en todos los fabricantes.

No enviar una captura de pantalla como sustituto del vídeo para el FGS si Play solicita vídeo. Un vídeo de revisión debe enseñar la acción del usuario que inicia la ubicación, la notificación foreground y el comportamiento visible ante una interrupción.

