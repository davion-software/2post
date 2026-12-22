# Organización, marca y destino de publicación

Diseño para REST y MCP. La migración inicial contiene `users` y `workspaces`. El [plan](../IMPLEMENTATION-PLAN.md) sitúa las marcas y los permisos en P1, las aprobaciones en P2 y la transferencia en P6.

## Propiedad

Una persona puede gestionar una empresa, varios productos y su marca personal. Cada producto necesita sus propias cuentas y contenido, aunque los administre el mismo equipo. El modelo distingue estas responsabilidades.

| Entidad            | Qué identifica                                                      | Ejemplo                              |
| ------------------ | ------------------------------------------------------------------- | ------------------------------------ |
| `User`             | Persona que posee un espacio o recibe acceso                        | David                                |
| `Workspace`        | Organización o espacio personal que controla los datos y el consumo | Davion Software                      |
| `Brand`            | Identidad editorial con cuentas, contenido y permisos propios       | Mamiro                               |
| `SocialConnection` | Autorización del proveedor que permite operar cuentas               | Consentimiento OAuth                 |
| `SocialAccount`    | Destino concreto en una red                                         | Cuenta de Mamiro en X                |
| `Agent`            | Identidad estable de una integración con una o más credenciales     | Asistente personal                   |
| `ApiKey`           | Credencial revocable del agente para un entorno                     | Clave de producción del asistente    |
| `Grant`            | Acciones permitidas sobre recursos concretos y autonomía            | Programar para Mamiro con aprobación |
| `BillingAccount`   | Responsable del pago de una suscripción                             | Pagador de Davion y Personal         |

Usamos `Workspace` para representar la organización. Añadir otra entidad con el mismo dueño, miembros y límites obligaría a decidir cuál de las dos administra cada permiso. El nombre de una marca puede coincidir con el del espacio. La marca Davion Software representa la voz corporativa y es hermana de Mamiro, 2post, Kaseis, Gachia y Futrob. Dar acceso a la voz corporativa abarca únicamente esa marca.

## Aplicación al caso de Davion

| Espacio         | Marca                                  | Destinos previstos                                                        | Cantidad |
| --------------- | -------------------------------------- | ------------------------------------------------------------------------- | -------: |
| Davion Software | Davion Software                        | LinkedIn de empresa, X, TikTok e Instagram profesional                    |        4 |
| Davion Software | Mamiro, 2post, Kaseis, Gachia y Futrob | X, Bluesky e Instagram profesional por producto                           |       15 |
| Personal        | davosdo.dev                            | X, Bluesky, Instagram profesional, LinkedIn personal y página de Facebook |        5 |

David usa una sola cuenta. Davion Software registra el consumo de sus 19 destinos y Personal el de sus 5 destinos. Ambos pueden compartir una suscripción. El pagador asigna límites a cada espacio y recibe el desglose de consumo. El equipo de Davion solo ve los datos para los que tiene permiso en Davion. El inventario expresa los destinos deseados. La disponibilidad depende de la red y del tipo de cuenta.

## Propiedad, acceso y pago

| Pregunta                        | Fuente de autoridad                              | Efecto                                                                      |
| ------------------------------- | ------------------------------------------------ | --------------------------------------------------------------------------- |
| ¿Quién puede transferir Mamiro? | Espacio propietario de la marca                  | Su dueño inicia la transferencia y el dueño de destino la acepta.           |
| ¿Quién publica?                 | Permisos vigentes para la marca, acción y cuenta | Se puede retirar el acceso de un agente o agencia sin cambiar la propiedad. |
| ¿Quién paga?                    | Suscripción y asignación comercial aceptada      | El pago cubre consumo. El acceso editorial se concede por separado.         |

Una agencia puede recibir acceso a una marca del cliente o crearla en su propio espacio y transferirla después. Por ejemplo, el cliente puede recuperar la gestión y conservar a la agencia como pagador por acuerdo explícito. Si termina el patrocinio, el cliente conserva su marca.

## Una conexión para varios espacios

El asistente tiene una identidad estable. Cada espacio autoriza al mismo agente mediante su ID, sin recibir su secreto. La clave identifica al agente y al entorno. El servidor resuelve los permisos actuales de cada recurso. Rotar la clave mantiene la identidad y revocar el permiso de Davion conserva el de Personal.

| Consulta o acción                                      | Comportamiento esperado                                                                                  |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| «¿Qué tengo programado esta semana?»                   | Una consulta reúne los resultados permitidos e identifica espacio, marca y cuenta en cada fila.          |
| «Programa el anuncio de Mamiro en X»                   | Se eligen Davion Software, Mamiro y su X. Se aplica la autonomía concedida para programar en esa cuenta. |
| «Publica en X» con varias marcas posibles              | El agente pide elegir la marca. El servidor rechaza una escritura sin contexto suficiente.               |
| «Dale acceso al agente de Mamiro a mi cuenta personal» | El dueño debe autorizarlo desde Personal. El acceso del agente a Mamiro resulta insuficiente.            |

## Delegación a una agencia

El cliente concede acceso a la agencia para marcas, cuentas, acciones, autonomía y duración concretas. La agencia asigna ese acceso a agentes propios identificados. El permiso efectivo queda acotado tanto por la delegación del cliente como por la asignación de la agencia. Una tercera agencia requiere autorización directa del cliente. Cada operación conserva la identidad que actuó y la delegación utilizada.

Una delegación para Mamiro en X se puede restringir a preparar contenido. El cliente puede permitir también la programación en Bluesky. Un agente de la agencia necesita su propia asignación en cada caso. La revocación del cliente invalida todas las asignaciones dependientes, también en conexiones MCP abiertas.

## Personas y agentes

En el piloto, el operador verifica a los revisores humanos durante el alta. El acceso de máquina se autoriza mediante permisos explícitos. Cuando exista login, una persona podrá tener varias membresías. Los roles serán conjuntos iniciales de permisos que se evalúan por recurso.

| Rol humano previsto        | Ámbito                | Facultades                                                      |
| -------------------------- | --------------------- | --------------------------------------------------------------- |
| Propietario                | Espacio               | Administrar acceso, aceptar delegaciones y transferir marcas    |
| Administrador              | Espacio               | Gestionar marcas, miembros e integraciones dentro de su mandato |
| Gestor                     | Marca                 | Gestionar sus cuentas y ejercer las funciones de publicación    |
| Publicador                 | Marca o cuenta        | Preparar, publicar, programar y cancelar según su autorización  |
| Editor                     | Marca                 | Crear y editar contenido y validar destinos                     |
| Lector                     | Recurso autorizado    | Consultar los datos concedidos                                  |
| Responsable de facturación | Cuenta de facturación | Gestionar suscripción, asignaciones y consumo comercial         |

La aprobación humana se concede expresamente. Un colaborador puede editar Mamiro y solo leer Kaseis. Al retirar una membresía se invalidan sus sesiones y delegaciones personales. Las automatizaciones del espacio tienen su propio ciclo de vida.

## De la intención al destino

1. La credencial verificada identifica al agente y al entorno. El cliente consulta los espacios y las marcas autorizadas. Dos marcas pueden tener el mismo nombre. La elección de destino se envía en cada operación.
2. Cada Post pertenece a una marca. Al crear contenido, el cliente indica la marca. Al operar sobre un Post existente, el servidor recupera la marca de ese Post.
3. Para cada red, el servidor resuelve la cuenta predeterminada de esa marca o valida la cuenta solicitada por ID. Si falta una selección válida, devuelve un error antes de reservar cuota. La respuesta identifica la marca y los destinos resueltos.
4. Al programar, el servicio fija cada destino. Si mañana cambia la cuenta predeterminada, el worker conserva la cuenta aceptada. Si se desconecta, aplica la cancelación definida en ACC-05.

Por ejemplo, para anunciar el lanzamiento de Mamiro desde el producto y desde la empresa, el agente crea dos Posts con claves de idempotencia distintas. Cada uno tiene su texto, sus destinos y su estado. Una autorización para publicar en Mamiro solo cubre el primer Post.

## Autonomía de un mismo asistente

El administrador configura una regla por agente y marca. Una excepción para una cuenta concreta reemplaza el valor de marca dentro de los límites que permite el propietario. Por ejemplo, un asistente puede trabajar así.

| Espacio         | Marca           | Regla de marca       | Excepción por cuenta                                                |
| --------------- | --------------- | -------------------- | ------------------------------------------------------------------- |
| Davion Software | Davion Software | Solicitar aprobación | X permite publicación directa. LinkedIn conserva la regla de marca. |
| Davion Software | Mamiro          | Publicación directa  | Ninguna                                                             |
| Davion Software | 2post           | Solo preparar        | Instagram permite solicitar aprobación                              |
| Personal        | davosdo.dev     | Solo preparar        | Ninguna                                                             |

Para las cuentas restantes de Davion y 2post se proponen valores conservadores. La autorización para publicar depende también de la acción concreta y la disponibilidad de la red. Una cuenta nueva hereda la regla de su marca solo si el agente tiene acceso a esa cuenta. Una marca sin configurar empieza en solo preparar.

Un anuncio de Davion para X y LinkedIn en una petición requiere revisión de ambos destinos. La persona ve el contenido final de cada uno y la hora. Si quiere enviar X de inmediato mientras revisa LinkedIn, puede pedir dos envíos independientes. En cualquier caso, modificar el texto, las imágenes, las cuentas o la hora exige volver a evaluar la autorización.

## Recorrido de una aprobación

| Paso                                  | REST                                       | MCP                              |
| ------------------------------------- | ------------------------------------------ | -------------------------------- |
| Identificar los espacios permitidos   | `GET /v1/workspaces`                       | `list_workspaces`                |
| Localizar marca y cuenta              | `GET /v1/brands` y `GET /v1/accounts`      | `list_brands` y `list_accounts`  |
| Verificar contenido y autonomía       | `POST /v1/posts/:id/validate`              | `validate_post`                  |
| Pedir el envío inmediato o programado | `POST /v1/posts/:id/publish` o `/schedule` | `publish_post` o `schedule_post` |
| Abrir la decisión humana              | `POST /v1/approvals/:id/review`            | `review_approval`                |
| Consultar la decisión y los destinos  | `GET /v1/approvals/:id`                    | `get_approval`                   |

Si la publicación requiere aprobación, ambos canales devuelven el mismo identificador al repetir la operación con la misma clave de idempotencia. La persona autorizada revisa y firma la decisión. Una aprobación válida produce un único conjunto de publicaciones. El [contrato técnico](../TRD.md#31-autonomía-efectiva-y-decisión-humana) detalla concurrencia, caducidad y auditoría.

## Transferencia de una marca

La agencia propone la entrega y el dueño del espacio cliente acepta el inventario. La marca pasa al cliente junto con borradores, contenido, medios conservados, revisiones e historial editorial. Las cuentas quedan como referencias históricas hasta que el cliente reconecte sus redes. Los pendientes pasan a una lista de revisión y requieren una nueva decisión, con los permisos y la autonomía del cliente.

El origen conserva la evidencia comercial y de auditoría de su período. Las claves, tokens sociales, webhooks y permisos de la agencia quedan fuera de la entrega. Para seguir gestionando la marca la agencia necesita una delegación nueva. El cliente puede cambiar quién paga de forma independiente.
