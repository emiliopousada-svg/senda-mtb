# Revisión de pantallas y mejoras de UX

**Fecha:** 2026-12-28
**Versión de referencia:** `0.2.153`
**Alcance:** revisión del código de interfaz y los controladores de pantalla. Las puntuaciones son una valoración cualitativa de esta revisión, no una métrica automatizada.

## Puntuación actual

| Pantalla | Valoración | Estado y mejora aplicada | Siguiente mejora recomendada |
|---|---:|---|---|
| Inicio | 8,5/10 | El objetivo semanal se puede cambiar entre 5 y 1000 km; se guarda localmente, se encola para sincronización y actualiza el progreso. | Mejorar la incorporación de usuarios sin rutas con accesos directos visibles para grabar e importar. |
| Mapa y grabación | 8,5/10 | Se muestra un aviso cuando el dispositivo queda sin conexión y se explica el uso de mapas descargados. | Validar densidad y tamaños táctiles en móviles estrechos, paisaje y uso con guantes. |
| Cockpit | 8,5/10 | «Volver al mapa» abre el panel de actividad y los controles laterales. | Decidir si el Cockpit debe seguir siendo un panel de lectura o permitir iniciar y pausar mediante controles deliberados. |
| Rutas | 7,5/10 | El planificador se denomina «Planificar ruta offline» y muestra las regiones con grafos instalados o dónde descargarlos. | Añadir estados vacíos con acciones contextuales y comprobar que la lista regional se entiende en pantallas pequeñas. |
| Comunidad | 6,5/10 | El ranking ofrece acceso directo a «Mi grupo» y dirige a Perfil si falta una sesión. | Reducir la carga inicial y completar denuncia, bloqueo y moderación con un destino y proceso operativos. |
| Estadísticas | 7,5/10 | La navegación usa «Estadísticas» y el resumen informa si el periodo no tiene salidas. | Agrupar métricas por requisitos y diferenciar con más claridad mediciones de estimaciones. |
| Perfil | 7,5/10 | La etiqueta accesible se limita a «Perfil» y no promete que ahí estén todos los ajustes. | Ordenar Cuenta, sincronización, datos deportivos y bicicleta, aclarando el alcance local/remoto de cada bloque. |
| Centro de control | 7,5/10 | El mismo nombre aparece en navegación, accesos y botones de retorno. | Presentar mapas descargados y grafos de rutas como recursos distintos, con estado y espacio usado. |
| Seguridad y SOS | 7,5/10 | El texto indica que WhatsApp o Mensajes abre un borrador, que puede contener la última ubicación conocida y que el envío es manual. | Mostrar una vista previa del mensaje y distinguir ubicación actual de ubicación anterior antes de abrir la aplicación externa. |
| Garaje | 7,5/10 | Se conserva el acceso desde Perfil y el retorno al Centro de control tiene un nombre coherente. | Explicar qué rutas contribuyen al kilometraje y resolver conflictos de sincronización con una comparación legible. |

## Cambios realizados

- Se unificaron los nombres de navegación «Centro de control» y «Estadísticas» y se corrigieron las etiquetas accesibles que no describían el destino real.
- Se añadió edición del objetivo semanal desde Inicio con validación de rango, persistencia local y sincronización de preferencias.
- Se añadió un estado vacío al resumen de Estadísticas para periodos sin salidas.
- Se explicó el comportamiento del borrador SOS tanto en el acceso rápido de Mapa como en Seguridad.
- El indicador de red del Mapa aparece cuando el dispositivo queda sin conexión.
- El estado de grafos de caminos se comprueba al entrar en Rutas y muestra las regiones instaladas o dónde descargar los grafos.
- El ranking ofrece «Abrir Mi grupo»; abre la sección de grupos con sesión o la pantalla Perfil sin sesión.
- El retorno del Cockpit vuelve al Mapa y expande el panel de actividad y los controles laterales.
- Se añadieron pruebas para el editor del objetivo, los estados vacíos, la navegación del Cockpit y los rótulos de interfaz.

## Pendientes y límites

- La app no tiene un endpoint ni un proceso operativo verificado para recibir denuncias y gestionar bloqueos/moderación de contenido comunitario. No se añadieron controles que no tuvieran un destino funcional.
- Las puntuaciones se basan en código y pruebas automatizadas; no acreditan legibilidad exterior, uso con guantes, adaptación a todos los tamaños ni comportamiento en hardware Android real.
- No se modificó el `CHANGELOG.md` de la release `0.2.153`: estos cambios pertenecen al trabajo posterior y no se presentan como parte de esa release.

## Validación registrada

- `npm test`: 1.354 aprobadas, 0 fallidas.
- `npm run test:browser`: smoke offline aprobado; inicialización sin errores de navegador.
- `git diff --check`: sin errores.
