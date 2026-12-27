---
name: verify-sdk-retries
description: Verifica los reintentos del SDK de 2post y la idempotencia de REST v1. Úsala al cambiar el transporte, las operaciones OpenAPI, las claves, los recibos, los permisos o los plazos de recuperación.
---

# Reintentos de @2post/sdk y recibos de REST

Una intención de escritura debe conservar su identidad y producir como máximo un efecto aunque el cliente pierda la respuesta. Una repetición insegura puede crear publicaciones o receptores duplicados, o congelar una marca con una clave ya usada.

## Ejecución

Desde la raíz con Node 24.24.0, pnpm 10.34.5 y las dependencias del lockfile, ejecuta `pnpm sdk:retries`. Compila el producto y explora el cliente CommonJS real con el generador determinista de [trazas](../../../test/verification/sdk-retries.mts). Usa el transporte inyectable y el reloj de espera simulado de Node. No requiere servicios externos. No ejecutes otra compilación en el mismo directorio a la vez porque el build limpia `dist`.

Para comprobar también los efectos, prepara PostgreSQL local como indica el [README](../../../README.md), comprueba `pnpm dev:doctor` y ejecuta **`pnpm sdk:verify`**. Incluye el consumidor instalado, las trazas y las [pruebas HTTP](../../../test/integration/sdk-operations.test.ts) sobre una base temporal. Las tres regresiones de idempotencia se ejecutan siempre en esta suite y en CI. `pnpm sdk:audit` añade las suites relacionadas de la API y del worker. Para incluir los planes de consultas y los clientes de ejemplo, usa `B5_PLANS=1 CHECK_CURL=1 pnpm sdk:audit`.

## Qué significa el resultado

El generador recorre cada operación de `/v1/`, con y sin clave donde sea opcional y con cada presupuesto de 0 a 5 reintentos. Compara el tráfico con OpenAPI, sin consultar la tabla de rutas del SDK. Para cada prefijo posible de pérdidas de conexión y 429 con espera de un segundo, prueba éxito, 403, 503 con espera de once segundos, cancelación durante el transporte, otra pérdida y otro 429 hasta agotar el presupuesto. Un error terminal corta la traza. Con diez segundos por intento son 29.562 trazas en las 68 operaciones actuales.

Comprueba también 216 combinaciones de tiempos para `publish` y `getCurrentContext` con un reintento. El transporte inicial y `Retry-After` toman cada uno los valores 0, 1, 302400, 604799, 604800 y 604801 segundos. El proceso despierta a tiempo, un segundo tarde o siete días tarde. Se simulan el reloj civil y el sueño. Las lecturas pueden repetirse. Una escritura debe devolver el error previo si el plazo se agota antes de esperar o al reanudarse.

Exige que solo las lecturas y las escrituras recuperables con clave vuelvan a salir. Comprueba destino, método, credencial sintética, espacio, versión, clave, bytes, política de redirección, demoras y desenlace. El llamante modifica el cuerpo tras iniciar la petición. El verificador comprueba que el SDK conserva la copia inicial. No modela todos los contenidos, calendarios, fallos de red o intercalados del worker. Las trazas usan respuestas representativas del transporte. La suite HTTP contrasta los casos de éxito con los esquemas reales, retira la primera respuesta de las 20 escrituras recuperables y compara estado y cuerpo al repetir. No acredita entregas en redes sociales.

En un fallo, lee operación, presencia de clave, presupuesto y sucesión de eventos en el mensaje de la aserción. Reproduce primero el prefijo más corto. Compara el contrato y el comportamiento con IDM-01 a IDM-03 del [PRD](../../../docs/PRD.md) y el [TRD](../../../docs/TRD.md). Si el escenario es imposible, corrige el generador y deja constancia de la razón. Si es posible, conserva la prueba fallida y comunica los pasos y el efecto. No cambies el producto sin autorización.

### Regresiones que debe detectar

- Un proxy sustituye un 202 por 503 después del commit. Con `Retry-After: 604800` y `timeoutMs=604800000`, el cliente debe detenerse antes de esperar siete días. Un segundo antes del límite puede recuperar la respuesta. Dos esperas de medio plazo o una suspensión que alcance el límite deben dejar un solo destino. La prueba HTTP adelanta los relojes de cliente y sesión. Una llamada independiente al SDK empieza otra ventana y exige al integrador conservar la fecha original.
- Reutilizar la clave de un alta de marca para proponer una transferencia debe devolver 422 sin congelar la marca. Repetir la propuesta con la clave y el cuerpo originales conserva el comprobante aunque se haya aceptado o retirado. `get_transfer` devuelve el estado actual.
- Repetir el alta de webhook devuelve `409 webhook_already_created` con el ID y sin secreto. Comprueba que el recibo solo contiene el ID y que dos peticiones solapadas durante la resolución DNS crean un único receptor. El SDK nunca reintenta el alta por sí mismo.

## Cobertura y sincronización

Para el SDK 0.1.1 y OpenAPI 0.3.1, usa como base el commit que incorporó el verificador. Obtén su identificador con `base=$(git log -1 --diff-filter=A --format=%H -- test/verification/sdk-retries.mts)`. Compara con `git diff "$base" -- sdk/index.ts scripts/{sdk,openapi}.mjs src/modules/publishing/publishing.contracts.ts src/adapters/postgres/{access/management,publishing/{service,session,transfer,webhooks}}.ts` y revisa también archivos nuevos y cambios locales.

- `sdk/index.ts` cubre `TwoPost.request`, `prepare`, `requestUrl`, `encodeBody`, `canRetry`, `attempt`, `apiError`, `retryDelay`, `nextDelay`, `retryWindow` y `decodeReceipt`.
- `scripts/sdk.mjs` genera las rutas. `scripts/openapi.mjs` define `operation`, `publishingPaths` y `editorialHeaders` a partir de `endpoints` en `src/modules/publishing/publishing.contracts.ts`.
- En `src/adapters/postgres/`, revisa `access/management.ts` (`findReceipt`), `publishing/service.ts` (`PostgresPublishing.execute`, `checkWebhookDestination`, `authorizeRequest`, `executeRoute`, `lockIntent`), `publishing/session.ts` (`lookupReceipt`, `once`), `publishing/transfer.ts` (`transferRequest`, `propose`) y `publishing/webhooks.ts` (`webhooks`, `create`, `replay`).

Si cambia una operación, añade su recorrido HTTP y revisa si entrega secretos o admite una clave. Si cambia la política, actualiza la enumeración, los resultados esperados y los límites a partir de la decisión documentada. En una copia temporal del proyecto, quita `create_webhook` de las excepciones de `canRetry` en `sdk/index.ts` y ejecuta `pnpm sdk:retries`. Debe fallar al perder la respuesta de un alta con clave y un reintento disponible. Restaura esa excepción y elimina solo la llamada a `checkWindow(error)` posterior a la espera. Repite el comando y confirma que detecta el despertar tardío. Descarta la copia y repite el comando con el original. Actualiza la referencia de sincronización solo después de confirmar la correspondencia con el nuevo código y repetir ambas comprobaciones.
