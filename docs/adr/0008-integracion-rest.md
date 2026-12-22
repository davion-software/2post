# 0008. Integración de desarrolladores mediante REST

Diseño del piloto y criterios del MVP. Los ejemplos describen el contrato objetivo. El backend actual solo expone las comprobaciones de salud. Las pruebas locales de estos ejemplos usan respuestas simuladas.

## Dos recorridos desde el piloto

| Necesidad                                          | Primer resultado útil                                              | Acceso mínimo                                                                                           |
| -------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| Publicar desde un backend, script o automatización | Un envío de prueba con estado consultable por cuenta               | Clave operativa con lectura de marca y cuentas, escritura de Posts, publicación y lectura de resultados |
| Permitir que un cliente conecte sus redes          | Una cuenta vinculada a la marca del cliente tras su consentimiento | Clave de servidor limitada a la marca, con `accounts:manage` y `accounts:read`                          |

Una aplicación REST tiene identidad propia mediante `Agent`, igual que un asistente MCP. El propietario administra las autorizaciones por separado. Se recomienda separar las credenciales de conexión, publicación y recepción de eventos. Un receptor que solo verifica firmas necesita el secreto del webhook. Para volver a consultar el estado usa además una credencial con permiso de lectura.

## Primera publicación simulada

El operador prepara una invitación de prueba con una marca de demostración, una cuenta sintética de X, otra de Bluesky y un perfil personal simulado de LinkedIn. Son las predeterminadas de su red y usan el comportamiento `success`. El desarrollador recibe la URL base, la guía y una clave restringida de `test` que permite publicar directamente en esas cuentas. El acceso a producción se habilita por separado.

El ejemplo usa Bash, cURL y jq. Configura `TWOPOST_BASE_URL` con el origen HTTPS sin barra final ni `/v1`, y `TWOPOST_TEST_KEY` desde el gestor de secretos. Genera un UUID para `TWOPOST_INTENT_ID` una vez por operación y consérvalo antes de enviar. Reutiliza el mismo valor y los mismos datos si pierdes la respuesta. La guía se detiene si la marca o la cuenta no son inequívocas.

```bash
set -euo pipefail
: "${TWOPOST_BASE_URL:?}" "${TWOPOST_TEST_KEY:?}" "${TWOPOST_INTENT_ID:?}"

twopost_request() {
  printf 'Authorization: Bearer %s\n' "$TWOPOST_TEST_KEY" |
    curl --proto '=https' --fail-with-body --silent --show-error --header @- "$@"
}

api="$TWOPOST_BASE_URL/v1"
twopost_request "$api/me" | jq -e '.environment == "test"' >/dev/null
brand_id=$(twopost_request "$api/brands" |
  jq -er 'select(.nextCursor == null and (.data | length) == 1) | .data[0].id')
account_id=$(twopost_request "$api/accounts?brandId=$brand_id" |
  jq -er 'select(.nextCursor == null) | [.data[] |
    select(.network == "bluesky" and .status == "active" and .isDefault)] |
    select(length == 1) | .[0].id')
payload=$(jq -nc --arg brand "$brand_id" --arg account "$account_id" \
  '{brandId:$brand, content:{text:"Primera prueba de 2post",media:[]},
    targets:[{accountId:$account}]}')
result=$(twopost_request --header "Idempotency-Key: $TWOPOST_INTENT_ID" \
  --header 'Content-Type: application/json' --data "$payload" "$api/publish")
publication_id=$(jq -er '.publications[0].id' <<<"$result")
twopost_request "$api/publications/$publication_id" | jq '{id,status,externalUrl}'
```

La primera consulta puede devolver `queued`, `publishing` o `published`. Conservar el ID y volver a consultar el recurso o recibir el evento. En `test` hasta `published` es una simulación. Para una integración con varios espacios, indicar `X-Workspace-Id` en cada escritura. Para varias marcas o páginas de resultados, elegir por ID y completar la paginación.

Para validar una publicación directa antes de enviarla, pasar el mismo cuerpo a `POST /v1/publish/validate`. En X, mostrar el importe de cada destino y el total. Para proteger el precio previsto se propone enviar `expectedXTotalMicros` con el total devuelto por la validación. Si se trabaja con borradores, crear primero el Post mediante `POST /v1/posts`, enviar el plan a `POST /v1/posts/:id/validate` y ejecutar con la versión revisada en `/publish` o `/schedule` sobre ese Post. Si se necesita aprobación, mostrar la solicitud a la persona autorizada. Ver el [ejemplo multired de Mamiro](0005-publicacion-multired.md).

## Conectar redes de clientes desde un SaaS

Una aplicación que sirve a varios clientes conserva en su backend la relación entre cada cliente autenticado, su espacio, las marcas que administra y las cuentas conectadas. La marca puede pertenecer al cliente con delegación a la aplicación o estar gestionada por la agencia. El servidor de la aplicación comprueba tanto los permisos del usuario final como el acceso de la integración a la marca.

1. El cliente elige «Conectar Bluesky». El backend obtiene la marca de la relación autorizada. Nunca acepta un ID de marca arbitrario del navegador como prueba de acceso.
2. El backend crea una sesión de conexión y guarda su ID junto con cliente, marca, entorno, red, usuario iniciador y vencimiento. Solo entrega al navegador del usuario autorizado el enlace temporal de un solo uso.
3. 2post muestra el espacio, marca y red. La persona autoriza la conexión. En `test` el consentimiento se simula. En `live` 2post gestiona el intercambio con la red y conserva las credenciales sociales.
4. El backend consulta `GET /v1/connect-sessions/:id` hasta el resultado o el vencimiento, con espera progresiva y un límite de tiempo. Un evento `account.connected` puede iniciar la comprobación. La vuelta del navegador por sí sola no confirma el resultado.
5. Con `completed`, consultar `GET /v1/accounts/:id` y comprobar espacio, marca, red, entorno e identidad esperada antes de asociar la cuenta al cliente. En `failed` o `expired`, ofrecer un enlace nuevo. Para reconectar conservar el ID de cuenta en `reconnectAccountId`.

Ejemplo de TypeScript del lado del servidor. El contexto ya está autorizado por la aplicación. La función de persistencia pertenece al SaaS y debe completar la escritura antes de devolver el enlace.

```ts
type ConnectionContext = {
  workspaceId: string;
  brandId: string;
  customerId: string;
  userId: string;
  environment: 'test' | 'live';
};

export async function connectBluesky(
  baseUrl: string,
  apiKey: string,
  context: ConnectionContext,
  saveSession: (
    binding: ConnectionContext & {
      sessionId: string;
      network: 'bluesky';
      expiresAt: string;
    },
  ) => Promise<void>,
): Promise<string> {
  const response = await fetch(baseUrl + '/v1/accounts/connect', {
    method: 'POST',
    redirect: 'error',
    headers: {
      Authorization: 'Bearer ' + apiKey,
      'X-Workspace-Id': context.workspaceId,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ brandId: context.brandId, network: 'bluesky' }),
  });
  if (!response.ok) {
    throw new Error(
      'No se pudo crear la sesión. Solicitud ' +
        response.headers.get('X-Request-Id'),
    );
  }
  const { id, expiresAt, connectUrl } = await response.json();
  await saveSession({
    ...context,
    sessionId: id,
    network: 'bluesky',
    expiresAt,
  });
  return connectUrl;
}
```

El origen de la API y la clave pertenecen a la configuración privada del backend. Verificar el entorno de la credencial con `GET /v1/me` al configurar la integración. La clave, los secretos de webhook y los tokens sociales permanecen fuera del navegador, los ejemplos exportados y los registros.

## Recibir el resultado en el backend

Para probar un webhook se necesita un receptor HTTPS accesible y permiso `webhooks:manage` sobre la marca. El administrador puede registrarlo con `POST /v1/webhook-endpoints` antes de publicar. Enviar `brandId`, `url` y `events`, por ejemplo `["publication.published", "publication.failed", "publication.unknown"]`. Guardar el secreto al recibirlo. En `test`, la publicación es simulada y el webhook sí se entrega al receptor de prueba.

Ejemplo de verificación en TypeScript para Node.js. Conservar el cuerpo original antes de parsear JSON. El parámetro `secrets` admite ambos secretos durante una rotación.

```ts
import { createHmac, timingSafeEqual } from 'node:crypto';

export function verifyWebhook(
  rawBody: Buffer,
  signature: string,
  secrets: readonly string[],
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  const fields = signature.split(',').map((field) => field.trim());
  const timestamps = fields.filter((field) => field.startsWith('t='));
  if (timestamps.length !== 1) return false;
  const timestamp = timestamps[0]!.slice(2);
  if (
    !/^\d+$/.test(timestamp) ||
    Math.abs(nowSeconds - Number(timestamp)) > 300
  )
    return false;
  const candidates = fields
    .filter((field) => /^v1=[0-9a-f]{64}$/i.test(field))
    .map((field) => Buffer.from(field.slice(3), 'hex'));

  return secrets.some((secret) => {
    if (!secret) return false;
    const expected = createHmac('sha256', secret)
      .update(timestamp + '.')
      .update(rawBody)
      .digest();
    return candidates.some((value) => timingSafeEqual(expected, value));
  });
}
```

Tras verificar `2post-Signature`, comprobar que `2post-Event-Id` coincide con el ID del cuerpo firmado y que marca, espacio y entorno corresponden al receptor. Guardar el evento de forma duradera antes de responder con `2xx`. Deduplicar reentregas por ID del evento en esa suscripción. Ignorar versiones anteriores al actualizar el estado. Si faltan eventos, consultar la publicación y, en el MVP completo, recuperar el historial disponible mediante `GET /v1/events`.

## Recuperarse sin duplicar publicaciones

| Señal                                 | Siguiente acción                                                                                                                                      |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `202` con `approvalId`                | Consultar `GET /v1/approvals/:id`. Iniciar la revisión humana si se tiene permiso. Hasta que se apruebe, el lote inicial no genera envíos             |
| `202` con `publications`              | Conservar cada ID y consultar el estado o esperar el webhook. Solo `published` confirma la publicación                                                |
| Respuesta perdida al publicar         | Repetir la misma intención con idéntica operación, cuerpo, identidad y clave en la ventana de 7 días. Después, comprobar el historial antes de actuar |
| `401` o `403`                         | Revisar el entorno, la vigencia de la clave, los permisos y la autonomía de la integración                                                            |
| `409 idempotency_request_in_progress` | Esperar y recuperar el resultado con la misma clave                                                                                                   |
| `409 post_version_conflict`           | Recuperar el borrador actual y revisar los cambios antes de generar otra intención                                                                    |
| `409 x_price_changed`                 | Volver a validar y mostrar los importes actualizados antes de solicitar un envío nuevo                                                                |
| `428` o `412` al editar               | Leer el detalle, conservar su cabecera `ETag` y enviar ese valor en `If-Match` tras conciliar los cambios                                             |
| `422`                                 | Corregir los campos indicados en `error.details`. Si cambia el envío, crear otra clave                                                                |
| `429`                                 | Respetar `Retry-After` y conservar la clave de la operación original                                                                                  |
| Publication en `unknown`              | La red pudo publicar. Detener nuevos envíos a esa cuenta para esa intención y reconciliar el resultado                                                |
| Un destino en `failed` o `missed`     | Evaluar `POST /v1/publications/:id/retry` solo para ese destino, con autorización y una nueva clave                                                   |

Para soporte, conservar `X-Request-Id`, ruta, estado HTTP, `error.code` y los IDs del recurso. Evitar registrar claves, enlaces de conexión, cuerpos de publicaciones o secretos de firma. Consultar [errores del contrato](../PRD.md#84-modelo-de-error-err) y [entrega de eventos](../TRD.md#9-webhooks).

## Pasar a producción

1. Solicitar el acceso `live` por el canal de invitación. El titular elige la marca real y los permisos por recurso y acción. Usar una clave operativa independiente para cada integración.
2. Verificar el entorno, los permisos y las marcas autorizadas. Consultar `GET /v1/networks` para saber qué formatos y cuentas están disponibles. Comprobar plan y saldo de X con autorización comercial.
3. Conectar las cuentas reales y registrar un receptor de producción con un secreto propio. Reconstruir las asociaciones de IDs en el entorno correcto. Cambiar la clave por sí solo no migra cuentas, archivos, aprobaciones ni publicaciones.
4. Verificar el contenido con un borrador. La primera publicación real requiere una instrucción expresa y la aprobación que determine la política. Consultar cada resultado y contrastarlo con el webhook.
5. Para rotar la clave de la aplicación, emitir la sustituta para la misma identidad, probarla con `GET /v1/me`, cambiar la configuración y revocar la anterior. La rotación de firmas del webhook es independiente.

## Materiales de entrega

El piloto exige esta guía, ejemplos reproducibles y [OpenAPI](../references/INTEGRATION-RESEARCH.md#contratos-rest-para-integradores) de las rutas disponibles. Para cerrar el MVP se añaden la colección Postman y el SDK oficial de TypeScript. El SDK consume la API pública de 2post. La librería Social SDK que usa el backend para comunicarse con los proveedores no forma parte de las dependencias necesarias del integrador.
