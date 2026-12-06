# Contraste de hallazgos — 4 de diciembre de 2026

## Alcance

Documento contrastado: `Senda_MTB_Hallazgos_Auditoria_2026-12-04.docx`.
Código revisado: checkout de trabajo sobre `release/0.2.107`, commit base `30b8cd0`, con las correcciones locales documentadas en este archivo.
Método: contraste estático, pruebas automatizadas y validación de build. Los riesgos que requieren teléfono, NAS, usuarios reales o el servidor desplegado no se presentan como corregidos.

## Correcciones aplicadas

| Hallazgo | Veredicto actual | Evidencia |
|---|---|---|
| STA-001 / STA-002 / STA-003 | **Corrección parcial** | FTP y FC máxima siguen siendo configurables y se muestran como provisionales/estimados en estadísticas. |
| STA-002 · mezcla de zonas | **Corregido** | Las zonas muestran por separado tiempo de sensor y estimado, con barra bicolor y texto diferenciado. |
| STA calorías MET fijo | **Corregido** | Las actividades con potencia medida usan trabajo mecánico acumulado; las rutas sin potencia mantienen MET como alternativa. |
| BLE-001 | **Corregido** | Pulso y potencia ahora se borran visualmente al superar los cinco segundos sin lectura; velocidad y cadencia mantienen su comportamiento existente. |
| RTE-001 | **Corregido parcialmente** | GPX exporta/importa pulsaciones, cadencia (incluido cero) y potencia. Queda verificar una ronda completa exportación-importación-reexportación en archivos reales. |
| RTE-002 | **Corregido en exportación** | GPX/TCX rechazan coordenadas inválidas, omiten altitudes fuera de rango y conservan los puntos válidos; la importación limita la validación a los rangos geográficos principales. |
| UX-001 | **Corregido** | Las métricas inferiores y la métrica ampliada tienen foco y activación por teclado. |
| UX-004 | **Corregido** | La navegación principal mantiene `aria-current="page"` al cambiar de sección. |
| UX-003 | **Corregido** | Estadísticas, cierre comunitario y navegación secundaria usan objetivos táctiles mínimos de al menos 44 px. |
| UX-005 | **Corregido** | Se añadió una política global CSS para reducir duración de animaciones/transiciones con `prefers-reduced-motion`. |
| SEC-001 | **Hallazgo verazmente matizado** | El token web ya no se guarda en `localStorage`: usa `sessionStorage` y migra/elimina el legado. Sigue accesible a JavaScript del mismo origen. |
| A-002 / A-003 | **Corregidos documentalmente** | `ARCHITECTURE.md` describe `MTBAppState`, `route-engine`, `app-state` y `sync-outbox`. |
| Actividades indoor con sensores | **Corregido** | `analyzeRoute()` procesa `sensorSamples` de indoor con intervalos válidos, máximos, promedios y zonas medidas. |

## Hallazgos de veracidad suficiente

| IDs | Estado | Razón |
|---|---|---|
| A-001 | **Observación válida** | El repositorio conserva estado global y scripts concatenados; no se confirmó un defecto funcional concreto. |
| AUTH-001 | **Controlado por diseño** | Existe degradación a cierre local y aviso; la revocación efectiva sigue dependiendo del despliegue. |
| GPS-002, BLE-003, AND-001, AND-003, GAR-005, INT-002 | **Pendientes de campo** | No pueden cerrarse desde inspección estática ni tests JS. |
| MAP-002, MAP-003, MAP-004 | **Pendientes operativos** | La separación y el despliegue real de cartografía/routing dependen de servidor y dispositivo. |
| COM-001, COM-003, COM-004, COM-005 | **Validación parcial** | Existen recorte, privacidad, hooks y cálculo servidor, pero moderación real, recorridos reales y despliegue live no están certificados localmente. |
| SYN-001 a SYN-006 | **Persisten como riesgos** | Las pruebas cubren partes de cola y recuperación, pero no se verificaron idempotencia ni conflictos con dos dispositivos reales. |
| SEC-002 a SEC-007 | **Persisten o requieren producción** | CSP, cabeceras, reglas, EXIF histórico y despliegue no pueden certificarse solo desde el repositorio. |
| INT-001, INT-003, INT-004 | **Pendientes de integración/operación** | Workflow, recorridos end-to-end y secretos staging siguen siendo controles operativos. |
| GAR-001 a GAR-004, GAR-006 | **Observaciones de producto o cobertura** | GAR-004 quedó cerrado por confirmación; los demás no requieren corrección inmediata sin decisiones de UX/datos. |
| GPS-001 | **Veraz / diseño actual** | La auto-pausa permanece desactivada y conserva helpers; no debe activarse accidentalmente. |
| GPS-003 | **Pendiente de campo** | Los filtros pueden variar por móvil, terreno y entorno. |
| BLE-002 | **Prueba incompleta** | El BLE tiene límites de protocolo; se necesita ampliar cobertura sin cambiar protocolos probados. |
| BLE-004 | **Mejora de configuración** | Circunferencia configurable ya existe; necesita ayuda clara y validación por dispositivo, no una corrección automática riesgosa. |
| COM-002 | **Pendiente real** | La ubicación live tiene caducidad y opt-in, pero no se verificó en red/NAS/móvil. |
| PB-001, PB-003, COM-004, GAR-004 | **Cerrados por confirmación del usuario** | Se acepta el estado confirmado del usuario sin afirmar una comprobación independiente adicional. |
| SEC-003 | **Parcialmente abierto** | Hooks/migrations pueden estar al día sin probar todas las reglas activas de colección. |
| PB-002, PB-004 | **Documentación/validación pendiente** | Las reglas reales y el borrado de cuenta requieren inspección de instancia o staging autorizado. |
| SEC-006 | **Observación válida** | Reducir CSP sin inventario desplegado puede romper proveedores legítimos. |
| UX-002 | **Observación válida** | Se requieren decisiones visuales y auditabilidad con dispositivos; no se aplica una corrección masiva sin pruebas visuales. |
| UX-003, UX-005 | **Corregidos** | Se aplicaron objetivos táctiles de 44 px y movimiento reducido global sin alterar flujos funcionales. |
| UX-004 | **Corregido** | Estadísticas ya mantenían `aria-current`; navegación principal ahora lo mantiene también. |

## Hallazgos LOW y INFO

Los LOW de documentación, precisión de GPS, moderación, garaje, cobertura Android, sincronización, privacidad de fotos y UX se mantienen como observaciones o mejoras cuando su validación depende de datos reales, política de producto o entorno.

Los INFO de PocketBase, mapas externos, recálculo comunitario, Android y GPX se contrastaron contra el código. Los positivos se conservan; los pendientes no se alteraron porque introducirían comportamiento de red, privacidad o hardware sin evidencia de dispositivo.

## Validación

Se ejecutaron pruebas focalizadas de estadísticas, sensores, navegación, GPX/TCX, actividades indoor, grabación y mapas offline. La suite completa finalizó con **1023 pruebas aprobadas, 0 fallos y 0 canceladas**. `npm run build` completó la preparación web y la sincronización de Capacitor.

Los cambios quedaron preparados en el PR **#61**, rama `release/0.2.110`, commits `9a45996` y `257aac1`. La integración sigue esperando sus checks finales en GitHub antes de fusionarse en `main`.
