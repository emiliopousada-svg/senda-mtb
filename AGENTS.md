# SENDA MTB — Instrucciones para Codex

## Reglas generales
- Responder y documentar en español.
- Priorizar estabilidad, seguridad, privacidad y funcionamiento offline.
- Android es la plataforma prioritaria.
- No recuperar funcionalidades descartadas ni referencias a entrenamiento indoor.

## Git
- Nunca trabajar directamente en main.
- Comprobar rama y git status antes de modificar código.
- No ejecutar reset --hard, clean, restore ni sobrescribir archivos sin autorización.
- No hacer push, merge ni crear PR sin autorización.
- Preservar todos los cambios existentes.
- No cambiar de rama sin comprobar antes el estado.

## Arquitectura
- JavaScript, HTML, CSS y Capacitor 8.
- PocketBase como backend.
- Valhalla para cálculo de rutas.
- Leaflet para cartografía.
- IndexedDB para datos locales.
- Servicios nativos Android para GPS en segundo plano.
- BLE para sensores.
- DEM para perfiles de elevación.

## Funcionalidades críticas
- Grabación GPS fiable con pantalla apagada.
- Recuperación de grabaciones interrumpidas.
- Asignación correcta de rutas a cuentas.
- Aislamiento de datos entre usuarios.
- Funcionamiento offline.
- Mapas y navegación offline.
- Sincronización segura al recuperar conexión.
- Protección de Guardian/SOS y sensores BLE.

## Desarrollo
- No actualizar dependencias, Gradle o Capacitor sin justificación.
- No introducir dependencias innecesarias.
- No eliminar compatibilidad existente.
- No registrar coordenadas GPS, credenciales ni datos personales.
- Añadir pruebas para cada corrección relevante.

## Validación
- Ejecutar pruebas relacionadas con cada cambio.
- Ejecutar npm test antes de terminar cambios funcionales.
- Comprobar compilación Android si se modifica código nativo.
- Informar de errores y limitaciones.
- Nunca afirmar que una prueba se ha ejecutado si no se ha ejecutado.

## Forma de trabajar
- Cambios pequeños y verificables.
- Explicar brevemente qué se va a modificar.
- No hacer refactorizaciones ajenas al objetivo.
- No ocultar errores ni simplificar pruebas.
- Resumir archivos modificados, pruebas y riesgos pendientes.