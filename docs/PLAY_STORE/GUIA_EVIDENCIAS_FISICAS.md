# Guía de evidencias físicas para SENDA MTB

**Fecha de preparación:** 2026-12-17 · **Versión de referencia:** `0.2.141` · **Rama:** `audit/google-play-remediation-2026-12-17` · **Commit base:** `a0851e6fce8bd4d1da6b9b08fa6ff11b51302662`
**Estado:** guía; ninguna de las evidencias siguientes se ha grabado ni se presenta como realizada.

## Antes de empezar

1. Utiliza el build candidato que se vaya a probar y anota modelo del teléfono, versión Android, versión de la app, fecha, cobertura y ajustes de ahorro de batería.
2. Usa una cuenta y un grupo de prueba. No muestres correo personal, teléfonos, OTP, códigos de invitación, domicilios ni ubicaciones reales.
3. Para GPS y BLE, realiza la prueba en una zona segura y con sensores físicos. No simules resultados ni edites los vídeos para ocultar interrupciones.
4. Conserva los archivos originales. Las capturas prueban el aspecto visible; los vídeos de pantalla apagada deben grabarse con otro dispositivo.
5. La política de privacidad y la página web de eliminación aún no están publicadas/verificadas. No grabes ni entregues una URL que no cargue desde Internet.

## Fotografías y capturas

| Orden / archivo recomendado | Pantalla o función | Pasos exactos | Tipo de evidencia | Resultado que debe verse |
|---|---|---|---|---|
| `01-inicio.png` | Inicio | Abrir la app y dejar visible el dashboard, sin notificaciones ni datos personales. | Captura de pantalla del teléfono. | Inicio actual con accesos y estado de la app. |
| `02-aviso-ubicacion.png` | Divulgación destacada de ubicación | En una instalación limpia o tras borrar los datos de la app, abrir SENDA MTB antes de conceder permisos. | Captura de pantalla; no grabar credenciales. | El aviso explica el uso de ubicación y ofrece acciones explícitas «Aceptar y continuar» y «Ahora no». |
| `03-permiso-android-ubicacion.png` | Permiso de ubicación | Tras aceptar el aviso de SENDA MTB, iniciar grabación y mostrar el diálogo del sistema. | Captura de pantalla del teléfono. | Solicitud Android aparece después del aviso in-app; no conceder si no se desea realizar la prueba. |
| `04-mapa-gps.png` | Mapa y GPS | Con permiso concedido, abrir Mapa y esperar una posición real en una zona segura. | Captura de pantalla del teléfono; anotar si el GPS era físico. | Indicador GPS y posición/estado legible, sin coordenadas personales reconocibles. |
| `05-grabacion-activa.png` | Grabación | Iniciar actividad de prueba y mostrar controles, duración y métricas. | Captura de pantalla del teléfono. | Grabación activa y contador que avanza. |
| `06-seguimiento-ruta.png` | Seguimiento | Abrir una ruta de prueba, comenzar seguimiento y mostrar perfil/progreso. | Captura de pantalla del teléfono. | Ruta activa e indicaciones visibles; no sustituye la prueba de conducción. |
| `07-mapas-offline.png` | Mapas offline | Mostrar mapa y grafo descargados en Centro de control → Mapas, sin información personal. | Captura de pantalla del teléfono. | Región/estado de descarga y compatibilidad del grafo. |
| `08-estadisticas-elevacion.png` | Estadísticas | Abrir una actividad de prueba anonimizada y mostrar el gráfico de elevación. | Captura de pantalla del teléfono. | Gráfico y valores asociados a esa actividad. |
| `09-garaje-mantenimiento.png` | Garaje | Abrir bicicleta de prueba e historial/aviso, ocultando nombres o notas privadas. | Captura de pantalla del teléfono. | Datos de ejemplo y estado de mantenimiento. |
| `10-comunidad-prueba.png` | Comunidad | Abrir rutas o contenido de cuentas de prueba autorizadas. | Captura de pantalla del teléfono. | Contenido comunitario sin datos personales; no acredita moderación, que sigue pendiente. |
| `11-guardian-mode-prueba.png` | Guardian Mode | Mostrar controles con compartir desactivado; usar solo grupo/contactos de prueba. | Captura de pantalla del teléfono. | La opción de compartir permanece bajo control explícito del usuario. |
| `12-sensor-ble.png` | Sensores BLE | Conectar un sensor físico y mostrar el estado/dato recibido. | Captura de pantalla del teléfono; anotar marca y modelo. | Lectura real del sensor, no datos simulados. |
| `13-eliminacion-in-app.png` | Eliminación de cuenta in-app | Abrir Perfil → Cuenta → Eliminar cuenta; usar una cuenta de prueba y no confirmar el borrado en esta captura. | Captura de pantalla del teléfono. | Flujo y explicación de datos que se eliminan/conservan. |
| `14-eliminacion-web.png` | Recurso web de eliminación | Solo después de que el operador publique el recurso, abrir el enlace desde la app y cargar la página en un navegador sin sesión. | Captura de pantalla del navegador. | Página accesible públicamente, identificada como SENDA MTB, con camino visible para solicitar borrado. |
| `15-servicio-gps-notificacion.png` | Notificación foreground | Durante una grabación real, desplegar notificaciones sin detener la actividad. | Captura de pantalla del teléfono. | Notificación de ubicación persistente y estado de grabación. |

Las capturas `02` y `03` pueden tomarse en la misma sesión, en ese orden. No reutilices capturas de emulador como evidencia de GPS real.

## Vídeos que debes grabar

| Orden / archivo recomendado | Pantalla o función y pasos exactos | Tipo | Resultado que debe verse |
|---|---|---|---|
| `video-01-aviso-y-permiso-ubicacion.mp4` | En instalación limpia, abrir la app, leer el aviso in-app, aceptar y mostrar que la solicitud Android viene después. Repetir otra vez cancelando el aviso y comprobar que no aparece una solicitud GPS. | Grabación de pantalla del teléfono. | Consentimiento afirmativo antes del permiso; al declinar, el GPS no se solicita ni inicia. |
| `video-02-grabacion-pausa-reanudacion.mp4` | Abrir Mapa, iniciar actividad corta en zona segura, esperar fix, pausar, reanudar y finalizar. Abrir la actividad guardada. | Grabación de pantalla; el movimiento real puede narrarse sin mostrar localizaciones reconocibles. | Controles, cambio de estado, actividad guardada y métricas basadas en GPS real. |
| `video-03-gps-pantalla-apagada.mp4` | Con un segundo teléfono filmando, iniciar actividad y mostrar notificación; bloquear el teléfono principal 20–30 minutos; desbloquear y revisar la continuidad y posibles huecos. | Vídeo externo del teléfono. Complementar con captura de pantalla antes/después si ayuda. | La notificación persiste; se ve el resultado real al volver. No ocultar huecos ni afirmar garantía si hubo interrupciones. |
| `video-04-gps-segundo-plano-doze.mp4` | Repetir la grabación pasando a otra app; probar por separado con ahorro de batería activado y anotar configuración/modelo. | Vídeo externo si la pantalla se apaga; grabación de pantalla para el resto. | Estado, avisos e interrupciones observadas con ese dispositivo; no extrapolar a otros fabricantes. |
| `video-05-mapas-descarga-modo-avion.mp4` | Con Wi‑Fi descargar una región IGN y el grafo; mostrar el final de la descarga; activar modo avión, cerrar/reabrir la app y recorrer la zona descargada. | Grabación de pantalla del teléfono. | Teselas disponibles offline, límites de zoom y estado real del grafo. |
| `video-06-navegacion-y-fin.mp4` | Seguir una ruta de prueba, mostrar indicaciones/perfil, desviarse solo en zona segura para observar aviso o recálculo y detener el seguimiento. | Grabación de pantalla; usar vídeo externo si hace falta mostrar conducción sin manipular el teléfono en marcha. | Estado de navegación y desaparición de la ruta activa al detenerla. No usar el móvil mientras se conduce. |
| `video-07-sensores-ble.mp4` | Conectar sensor físico (pulsómetro, CSC o potenciómetro), mostrar modelo y lecturas; iniciar una actividad corta y revisar datos guardados. | Grabación de pantalla; enfocar el sensor con otro móvil solo si la identificación del modelo no aparece en pantalla. | Lecturas recibidas del hardware real y estado de conexión. |
| `video-08-guardian-sos.mp4` | Con cuentas de prueba y consentimiento, mostrar compartir ubicación desactivado al inicio, activarlo para el grupo de prueba y detener la actividad. Preparar un mensaje SOS y no enviarlo a un contacto real. | Grabación de pantalla; ocultar teléfonos, nombres y ubicaciones. | Alcance/estado del uso compartido y confirmación del usuario antes de abrir o enviar el mensaje. |
| `video-09-eliminacion-web.mp4` | Solo después de publicación: abrir el enlace web sin sesión, introducir una cuenta de prueba, confirmar y mostrar respuesta; borrar credenciales de pantalla/grabación. | Grabación de pantalla del navegador. | Flujo efectivo desde la web, resultado del servidor y tratamiento claro de los casos no completados. |

## Datos que debes entregar junto con las evidencias

- Originales de vídeo y capturas, sin recortes que cambien el contexto.
- Marca/modelo del teléfono, versión Android y versión/build de SENDA MTB.
- Para GPS: si había permiso preciso, si el aviso fue aceptado, duración, cobertura, modo de batería y huecos/interrupciones observados.
- Para BLE: fabricante/modelo exacto y perfil del sensor (HR, CSC o potencia).
- Para mapas: región, zoom, espacio consumido, descarga del grafo y resultado en modo avión.
- No enviar contraseñas, OTP, tokens, números privados, ubicaciones domésticas ni datos de terceros.

## No se puede verificar con las evidencias locales actuales

La auditoría no tiene teléfono físico ni acceso a Play Console o al servidor desplegado. No hay nuevas capturas ni vídeos físicos aportados. El AVD/API 36 solo validó compilación/arranque y no prueba GPS, pantalla apagada, BLE ni navegación real. La URL web de borrado y la futura URL de privacidad necesitan publicación y comprobación externa antes de grabar los pasos 14 y `video-09`.
