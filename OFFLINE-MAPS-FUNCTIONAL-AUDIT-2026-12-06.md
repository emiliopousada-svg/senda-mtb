# Auditoría funcional de mapas offline — 6 de diciembre de 2026

## Alcance

Revisión de la descarga y lectura de teselas IGN, caché offline, proxy de grafos de routing en el Service Worker y pruebas asociadas. Los archivos revisados coinciden con `main` al inicio de la auditoría. No se inspeccionó la cobertura real de los grafos publicados ni se realizaron pruebas en dispositivos Android físicos.

## Hallazgos y soluciones

### 1. Cancelar descargas de grafos no detenía la petición proxificada

- **Prioridad:** media; impacto en funcionalidad y consumo de datos.
- **Ubicación:** `sw.js`, función `routingGraphNetworkFirst`.
- **Evidencia:** el Service Worker construía una petición nueva hacia PocketBase sin transferir `req.signal`. Al cancelar la descarga, el navegador cancelaba la petición original, pero la petición hacia PocketBase seguía activa. Se reprodujo localmente: `req.signal.aborted` era `true` y la señal de la petición upstream seguía en `false`.
- **Impacto:** una descarga cancelada podía seguir transfiriendo datos y poblar la caché del Service Worker después de la cancelación.
- **Solución aplicada:** propagar `req.signal` a la petición upstream y volver a propagar `AbortError` sin responder desde caché.
- **Regresión cubierta:** prueba que cancela una descarga, comprueba la señal upstream y verifica que no se lea la caché como fallback.

### 2. Búsqueda de teselas de respaldo con transacciones IndexedDB seriales

- **Prioridad:** media; riesgo de lentitud en dispositivos móviles y cuando falta el nivel de zoom exacto.
- **Ubicación:** `app/offline-maps.js`, `getOfflineTile` y búsqueda de ancestros.
- **Evidencia:** cada lectura consultaba por separado la tesela descargada y la caché automática. La búsqueda de un padre descendía nivel por nivel de forma serial; en el peor caso realizaba hasta 24 transacciones por tesela visible.
- **Impacto:** al faltar varios niveles de zoom, la carga de un conjunto de teselas del mapa podía sufrir retrasos acumulativos.
- **Solución aplicada:** consultar ambas tiendas de IndexedDB en una sola transacción y buscar candidatos de zoom en un único lote por tesela.
- **Regresión cubierta:** verifica que la búsqueda de niveles candidatos se realiza mediante un solo lote y elige el ancestro más cercano disponible.

## Riesgos revisados sin defecto crítico confirmado

- **Disponibilidad de mapas sin cobertura guardada:** los huecos muestran error de tesela; existe fallback a teselas IGN de menor zoom cuando están guardadas. No se encontró una reproducción que rompa el resto del mapa o la grabación.
- **Almacenamiento:** las descargas regionales y los grafos imponen límites de teselas/tamaño y consultan la cuota disponible; el navegador puede tener cuotas dinámicas, por lo que la operación sigue tratando `QuotaExceededError`.
- **Actualización del Service Worker:** las cachés del motor se mantienen separadas del shell y las pruebas confirman que el routing offline sobrevive a una actualización.
- **Catálogo de routing en producción:** comprobado el 6 de diciembre de 2026: `GET https://mtbpro.ddns.net/api/mtb/navigation/graphs/catalog.json` respondió HTTP 404. El hook existe en el repositorio, pero los datos de grafos/catalogo se despliegan fuera de él; no hay `pb_public/routing-graphs/` en este checkout. Por tanto, en este servidor no se puede instalar un grafo y el recálculo de rutas offline no está operativo hasta desplegar hook y catálogo. El mapa base de teselas IGN es independiente y puede seguir funcionando.
- **Cobertura de routing tras el despliegue:** no verificada; depende de los manifiestos y grafos publicados. Probar en cada región recorridos reales que crucen bordes de cobertura.
- **Rendimiento de grafos grandes:** la revalidación SHA-256 de archivos cacheados es secuencial. No se halló un fallo funcional, pero falta medir el tiempo de instalación/reanudación en dispositivos modestos y con el catálogo de producción.
- **Prueba física pendiente:** probar visualización offline, cambio de conectividad, cancelación de descarga y recálculo local en Android/WebView, incluyendo cierre y reapertura de la app.

## Riesgos pendientes, de menor a mayor complejidad

1. **Mensajes accionables ante catálogo ausente — corregido localmente.** Si el endpoint devuelve 404, la app informa que el catálogo no está publicado para ese servidor. Prueba de regresión añadida.
2. **Persistencia y cuota en dispositivo — mitigado, no garantizado.** La app mide cuota y conserva escrituras confirmadas si la cuota se agota; IndexedDB/Cache Storage pueden ser desalojados por el sistema. Verificar comportamiento real de cuota y retención en Android. No se solicita almacenamiento persistente automáticamente porque el permiso/cuota depende del runtime y no puede garantizarse.
3. **Servicio de grafos — bloqueado por despliegue externo.** La app ya admite una base independiente con `MTB_GRAPH_SERVER` (por ejemplo, `https://mtbpro.ddns.net/graphs`), pero no está habilitada por defecto ni se ha publicado una release con esa URL. Desplegar el PocketBase separado, el hook y el catálogo/manifiestos/teselas bajo `pb_public/routing-graphs/`; asegurar que el proxy elimina `/graphs` y solo expone GET de paquetes. Repetir los GET públicos de catálogo y manifiesto y exigir HTTP 200 antes de habilitar la variable en una release.
4. **Cobertura de cada región — requiere datos y prueba de campo.** Después del punto 3, descargar cada grafo y calcular rutas representativas tanto en interior como cruzando sus límites.
5. **Validación final en Android — más compleja.** En varios dispositivos/WebView comprobar teselas ya descargadas, cambios online/offline, cancelar/reanudar, cuota baja, cierre/reapertura y recálculo local. Registrar modelo, versión Android/WebView, espacio libre y tamaño de grafo.

## Validación

- `node --test tests/offline-maps.test.js tests/offline-route-graphs.test.js tests/service-worker.test.js tests/route-following.test.js`: 82 pruebas aprobadas tras los cambios.
- `npm test`: 1.069 pruebas aprobadas, 0 fallos.
- `npm run build`: correcto; bundle web generado y sincronización Capacitor Android completada.
- `npm run test:browser`: smoke test offline aprobado.
- `git diff --check`: correcto.

## Conclusión

No se confirmó un fallo crítico que inutilice los mapas o detenga la grabación. Se corrigieron dos defectos de prioridad media: cancelación incompleta de descargas de routing y lecturas IndexedDB excesivamente seriales al buscar teselas de respaldo. La cobertura de grafos de producción y la validación en dispositivos reales siguen siendo tareas operativas pendientes.

El PocketBase independiente no se ha desplegado ni se ha accedido al NAS. Container Manager reportó múltiples archivos Compose y no pudo resolver el Dockerfile; verificar el contexto y el nombre del archivo en DSM antes de reintentar. No se debe cambiar la configuración de producción hasta que el proxy y los endpoints de solo lectura hayan sido comprobados.

## Addendum de evidencia posterior — 17 de diciembre de 2026

La conclusión sobre HTTP 404 arriba corresponde a la consulta del **6 de diciembre** y se conserva como registro histórico. En una consulta pública posterior, el **17 de diciembre de 2026**, GET del catálogo `https://mtbpro.ddns.net/api/mtb/navigation/graphs/catalog.json` y del manifiesto de Galicia devolvieron HTTP 200. HEAD de `graph.tar`, `config.json` y una tesela `.gph` también devolvieron HTTP 200. La ruta alternativa bajo `/graphs/api/...` respondió 404.

Esto rectifica el estado observado del catálogo en esa fecha, pero no demuestra descarga íntegra, instalación en el teléfono, cálculo offline, cobertura regional ni capacidad concurrente. La app solicita archivos individuales del manifiesto y valida SHA-256; no descarga ni extrae `graph.tar`. No se hizo prueba de carga. El detalle de tamaños, límites, cancelación y estimaciones está en [docs/PLAY_STORE/MAPAS_Y_OFFLINE.md](docs/PLAY_STORE/MAPAS_Y_OFFLINE.md).
