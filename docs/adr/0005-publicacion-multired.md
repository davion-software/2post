# 0005. Publicación multired por marca

Diseño previsto para REST y MCP. La API y el worker aún carecen de estos casos de uso.

## Qué se guarda y cuándo

Una persona puede preparar el anuncio de Mamiro en un cliente, revisarlo con otro y comprobar el resultado en ambos. Un anuncio para davosdo.dev necesita su propio Post, incluso cuando el mismo agente opera los dos espacios. Así se separan la autoría, los permisos, los archivos y el consumo.

| Concepto             | Qué representa                                              | Cuándo existe                                         |
| -------------------- | ----------------------------------------------------------- | ----------------------------------------------------- |
| `Post`               | Contenido editable de una marca, con versión                | Al guardar el borrador o usar el envío en una llamada |
| `Target`             | Cuenta propuesta y personalización del envío                | Al elegir un destino                                  |
| `ApprovalRequest`    | Lote exacto pendiente de una persona autorizada             | Solo si la operación requiere revisión                |
| `Publication`        | Envío aceptado para una cuenta con contenido y hora fijados | Al aceptar el lote                                    |
| `PublicationAttempt` | Intento de ejecutar ese envío                               | Cuando el worker toma el trabajo                      |

El lote agrupa una petición y su decisión de aprobación. Se identifica por la intención idempotente de la operación. El Post puede volver a usarse en otra petición. El estado de cada envío se consulta mediante su `publicationId`.

## Cómo se resuelven los destinos

El Post guarda cuentas concretas para poder retomarlo desde otro cliente. Guardar solo el nombre de la red permitiría que un cambio de cuenta predeterminada redirigiera el borrador. Al enviar, el autor elige todas las cuentas preparadas, un subconjunto u otras cuentas autorizadas. Si selecciona por red en ese momento, la validación devuelve el ID de la predeterminada visible. Se reutiliza ese ID para confirmar lo revisado.

Cada campo se resuelve primero en la petición actual, después en la cuenta guardada, luego en la red y finalmente en el contenido común. Una variante que solo cambia el texto conserva la imagen. Una lista `media: []` la quita. Reemplazar objetos completos obligaría a copiar la imagen al editar el texto y propagar a mano cada corrección. La herencia termina cuando se fija la revisión de cada envío.

## Ejemplo de Mamiro en el MVP

El agente crea un borrador con `POST /v1/posts` o `create_post`. Los identificadores son ficticios. En el entorno de prueba, la cuenta acabada en 11 corresponde a X y la acabada en 12 a Bluesky.

```json
{
  "brandId": "10000000-0000-4000-8000-000000000001",
  "content": {
    "text": "Preparamos una novedad en Mamiro. ¿Qué te gustaría probar?",
    "media": [
      {
        "mediaId": "20000000-0000-4000-8000-000000000001",
        "altText": "Avance de Mamiro con el logotipo sobre fondo azul"
      }
    ]
  },
  "overrides": {
    "x": { "text": "Se viene una novedad en Mamiro." }
  },
  "targets": [
    { "accountId": "30000000-0000-4000-8000-000000000011" },
    {
      "accountId": "30000000-0000-4000-8000-000000000012",
      "content": { "media": [] }
    }
  ]
}
```

Se conserva una sola imagen. El autor puede corregir el texto común sin borrar la versión de X y cambiar la imagen sin adjuntarla por accidente a Bluesky.

El cliente recupera el borrador con `get_post` o `GET /v1/posts/:id`. En este ejemplo recibió la versión 3. Elige las dos cuentas y valida el siguiente plan mediante `POST /v1/posts/:id/validate` o `validate_post`. Las horas son ilustrativas y deben estar dentro de la ventana vigente al ejecutar la operación.

```json
{
  "postVersion": 3,
  "scheduledAt": "2026-12-18T09:00:00-05:00",
  "timeZone": "America/Lima",
  "targets": [
    { "accountId": "30000000-0000-4000-8000-000000000011" },
    {
      "accountId": "30000000-0000-4000-8000-000000000012",
      "scheduledAt": null
    }
  ]
}
```

| Cuenta  | Texto que recibirá                                         | Imagen                             | Cuándo                                          |
| ------- | ---------------------------------------------------------- | ---------------------------------- | ----------------------------------------------- |
| X       | Se viene una novedad en Mamiro.                            | Imagen común con texto alternativo | 18 de diciembre a las 09:00 de Lima (14:00 UTC) |
| Bluesky | Preparamos una novedad en Mamiro. ¿Qué te gustaría probar? | Sin imagen                         | Al aceptar el lote                              |

Tras comprobar la vista previa, el cliente envía el mismo plan a `POST /v1/posts/:id/schedule` con `Idempotency-Key`. En MCP llama a `schedule_post` con los mismos campos, `postId` e `idempotencyKey`. Si ambas cuentas permiten envío directo, se devuelve `202` con X en `scheduled` y Bluesky en `queued`. Si una requiere revisión, se devuelve `202` con `approvalId` y ambas esperan. Al aceptar, el cargo de X se contabiliza por separado de la unidad de Bluesky.

## Cambiar una cuenta

Para programar Bluesky a otra hora en vez de publicarlo al aceptar, el autor podría sustituir el `null` del ejemplo por `"2026-12-18T18:00:00+01:00"` e indicar `"timeZone": "Europe/Madrid"` en esa cuenta. Saldría a las 17:00 UTC, tres horas después de X. La fecha con offset fija el instante y la zona permite comprobar la hora local.

Antes de aprobar el lote inicial, cambiar una cuenta requiere retirar la solicitud y revisar el conjunto actualizado. Una vez aceptado, cada cuenta tiene su propia `publicationId`.

| Acción individual                    | REST                                        | MCP                                                  |
| ------------------------------------ | ------------------------------------------- | ---------------------------------------------------- |
| Consultar estado y versión           | `GET /v1/publications/:id`                  | `get_publication`                                    |
| Reprogramar antes del primer intento | `PATCH /v1/publications/:id` con `If-Match` | `update_scheduled_publication` con `expectedVersion` |
| Cancelar un envío pendiente          | `POST /v1/publications/:id/cancel`          | `cancel_publication`                                 |

Cada cambio se autoriza para la acción y la cuenta afectadas. Si requiere revisión, la hora anterior sigue vigente hasta la confirmación. El revisor ve esa advertencia y ambas horas al reprogramar. Si el worker ya inició el envío, se devuelve el conflicto y se consulta el estado real. Ningún cambio en X modifica la salida de Bluesky.

## Aceptación y resultados

1. Resolver la marca, las cuentas y los permisos con la credencial. Dos cuentas autorizadas de X pueden recibir versiones distintas. Si un ID y la predeterminada resuelven a la misma cuenta, el lote falla con `duplicate_target`.
2. Validar todos los destinos. Un error en uno impide aceptar el conjunto. El cliente puede corregirlo o seleccionar explícitamente un subconjunto para otra petición.
3. Si alguna cuenta solo permite preparar, se puede conservar el borrador. Si se permite el envío pero hay una cuenta o una adaptación que exige revisión, todo el lote espera. Una sola decisión humana cubre las versiones exactas. Para enviar una parte por separado, solicitar lotes independientes.
4. Al aceptar, guardar en la misma transacción las publicaciones, sus revisiones, las reservas de consumo, la respuesta idempotente y los eventos para el worker. Una repetición autorizada de la petición con la misma clave desde el otro canal devuelve los mismos identificadores.
5. Ejecutar cada cuenta por separado. Si X confirma y Bluesky falla definitivamente, el Post queda `partially_published`. Un reintento autorizado se dirige a la publicación fallida. Si el resultado de Bluesky es incierto, queda `unknown` y se investiga antes de considerar otro envío.

Editar el Post afecta a las próximas peticiones. Para cambiar una publicación programada se edita su propia revisión antes de que el worker la reclame. Una solicitud de aprobación invalidada por cambios requiere otra decisión. Los resultados anteriores conservan su historial.

Ver [contenido y destinos](../PRD.md#62-contenido), [contratos REST y MCP](../TRD.md#62-posts-y-snapshots-por-destino) y [consumo por cuenta](../COMMERCIAL-PLAN.md#2-planes-desde-el-lanzamiento).
