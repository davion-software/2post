# 0007. Experiencia de los agentes en MCP

Diseño del piloto. Las conversaciones son ejemplos de aceptación. La compatibilidad de cada cliente se comprueba con la [matriz del PRD](../PRD.md#103-matriz-de-verificación-por-cliente).

## Recorrido desde una conexión

El cliente interpreta lo que pide la persona. 2post recibe operaciones con identificadores, contenido y fechas concretas. La redacción corresponde al asistente que usa MCP. El servicio valida la publicación, aplica los permisos y conserva el resultado que luego se puede consultar por REST o desde otro cliente.

1. Configurar el endpoint remoto `/mcp` con la credencial del agente en el cliente. Usar una conexión por entorno. Nunca pedir la clave en el chat. En `test` identificar toda respuesta de envío como simulación.
2. Descubrir las herramientas con `tools/list` y consultar `whoami`. Para ubicar una marca, usar `list_workspaces` y `list_brands` cuando falte contexto. El asistente general puede ver Davion Software y Personal. Un agente de Mamiro solo descubre lo que le han concedido.
3. Consultar `list_accounts` para la marca y `list_networks` para conocer formatos y disponibilidad. La red y su tipo de cuenta importan. Publicar en la página de Davion Software en LinkedIn requiere su integración corporativa. El perfil de davosdo.dev pertenece a otro espacio.
4. Separar la consulta de la acción. «¿Qué publicaría hoy?» permite consultar. «Prepara el lanzamiento» crea un borrador. «Programa el lanzamiento» exige identificar el borrador, la versión, las cuentas y el instante antes de solicitar el envío.

El agente conserva el contexto en la tarea. El servidor evita una marca activa global. Así una consulta simultánea sobre Personal no desvía el envío de Mamiro. Cada llamada vuelve a comprobar los permisos.

## Cuándo preguntar

| Instrucción o situación                  | Comportamiento de referencia                                                                                                                                                          |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| «Publica esto en X»                      | Usar la marca explícita de la tarea actual. Sin ella, elegir solo si hay una única marca autorizada. Con varias, pedir la marca.                                                      |
| Varias cuentas de la misma red           | Respetar la cuenta indicada. Si solo se nombró la red, usar su predeterminada activa y autorizada. Sin ella, pedir una elección entre las cuentas visibles.                           |
| «Redacta y publica»                      | Mostrar primero el borrador exacto y los destinos. Esperar a que la persona indique que se envíe esa versión.                                                                         |
| «Publica este texto» con contenido final | Si la marca, cuentas, archivos y horario están resueltos y la política es `direct`, solicitar el envío sin otra pregunta del agente. Respetar las confirmaciones propias del cliente. |
| «Programa para mañana a las nueve»       | Resolver la fecha con la zona ya confirmada en la tarea. Si falta o es ambigua, preguntar. Mostrar la fecha concreta y la zona.                                                       |
| «Publica en todas las redes»             | Resolver una cuenta por red con las reglas anteriores. Si hay un problema o se desconoce la cobertura, mostrar el conjunto disponible y pedir una decisión antes de enviar.           |

Una marca nombrada expresamente fuera del alcance del agente no se sustituye por la única marca autorizada. Una coincidencia parcial, el último Post consultado y una mención dentro del texto no determinan el autor. Ante varias coincidencias, presentar solo las opciones visibles, indicando el espacio para distinguir nombres repetidos.

El asistente puede preguntar por varias decisiones relacionadas en un mismo turno. Una confirmación conversacional solo sirve para la propuesta concreta mostrada. Si cambian texto, archivo, cuenta u hora, se vuelve a mostrar el plan afectado. Las adaptaciones de archivos de MED-09 y las aprobaciones de APR-02 siempre siguen su flujo humano. Para X, usar `validate_post` con el borrador o el contenido en línea. Informar del precio por cuenta y del total antes de enviar sin inferir saldos ni cambiar enlaces. Si el precio coincide con lo mostrado y el agente tiene autorización directa, no hace falta otra confirmación. Si falta cuota o saldo, indicar el bloqueo y esperar instrucciones.

## Ejemplo de Mamiro en el MVP

> **Usuario** — Publica «Hoy presentamos Mamiro» en todas las redes de Mamiro.

En este ejemplo el usuario ya indicó que espera X, Bluesky e Instagram. El agente comprueba todas las páginas de cuentas autorizadas. X y Bluesky están activas. Instagram queda para la primera ampliación.

> **Agente** — Mamiro tiene disponibles X y Bluesky. Instagram todavía no está habilitada. No he enviado nada. ¿Publico «Hoy presentamos Mamiro» solo en X y Bluesky o guardo el texto como borrador?

> **Usuario** — Solo X y Bluesky, ahora.

El agente vuelve a comprobar el plan y usa `publish` con el `brandId` de Mamiro, los dos `accountId` concretos, el texto final y una clave de idempotencia nueva. Si ya existía el borrador, emplea `validate_post` y `publish_post` con la versión revisada. Ambas cuentas permiten publicación directa en este ejemplo.

> **Agente** — 2post aceptó los dos envíos de Mamiro. X y Bluesky están en cola.

Al consultar después los resultados, si solo X ha confirmado, una respuesta válida sería «X ya publicó el anuncio. Bluesky sigue procesándolo». Adjuntar el enlace de X si se recibió. Guardar el borrador conserva el texto común y los destinos seleccionados que ya tengan ID. La cuenta pendiente se elige al habilitarla. Nunca se agenda un envío automático por conectar una red más adelante.

## Ejemplos de conversación

### Un borrador personal

> **Usuario** — Prepara una publicación para mi LinkedIn personal sobre el lanzamiento de Mamiro.

El asistente identifica a davosdo.dev como autor y a Mamiro como tema. Con acceso a Personal y permiso de escritura, prepara el texto en `create_post`. Puede validar el formato con `validate_post`. La modalidad `draft_only` impide enviarlo o elevarlo a aprobación. El agente presenta el texto redactado junto al resumen del borrador.

> **Agente** — Guardé el borrador en Personal para el perfil de LinkedIn de davosdo.dev. En esa marca solo puedo preparar contenido.

Si el agente solo gestiona Mamiro, informa de que carece de acceso al destino solicitado. Evita revelar datos de Personal o usar una cuenta del producto como sustituta.

### Una revisión de Davion Software

> **Usuario** — Programa este borrador de Davion Software para X y la página de LinkedIn el 18 de diciembre de 2026 a las 9 de la mañana de Lima.

Este caso corresponde a la ampliación con LinkedIn empresa. En el MVP el agente informa de que la página no está disponible. Una vez habilitada, recupera el borrador y su versión, resuelve los dos IDs y valida `2026-12-18T09:00:00-05:00` con `America/Lima`. X permite envío directo y la página exige revisión. Al solicitar el envío con `schedule_post`, 2post devuelve una sola solicitud.

> **Agente** — X y LinkedIn de Davion Software esperan tu aprobación para el 18 de diciembre a las 09:00 de Lima. Todavía no hay envíos programados.

El agente ofrece el enlace de `review_approval` si está autorizado. La persona revisa ambas cuentas y confirma en 2post. Un «sí» en el chat no firma la decisión. Consultar `get_approval` para recuperar los IDs y `get_publication` para comprobar cada estado. Una solicitud rechazada o caducada conserva el borrador.

## Respuestas que permiten continuar

| Resultado observado     | Qué comunicar                                                      | Cómo continuar                                                                             |
| ----------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| Borrador guardado       | Marca, versión y qué falta                                         | Recuperar con `get_post` y editar con la versión vigente                                   |
| Validación bloqueada    | Qué cuenta falla y cómo corregirla                                 | Ajustar el plan y volver a validar                                                         |
| `pending`               | El lote espera a una persona. Ningún destino nuevo se ha enviado   | Abrir `review_approval` si procede y consultar `get_approval`                              |
| `queued` o `publishing` | 2post aceptó el envío. Falta confirmación de la red                | Consultar `get_publication`                                                                |
| `scheduled`             | Cuenta, fecha y hora local con zona                                | Reprogramar o cancelar por ID si está permitido                                            |
| `retry_scheduled`       | Hay un reintento automático previsto. Indicar la hora si se conoce | Consultar el estado sin solicitar un envío adicional                                       |
| `cancelled`             | Indicar qué cuenta se canceló y qué destinos siguen activos        | Consultar los otros destinos por separado                                                  |
| `published`             | Red, cuenta y enlace confirmado cuando esté disponible             | Compartir el enlace devuelto por la red                                                    |
| `failed` o `missed`     | Motivo y destino afectado                                          | Evaluar un reintento autorizado solo de esa publicación                                    |
| `unknown`               | La red podría haber publicado. Existe riesgo de duplicado          | Comprobar la cuenta y consultar el estado. MCP no permite resolver ni reintentar este caso |

Un envío mixto se resume por cuenta. Si X se publicó y Bluesky está programado, mostrar ambos resultados. Si se desconoce el resultado de una cuenta, destacarlo aunque otra siga en curso. Evitar promesas de seguimiento en segundo plano cuando el cliente carezca de esa capacidad.

## Interrupciones y cambios de opinión

- **Se cortó la conexión al enviar.** Si se conoce el ID, consultar el recurso. Si se perdió la respuesta, repetir exactamente la operación con la misma clave de idempotencia e identidad dentro de la ventana de deduplicación. Si no se puede recuperar la intención exacta, consultar el historial antes de proponer otra acción.
- **Cambió el borrador.** Ante `post_version_conflict`, recuperar la versión actual, enseñar los cambios relevantes y volver a validar. Mantener la decisión del usuario sobre qué versión usar.
- **La cuenta necesita reconexión.** Con permiso para conectar, ofrecer el flujo humano de `create_connect_link` y comprobar `get_connect_session`. Nunca pedir contraseñas ni tokens de la red. Al volver, verificar identidad y vigencia del plan.
- **«Cancela solo X».** Si aún se revisa el lote inicial, explicar que hay que retirar y volver a presentar el conjunto. Si ya hay publicaciones aceptadas, seleccionar la de X y usar `cancel_publication`. Una cancelación pendiente de aprobación mantiene vigente el envío anterior. Detener el chat no cancela ese envío.

## Recuperar una tarea desde otro cliente

El cliente puede recuperar borradores con `list_posts`, decisiones con `list_approvals` y envíos con `list_publications`. Filtrar por marca y resolver ambigüedades antes de actuar. Una nueva conversación puede recuperar recursos autorizados, pero una frase como «sí, adelante» sin una propuesta identificable no autoriza a elegir el último borrador.

El [catálogo de herramientas](../PRD.md#102-herramientas), el [modelo de acceso](0004-organizaciones-y-marcas.md), el [modelo multired](0005-publicacion-multired.md) y la [biblioteca multimedia](0006-biblioteca-multimedia.md) detallan los contratos aplicables.
