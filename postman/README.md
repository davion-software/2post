# Probar 2post en Postman

Importa la [colección REST v1](2post.postman_collection.json) y el [entorno vacío](2post-test.postman_environment.json) con **Import**. Selecciona el entorno y conserva una copia local por cliente. Las 16 solicitudes cubren una publicación simulada y la conexión de cuentas de un SaaS. Para ver todas las operaciones consulta OpenAPI con `pnpm openapi:generate`.

## Preparar el entorno

Solicita una invitación de demostración con integración habilitada según la [guía REST](../docs/adr/0008-integracion-rest.md). Usa solo los valores locales de Postman. No compartas el entorno configurado, las respuestas, los enlaces ni los registros de ejecución.

| Variable                                            | Valor local                                                                                                                                                     |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `baseUrl`                                           | Origen HTTPS de confianza sin barra final ni `/v1`. En desarrollo se admite, por ejemplo, `http://127.0.0.1:3000`.                                              |
| `apiKey`                                            | Clave operativa `test` de la invitación para la carpeta 01.                                                                                                     |
| `integrationKey`                                    | Clave de integración `test` de la misma marca para las carpetas 02 y 03.                                                                                        |
| `workspaceId`, `brandId`                            | Déjalos vacíos si tienes un único espacio y una única marca autorizados. Si hay varios, selecciona ambos identificadores.                                       |
| `intentId`                                          | UUID de la intención de publicación. Para recuperarte de un corte, genera y guarda este UUID antes de empezar. Si está vacío, la colección lo genera al enviar. |
| `sessionId`, `sessionWorkspaceId`, `sessionBrandId` | Déjalos vacíos. Los completa la carpeta 02 al crear la sesión.                                                                                                  |

Ejecuta **una carpeta completa por vez** en Collection Runner, con una iteración, y conserva los cambios de variables en el entorno local. Cada carpeta comienza en `GET /v1/me`. La colección rechaza claves ajenas a `test`, comprueba el entorno devuelto y valida los permisos sobre la marca. Elige un origen de confianza antes de introducir claves, ya que lo usará para autenticarse.

## 01 · Publicar desde el backend

La invitación de demostración incluye varias cuentas y una cuenta predeterminada de Bluesky. La carpeta recorre dos páginas, valida el envío directo, publica y repite la misma intención. Los dos comprobantes deben identificar una única publicación. Un estado `queued` o `publishing` indica que el worker sigue procesando. Consulta `GET /v1/publications/{publicationId}` con el ID del comprobante para confirmar el resultado.

Si pierdes la respuesta, conserva `intentId`, marca y contenido y vuelve a ejecutar la carpeta. Para iniciar otro envío usa un UUID nuevo. Cada ejecución también crea un borrador independiente, lo edita con su ETag y provoca un **412 esperado** al reutilizar la versión antigua. Un **429** detiene el recorrido. Espera los segundos de `Retry-After` antes de repetirlo.

## 02 · Conectar un cliente SaaS

Ejecuta la segunda carpeta con la clave de integración. Al terminar se guardan los identificadores de sesión, espacio y marca. Abre el valor de `connectUrl` de la última respuesta en un navegador y acepta el consentimiento simulado. El enlace es temporal y la colección lo deja fuera del entorno. Nunca envíes la clave de integración al navegador.

## 03 · Confirmar la conexión SaaS

En el mismo entorno, ejecuta la tercera carpeta. Si la sesión sigue pendiente, completa el consentimiento y repite solo esta carpeta. Ante una sesión caducada o fallida, vuelve a la carpeta 02. Una sesión completada permite consultar la cuenta y comprobar su ID, entorno, marca, espacio, red y estado activo. La autorización editorial se gestiona aparte.

## Verificación local

Con PostgreSQL y el entorno del repositorio preparados, ejecuta `pnpm postman:verify`. Newman importa los archivos directamente y usa una API local con credenciales efímeras. La prueba contrasta respuestas con OpenAPI, reproduce la pérdida de un comprobante, verifica la paginación y los errores 412 y 429, y simula el consentimiento de dos clientes aislados. También comprueba que una clave de producción se rechaza antes de la primera petición y que un contexto `live` detiene el recorrido. Las pruebas se incluyen en `pnpm verify`.
