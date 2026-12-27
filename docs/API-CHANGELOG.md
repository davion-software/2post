# Cambios de la API

La versión corresponde a `info.version` de la referencia que genera `pnpm openapi:generate`. Hasta la 1.0.0 puede haber cambios incompatibles, que se anotan aquí.

## 0.3.1 · 27 de diciembre de 2026

**Correcciones de idempotencia**

- `POST /v1/webhook-endpoints` con la misma petición y clave devuelve `409 webhook_already_created`, con `details.endpointId` y sin el secreto. Para recuperarte de una respuesta perdida, consulta ese receptor y rota el secreto.
- `POST /v1/brand-transfers` con la misma clave y petición devuelve la propuesta original. Consulta el estado actual mediante `GET /v1/brand-transfers/{id}`. Conserva también el UUID `operationId`.
- Ambos registros duran siete días. Usar la clave de otra operación o cambiar la petición devuelve `422 idempotency_key_reused`. Las altas anteriores a esta corrección no generaron estos recibos.

## 0.3.0 · 24 de diciembre de 2026

**Compatible**

- Las cuentas incluyen `accessExpiresAt` cuando se conoce la fecha en que habrá que reconectarlas.
- Validar, programar o reprogramar para después de esa fecha añade el aviso `account_access_expires` en `warnings`.
- `account.reconnect_required` también se emite siete días antes, con `status: "active"` y `accessExpiresAt`. La cuenta sigue funcionando: comprueba `status` antes de darla por perdida.

## 0.2.0 · 24 de diciembre de 2026

**Requiere cambios en el cliente**

- `GET /v1/workspaces`, `/v1/brands`, `/v1/accounts`, `/v1/agents`, `/v1/api-keys` y `/v1/grants` devuelven 20 elementos por página. Usa `limit`, hasta 100, y repite con `cursor` hasta que `nextCursor` sea `null`. Lo mismo vale para `list_workspaces`, `list_brands` y `list_accounts` en MCP.
- Renombrar una marca con una versión antigua devuelve `412 precondition_failed`, como el resto de ediciones. Antes devolvía `version_mismatch`.

**Compatible**

- `POST /v1/brands`, `/v1/agents` y `/v1/grants` admiten `Idempotency-Key`. Repetir la petición devuelve el mismo recurso.
- Cada intento de `GET /v1/publications/{id}` incluye `error`, con código, mensaje, causa atribuida y fecha, o `null`.
- Una publicación `unknown` incluye `reconciliation.status`. Hoy siempre es `unsupported`: comprueba la cuenta antes de reintentar.
- `POST /v1/accounts/connect` acepta `accountType`. `organization` devuelve `409 account_type_unavailable`.
- La referencia agrupa las operaciones e incluye descripciones y ejemplos.
