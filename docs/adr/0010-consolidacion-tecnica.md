# 0010. Consolidación técnica previa a P0

Decisión del 2026-12-15. Las pruebas se ejecutan en local con PostgreSQL y sin credenciales de redes sociales.

## Base de ejecución

Se conservan un paquete, dos procesos, CommonJS, resolución NodeNext y compilación con Nest CLI. El entorno fija Node.js 24.24.0, pnpm 10.34.5, NestJS 12.6.3, TypeScript 6.0.3 y PostgreSQL 17.12. Vite+ 1.10.0 y Fallow 3.57.0 verifican el código. La espera de cuatro días configurada en el entorno de pnpm excluyó NestJS 12.7.0 durante esta revisión.

TypeScript 7.0.2 compiló la prueba y emitió metadatos de decoradores. El cargador de Nest CLI 12.0.15 exige `getParsedCommandLineOfConfigFile`, ausente en la API del paquete probado. Para actualizar, repetir el build con Nest, la inyección de dependencias, el arranque de API y worker y las pruebas sobre el código emitido.

## Fastify y MCP

Conservamos Fastify. La [prueba de transporte](../../test/integration/transports.test.ts) usa el mismo caso de uso compilado de readiness, PostgreSQL, una credencial efímera y validación Zod. El cliente y el servidor oficiales MCP 2.5.0 con el adaptador Node 2.1.2 funcionan en ambos adaptadores de Nest. La prueba fija la revisión moderna `2026-07-28`, rechaza el modo heredado y comprueba `tools/list`, `tools/call`, datos estructurados y rechazo de credenciales. La herramienta solo existe durante la prueba. El middleware de prueba recibe directamente el flujo HTTP de MCP. P0 debe imponer sus propios límites, validar el origen y comprobar la identidad y el entorno por petición.

Con PostgreSQL preparado, `pnpm stack:benchmark` ejecuta cuatro rondas por adaptador, alternando el orden por pares. Cada canal calienta con 40 solicitudes y mide 400 en lotes de ocho. Se ejecutó el comando dos veces. La tabla muestra para cada ejecución la mediana de los percentiles de sus cuatro rondas en milisegundos, con cliente y servidor en el mismo proceso del host y PostgreSQL en Docker.

| Ejecución | Adaptador NestJS 12.6.3 | REST p50 | REST p95 | MCP p50 | MCP p95 |
| --------- | ----------------------- | -------: | -------: | ------: | ------: |
| 1         | Fastify                 |    0,746 |    1,014 |   1,975 |   4,065 |
| 1         | Node                    |    0,760 |    1,146 |   1,863 |   3,532 |
| 2         | Fastify                 |    0,708 |    0,942 |   1,854 |   4,240 |
| 2         | Node                    |    0,709 |    0,945 |   1,895 |   4,480 |

La ventaja de Node en MCP desapareció al repetir la prueba. En la segunda ejecución los tiempos de REST fueron prácticamente iguales. Esta carga corta incluye una consulta a PostgreSQL y excluye permisos persistentes, OAuth, multipart y redes sociales. Reconsiderar el cambio solo con tráfico representativo y las comprobaciones del [TRD](../TRD.md#11-adapter-http-y-criterio-de-revisión). Los tiempos son orientativos y quedan fuera de los criterios de CI.

## Entrega durable

La [prueba de pg-boss 12.41.0](../../test/integration/queue.test.ts) usa un esquema temporal en la base de pruebas. Con `fromDrizzle(tx, sql)` la intención y el trabajo se confirman juntos. Una segunda conexión solo puede reclamar el trabajo después del commit. Un fallo forzado revierte ambas escrituras.

Se mantiene el outbox del TRD para recuperar entregas. Antes de habilitar el worker hay que separar los permisos de migración, probar entregas repetidas y comprobar la recuperación tras una caída. Ante un resultado incierto después del envío, el destino queda en `unknown` hasta reconciliarlo. El SDK MCP y pg-boss son dependencias de desarrollo mientras solo se utilicen en pruebas.

## Contratos y observabilidad

Los [esquemas Zod](../../src/modules/operations/interfaces/health.schemas.ts) de las respuestas de salud alimentan el controlador y el [generador OpenAPI 3.1.1](../../scripts/openapi.mjs). El generador declara rutas, códigos y nombres de operación explícitos. `pnpm openapi:generate` produce `dist/openapi.json`. El siguiente build limpia el archivo.

El validador de Scalar (`@scalar/openapi-parser` 0.29.35) aceptó el documento sin errores. Se probó Hey API 0.99.0 en un directorio temporal con `openapi-ts -i openapi.json -o sdk`. El cliente compilado con TypeScript 6.0.3 llamó a ambas rutas de salud y obtuvo HTTP 200. También recibió el error estructurado `503 not_ready` al simular una base inaccesible. Antes de publicar el SDK oficial, probar también autenticación, errores tipados, idempotencia, paginación y archivos con las rutas de producto.

Los [histogramas OpenTelemetry](../../src/observability/metrics.ts) miden duración HTTP y de la consulta de salud en segundos. Se usa la plantilla de ruta y se omiten identificadores, credenciales y cuerpos. Un exportador en memoria verifica las etiquetas durante las pruebas. En ejecución normal no se instala un exportador.

## Componentes adicionales

- **Hey API y Scalar.** Evaluar su incorporación al publicar el contrato de producto. El cliente generado queda como prueba de viabilidad. Scalar podrá mostrar la referencia cuando existan operaciones para desarrolladores y ejemplos revisados.
- **Testcontainers.** Mantener Compose y las bases separadas. El contenedor de desarrollo funciona sin socket Docker. Reconsiderar si la ejecución paralela en CI necesita instancias efímeras por suite.
- **Sentry.** Decidir el destino de errores y trazas al preparar el despliegue, tras comprobar redacción de datos, retención y coste. Mantener Pino y las métricas actuales.
- **sharp y FFmpeg.** Probar sharp en P0 para orientación, perfil de color y eliminación de metadatos privados. Reservar FFmpeg para el alcance de vídeo con procesamiento aislado y límites de recursos.
- **Temporal.** Revisarlo si los flujos de larga duración requieren coordinación que resulte difícil recuperar con PostgreSQL, outbox y pg-boss. El piloto conserva una sola base de datos.

El [plan de implementación](../IMPLEMENTATION-PLAN.md#primer-cambio-de-código) describe la primera entrega protegida y el resto de pruebas de P0.
