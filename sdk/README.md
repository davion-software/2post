# SDK de 2post para Node.js

Cliente de servidor para Node.js 24 o posterior. El paquete CommonJS incluye tipos TypeScript y usa `fetch` de Node. Instala el archivo generado por `pnpm sdk:build` desde el proyecto consumidor.

```sh
pnpm add /ruta/a/2post/dist/2post-sdk-0.1.1.tgz
```

Mantén las claves en el servidor. Configura `TWOPOST_ORIGIN` con el origen HTTPS de la API, sin `/v1`. Para desarrollo local se admite HTTP en loopback. Usa una clave operativa de demostración en `TWOPOST_API_KEY` y los identificadores autorizados en `TWOPOST_WORKSPACE_ID` y `TWOPOST_BRAND_ID`. El permiso se comprueba en la API para cada operación.

## Publicación desde un backend

Guarda un UUID por intención junto con el cuerpo y el destino antes de enviar. En este ejemplo, `TWOPOST_INTENT_ID` contiene ese UUID. Conserva los mismos valores si pierdes la respuesta. Cambia el UUID para un envío nuevo.

```ts
import { TwoPost, type Input } from '@2post/sdk';

const client = new TwoPost({
  origin: process.env.TWOPOST_ORIGIN!,
  apiKey: process.env.TWOPOST_API_KEY!,
});
const workspaceId = process.env.TWOPOST_WORKSPACE_ID!;
const { data: me } = await client.request('getCurrentContext');
if (
  me.environment !== 'test' ||
  !me.workspaces.some((w) => w.id === workspaceId)
)
  throw Error('Se necesita un espacio de prueba autorizado');

const body: Input<'publish'>['body'] = {
  brandId: process.env.TWOPOST_BRAND_ID!,
  content: { text: 'Mi primera publicación' },
  targets: [{ network: 'bluesky' }],
};
const check = await client.request('validate_direct', { workspaceId, body });
if (!['direct', 'approval_required'].includes(check.data.decision))
  throw Error('Revisa la validación antes de enviar');

const receipt = await client.request('publish', {
  workspaceId,
  body,
  idempotencyKey: process.env.TWOPOST_INTENT_ID!,
});
if (receipt.kind === 'pending') {
  console.log(receipt.data.approvalId);
} else {
  for (const { id } of receipt.data.publications) {
    const result = await client.request('get_publication', {
      workspaceId,
      path: { publicationId: id },
    });
    console.log(id, result.data.status);
  }
}
```

Un envío aceptado aún necesita procesamiento. Consulta cada ID hasta el resultado final. Si aparece `unknown`, reconcilia el resultado antes de autorizar otro intento. Una solicitud pendiente requiere una decisión editorial.

## Conexión de clientes SaaS

Usa una credencial de integración con permisos limitados. Obtén el espacio, marca y red de la asociación autorizada del cliente autenticado en tu servidor. Crea el enlace con `request('create_connect_link', { workspaceId, body: { brandId, network } })`. Guarda `data.id` junto con esa asociación y entrega solo `data.connectUrl` al navegador.

Tras el consentimiento, recupera la asociación del servidor y consulta `get_connect_session` con `path: { sessionId }`. Espera si sigue `pending`. Ante `expired` o `failed`, descarta la sesión y pide al usuario que inicie otra conexión. Para `completed`, consulta `get_account` con `path: { accountId }` y confirma ID, entorno, espacio, marca, red y estado activo antes de vincularla. En una reconexión envía `reconnectAccountId` y exige la misma cuenta. Los permisos de publicación se gestionan por separado.

## Contrato y recuperación

Usa el `operationId` de OpenAPI como primer argumento de `request`. Los tipos `Operation`, `Input` y `Result` cubren las operaciones REST de v1. Para `upload_image` usa JSON o bytes `Uint8Array` con `contentType` JPEG, PNG o WebP y `query: { brandId }`. El cliente conserva los campos recibidos. Los tipos son estáticos y la API valida los datos.

- Lee `status`, `requestId`, `etag` y `data` en la respuesta. Pasa `data.nextCursor` como `query.cursor` con los mismos filtros. Para editar, reenvía `etag` como `ifMatch`. Ante un 412, vuelve a leer y resuelve el conflicto.
- Captura `TwoPostError` para consultar `status`, `code`, `details`, `requestId`, `scope`, `retryable` y `retryAfter` en segundos. Un error de transporte tiene estado 0. Conserva una rama para códigos nuevos. Evita registrar cuerpos, claves o enlaces.
- Por defecto hay dos reintentos como máximo y 15 segundos por intento. Configura `maxRetries` entre 0 y 5 y `timeoutMs` en el constructor. Pasa `signal` por llamada para cancelar. Ante errores transitorios se repiten lecturas y escrituras con clave de idempotencia, salvo emisión de claves, altas y rotaciones de webhooks y enlaces de conexión. Se respeta `Retry-After`. Si la espera supera `timeoutMs`, el error vuelve al integrador.
- El SDK deja de reintentar una escritura si la espera alcanzaría los siete días desde el primer envío de esa llamada o si ese plazo ya pasó al reanudarse. Devuelve el último error. Si guardas una intención para continuarla después, conserva también la fecha original. Una nueva llamada al SDK desconoce el tiempo que pasó desde la anterior. Al vencer el plazo, comprueba el resultado en la API antes de decidir si quieres enviar de nuevo.

## Webhooks

Al registrar un receptor con `create_webhook`, proporciona una `idempotencyKey` estable y guarda el secreto de la primera respuesta. Si pierdes la respuesta, repite manualmente la misma petición con la misma clave dentro de los siete días. Si ya se registró, recibirás `409 webhook_already_created`. Usa `details.endpointId` para consultar el receptor y rotar el secreto. Repetir sin clave puede crear un segundo receptor.

Conserva los bytes originales del cuerpo HTTP. Valida la firma antes de procesar el evento. Durante una rotación incluye ambos secretos vigentes en la lista.

```ts
import { verifyWebhook } from '@2post/sdk';

function receive(raw: Uint8Array, headers: Headers, secrets: string[]) {
  return verifyWebhook(
    raw,
    headers.get('2post-Signature') ?? '',
    headers.get('2post-Event-Id') ?? '',
    secrets,
  );
}
```

El verificador comprueba HMAC-SHA256, fecha con tolerancia de 300 segundos, ID y versión v1. Rechaza la solicitud si falla la verificación. Comprueba también el entorno, espacio y marca esperados. Registra el evento una sola vez por ID en almacenamiento duradero antes de confirmar la recepción.
