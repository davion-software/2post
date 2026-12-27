# 2post: Product Requirements Document (PRD)

| Campo | Valor |
|---|---|
| Versión | 0.17 (catálogo de lanzamiento y ciclos por suscripción) |
| Fecha | 2026-12-16 |
| Estado | Identidad, permisos y suscripciones disponibles en el [piloto local](references/P1.md). Se acepta texto en [P2](references/P2.md). El [worker de P3](references/P3.md) ejecuta texto con cuentas simuladas. [P4](references/P4.md) verificó texto, OAuth, reconexión y recuperación de errores en Bluesky. [P5](references/P5.md) verificó una publicación real con imagen y texto alternativo en Bluesky y el uso multired en pruebas. [P6](references/P6.md) verifica en local los webhooks, la recuperación de eventos y la entrega de marcas entre titulares. [P7](references/P7.md) comprueba el piloto MCP por HTTP local y las decisiones conversacionales con un cliente de prueba. [P8](references/P8.md) está en curso con informes de fiabilidad y ensayos locales de carga y restauración. |
| Fuente | `docs/references/PRODUCT-BRIEF.md` (síntesis fiel del borrador original de 47 secciones) |
| Documentos derivados | [TRD](TRD.md), [Backend Schema](BACKEND-SCHEMA.md) e [Implementation Plan](IMPLEMENTATION-PLAN.md) |

Refinamiento inicial: Claude Opus 5.5, esfuerzo high, mediante subagente. Integración posterior: contratos conciliados con TRD y Schema; se precisaron confirmación remota asíncrona, evidencia de reconciliación y preservación del historial. Investigación oficial consultada en [Integration Research](references/INTEGRATION-RESEARCH.md). La versión 0.3 integra las respuestas del founder del 2026-10-21 a Q-01–Q-11 (§18 y §19). La versión 0.4 incorpora su aprobación del presupuesto y los planes propuestos, el lanzamiento de pago con operación manual y Node.js 24. Se conserva Fastify tras verificar el anuncio de platform-node. Ver [plan comercial](COMMERCIAL-PLAN.md).

## 0. Cómo leer este documento

- **Idioma.** Prosa en español; identificadores, rutas, campos, enums y códigos de error en inglés.
- **Fases.** Cada requisito lleva una etiqueta: **[P]** obligatorio desde el piloto parcial, **[M]** obligatorio para declarar el MVP objetivo, **[F]** futuro, fuera del MVP. Lo marcado [P] también es [M].
- **Fuerza.** "Debe" es obligatorio. "Debería" es recomendado y se puede posponer con una decisión registrada.
- **IDs.** `ÁREA-NN` para requisitos, `AC` para sus criterios de aceptación, `D-NN` para decisiones, `Q-NN` para preguntas abiertas, `G-NN` para puertas externas, `E2E-NN` para escenarios de aceptación.
- **Propuesta frente a hecho.** Los valores numéricos marcados *(propuesta)* son valores iniciales razonables que el TRD puede ajustar sin cambiar el PRD. Las capacidades de redes sociales, SDKs y clientes MCP son **hipótesis por verificar**, nunca hechos, hasta pasar su puerta (§4.3).
- **Autoridad.** No se usa como referencia el antiguo repositorio Django `thedavos/2post`.

## 1. Resumen

2post permitirá a profesionales, empresas y agencias gestionar las publicaciones de sus marcas y clientes. La primera entrega se centra en la API REST y el servidor MCP. Una aplicación, una automatización o un agente podrá conectar cuentas con autorización humana, crear contenido, publicar o programar en varias cuentas, seguir el resultado por destino y cancelar trabajo pendiente. El panel web incorporará después estos mismos flujos sobre la API.

El caso de referencia reúne una empresa, cinco productos y una marca personal con 24 destinos en seis redes. Para probar la selección de cuentas desde el primer flujo bastan dos marcas con cuentas de la misma red. Una credencial limitada a una de ellas debe poder operar sin exponer ni seleccionar la cuenta de la otra. El alcance de redes verificadas para el MVP se define en §4.1.

La abstracción es multired pero no esconde limitaciones: cada red declara lo que soporta, 2post valida contra eso y rechaza lo que no cabe en lugar de alterarlo.

2post vende acceso a su infraestructura desde el lanzamiento, con cobro externo y activación manual por workspace. El MVP incluye planes y límites operativos, sin registro público ni motor propio de suscripciones. La plataforma web y la asistencia de contenido por IA elegida por el usuario se construyen después (§16).

## 2. Problema y propuesta de valor

Integrar la publicación en cada red por separado exige OAuth propio, tokens, límites de formato, errores heterogéneos, rate limits y reintentos. Un agente de IA añade dos riesgos: publicar en la cuenta equivocada y duplicar publicaciones al reintentar una llamada.

2post resuelve:

1. Una sola integración (REST o MCP) para varias redes.
2. Operaciones semánticas con respuestas estructuradas y errores accionables.
3. Idempotencia en la API y ejecución que no duplica por reintentos automáticos.
4. Estado consultable por destino, con webhooks firmados.
5. Selección de cuentas explícita y acotable por API key.

## 3. Personas y trabajos por resolver

| Persona | Necesita | Requisitos principales |
|---|---|---|
| Developer / product builder | API estable, keys, documentación, webhooks, errores claros | API, KEY, WHK, ERR |
| Agente de IA | Herramientas seguras, cuentas explícitas, estado consultable, idempotencia | MCP, TGT, IDM, EXE |
| Automation builder | Operar todo por API sin dashboard | API, ACC (connect links), WHK |
| Founder / operador | Arrancar workspaces, diagnosticar, ver métricas | IDN, OBS, MET |

Trabajos (JTBD):

- **J1** Publicar el mismo contenido en varias redes y cuentas en una llamada.
- **J2** Programar publicaciones para un instante exacto.
- **J3** Que un agente publique en nombre del usuario sin riesgo de cuenta arbitraria.
- **J4** Diagnosticar fallos y reintentar de forma segura.
- **J5** Elegir entre varias cuentas de la misma red.

## 4. Alcance por fase y puertas externas

### 4.1 Producto objetivo (MVP)

- Organizaciones, marcas, agentes con permisos por recurso y acción, aprobación humana y claves con scopes y entornos `test`/`live` aislados.
- Conexión de cuentas por OAuth humano mediante enlace de conexión.
- El MVP exige X, Bluesky y perfiles personales de LinkedIn verificados en producción por REST y MCP. Una página de empresa de LinkedIn tiene permisos y pruebas independientes.
- Texto con o sin enlaces y una imagen opcional por publicación. La imagen llega por carga binaria o multipart, por URL HTTPS pública o como `mediaId` ya cargado, y se publica sin metadatos EXIF ni GPS.
- Posts reutilizables, overrides por red y por destino, publicación inmediata y programada, cancelación, edición y reprogramación de lo programado, retry seguro y reconciliación de resultados desconocidos.
- REST `/v1`, MCP sobre Streamable HTTP, webhooks firmados, feed de eventos, rate limits, logs sin secretos, métricas definidas.
- Integraciones live mediante adapters directos de Social SDK detrás de `SocialGateway` (D-16).
- Producción alojada en Railway (D-23).

El lanzamiento comercial usa los planes y límites de §12.5. Un piloto de 3 a 5 design partners puede recibir acceso gratuito explícito y acotado; no crea un plan gratuito de X para el público.

#### Prioridad de las integraciones

Los 24 destinos de [Davion y Personal](adr/0004-organizaciones-y-marcas.md#aplicación-al-caso-de-davion) se distribuyen entre seis redes. LinkedIn requiere dos integraciones funcionales en el mismo adaptador. El orden de la tabla orienta la implementación. Cada etapa exige verificar los destinos que incluye antes de anunciar su disponibilidad.

| Orden | Etapa | Red y cuenta | Destinos | Motivo |
|---|---|---|---:|---|
| 1 | MVP | Bluesky | 6 | Probar el flujo completo con los cinco productos y la marca personal mientras se valida el gasto de X. |
| 2 | MVP | X | 7 | Es la primera integración que cubre las siete marcas. Validar el prepago y las cuotas antes del envío. |
| 3 | MVP | LinkedIn personal | 1 | Dar a davosdo.dev un canal profesional y verificar la autorización de miembro. |
| 4 | Primera ampliación | Instagram profesional | 7 | Completar las tres redes de cada producto y sumar Instagram a la empresa y a la marca personal. |
| 5 | Primera ampliación | LinkedIn empresa | 1 | Publicar como página de Davion Software con la autorización de un administrador. |
| 6 | Segunda ampliación | Página de Facebook | 1 | Completar los cinco destinos de davosdo.dev con una página propia. |
| 7 | Segunda ampliación | TikTok | 1 | Completar Davion Software tras validar la experiencia de publicación y la auditoría para visibilidad pública. |

El MVP cubriría 14 destinos, la primera ampliación 22 y la segunda 24. Son objetivos de cobertura. Los criterios de disponibilidad se comprueban por red, tipo de cuenta y formato. Las pruebas del MVP usan el alcance de NET-02. Las ampliaciones tienen sus propios criterios en el [plan de implementación](IMPLEMENTATION-PLAN.md#ampliaciones-después-del-mvp).

#### Formatos de publicación por red

Cada fila define el alcance de una cuenta en REST y MCP para publicación inmediata y programada. La primera columna de formatos se entrega al incorporar esa cuenta. Después del MVP se priorizan video nativo, Reels y el flujo de TikTok por delante de galerías e hilos. La [investigación por formato](references/INTEGRATION-RESEARCH.md#formatos-de-publicación) recoge la evidencia que falta contrastar en las cuentas de 2post.

| Destino | Al integrar la cuenta | Prioridad de video | Ampliaciones posteriores propuestas |
|---|---|---|---|
| Bluesky | Texto con o sin enlaces y una imagen opcional | Un video nativo | Galería de 2 a 4 imágenes e hilos |
| X | Texto con o sin enlaces y una imagen opcional | Un video nativo | Galería de 2 a 4 imágenes e hilos |
| LinkedIn personal | Texto con o sin enlaces y una imagen opcional | Un video nativo | Varias imágenes o un documento PDF |
| Instagram profesional | Una foto JPEG con pie de foto | Un Reel | Carrusel de fotos |
| LinkedIn empresa | Texto con o sin enlaces y una imagen opcional | Un video nativo de la página | Varias imágenes o un documento PDF |
| Página de Facebook | Texto con o sin enlaces y una imagen opcional | Un Reel de la página | Varias fotos |
| TikTok | Un video con descripción, privacidad y consentimiento del creador | Incluido desde su integración | Publicación de fotos |

- Los enlaces son URL en el texto. En Bluesky se marcan con facets (NET-03). Una tarjeta con imagen, título y descripción personalizados es un formato aparte que queda fuera del MVP.
- Una imagen sin texto solo se permite si la cuenta admite `allowEmptyWithMedia`. El texto alternativo pertenece a cada imagen. Instagram y TikTok requieren un archivo. Un enlace en el pie de foto carece de garantía de ser clicable.
- Para video se propone empezar con un MP4 por destino y validar duración, códecs, peso y dimensiones por cuenta. Una publicación puede usar un Reel en Instagram y una foto en X mediante variantes de contenido (§6.2). Si falta una variante compatible, falla la validación del lote.
- Un hilo será una secuencia de mensajes definida por el autor. Cada segmento requiere seguimiento propio. Quedan sin fecha las historias, los GIF animados, las encuestas, las citas, los directos y los carruseles mixtos.

### 4.2 Piloto parcial

Un piloto es una entrega verificable antes del MVP completo. Se declara cuando:

- Todo lo marcado [P] funciona en `test` con el gateway simulado.
- Al menos **una** red ha pasado su puerta y cumple NET-02 en `live` (§12.3).
- REST y MCP (Streamable HTTP) operan sobre las mismas capacidades.
- Las métricas de §15 se recogen; sus objetivos no se comprometen todavía.
- Los workspaces los crea el operador (no hay registro público).

Cualquier red sin puerta superada aparece como `unavailable` en `live` y no admite conexiones ni publicaciones.

### 4.3 Puertas externas

Las puertas son dependencias fuera del control del código. Ningún documento puede declararlas superadas sin la evidencia indicada.

| ID | Puerta | Bloquea | Evidencia para superarla |
|---|---|---|---|
| G-01 | Acceso a la API de X con pago por consumo: app de desarrollador de 2post, créditos, permisos de escritura y subida de media | X en `live` | App con créditos, publicación de texto e imagen desde una cuenta real, precio vigente por operación (con y sin URL) con enlace y fecha, presupuesto aprobado y topes de gasto configurados (COST-01 a COST-03) |
| G-02 | Acceso al perfil de miembro de LinkedIn | LinkedIn personal en `live` | App con `w_member_social`, publicación real de texto e imagen, caducidad de tokens documentada |
| G-03 | Bluesky / AT Protocol: modelo de autenticación (OAuth de AT Protocol frente a app password) y publicación de imagen | Bluesky en `live` | Decisión D-08 confirmada, publicación real de texto e imagen |
| G-04 | Capacidades efectivas de los adapters directos de Social SDK (`@opencoredev/social-sdk`) por red. La identidad del paquete ya está decidida (D-16) | Declarar `available` una red respaldada por el SDK | Pruebas de integración con la versión fijada: conexión, texto, imagen, errores y clasificación de resultados (§12.2, NET-02) |
| G-05 | Compatibilidad de agentes personales concretos (Muse, Grokbot u otros) con el MCP remoto de 2post | Afirmar compatibilidad con ese agente. **No bloquea el MVP** (D-17) | Fila de la matriz §10.3 completada con build, transporte, auth, versión y fecha |
| G-06 | Dominio HTTPS público y URLs de callback OAuth registradas en cada red | Cualquier red en `live` | Callback funcional en el dominio de producción |
| G-07 | Política de privacidad y términos publicados | Revisiones de las redes que lo exijan | URLs públicas |
| G-08 | Instagram profesional | Primera ampliación | Autorizar una cuenta profesional, verificar acceso de terceros y publicar una imagen JPEG con pie de foto y enlace al resultado. Verificar cada modalidad Business o Creator que se ofrezca. |
| G-09 | Página de LinkedIn | Primera ampliación | Acceso a Community Management, `w_organization_social`, rol habilitado, selección explícita de página y publicación atribuida a la organización. |
| G-10 | Página de Facebook | Segunda ampliación | Selección de página, permisos de publicación y evidencia de que el autor del envío es la página elegida. |
| G-11 | TikTok público | Segunda ampliación | Aplicación auditada, aprobación del permiso de publicación, elección de privacidad y consentimiento del creador antes de subir un video. Comprobar el resultado público. |

G-08 a G-11 pertenecen a entregas posteriores al MVP. La [investigación de integraciones](references/INTEGRATION-RESEARCH.md#redes) registra las fuentes y condiciones de cada red.

- X API: https://docs.x.com/
- LinkedIn (Microsoft Learn): https://learn.microsoft.com/en-us/linkedin/
- Bluesky: https://docs.bsky.app/ y AT Protocol OAuth: https://atproto.com/specs/oauth
- Model Context Protocol: https://modelcontextprotocol.io/specification

### 4.4 Fuera del MVP

Inbox, respuesta a comentarios, analytics avanzados, listening, campañas, calendario colaborativo, generación o asistencia de contenido por IA, análisis de competencia, CRM, ads, importación CSV masiva, video, varias imágenes por publicación, Threads, Instagram, páginas de organización de LinkedIn, backends gestionados de Social SDK, `missedSchedulePolicy` configurable, equipos y roles personalizables, aprobaciones en varias etapas, plantillas, recurrencia, facturación automatizada y suscripciones self-serve, registro público, borrado de publicaciones ya hechas en la red, panel editorial.

## 5. Principios de producto

| ID | Principio |
|---|---|
| PR-01 | La API REST define el contrato de cada operación. Las herramientas MCP de §10.2 se entregan junto con sus operaciones REST y comparten casos de uso, permisos e idempotencia. El panel web posterior consumirá la misma API. |
| PR-02 | Explícito antes que implícito: nunca se elige una cuenta, se recorta un texto o se reintenta un envío ambiguo sin que el llamante lo vea o lo pida. |
| PR-03 | Honestidad del resultado: 2post no promete exactly-once externo. Si no sabe si algo se publicó, lo dice (`unknown`). |
| PR-04 | Dominio independiente de proveedor: el dominio no importa SDKs ni clientes de redes. Todo pasa por `SocialGateway`; Social SDK solo vive dentro de los adapters. |
| PR-05 | Monolito modular: un despliegue con proceso API stateless y proceso worker, PostgreSQL como única fuente de verdad y de coordinación. Sin microservicios. |
| PR-06 | Solo se expone lo verificado: una red, formato o cliente aparece como soportado cuando ha pasado su puerta. |
| PR-07 | Sin tablas especulativas: el roadmap no crea estructuras vacías; la extensibilidad se resuelve con límites de módulo y ownership por workspace. |

## 6. Modelo de dominio conceptual

Este apartado fija conceptos e invariantes. Los nombres de tablas, columnas e índices los decide el Backend Schema.

### 6.1 Entidades

| Entidad | Propósito | Campos conceptuales mínimos |
|---|---|---|
| `User` | Persona que puede poseer varios espacios o revisar envíos. Alta asistida en el piloto. | `id`, `email`, `createdAt` |
| `Workspace` | Organización o espacio personal que controla los datos y el consumo. | `id`, `name`, `ownerUserId`, `createdAt` |
| `Brand` | Identidad editorial del workspace. Agrupa cuentas, contenido y destinos en un entorno. | `id`, `workspaceId`, `environment`, `name`, `version`, `createdAt` |
| `Environment` | `test` o `live`. No es una entidad propia sino una dimensión obligatoria de todo recurso de workspace. | — |
| `Agent` | Identidad de integración administrada desde un espacio de origen. | `id`, `homeWorkspaceId`, `environment`, `name`, `status` |
| `ApiKey` | Credencial administrativa local o de agente. | `id`, `homeWorkspaceId`, `agentId?`, `environment`, `name`, `prefix`, `last4`, `secretHash`, `createdAt`, `expiresAt?`, `revokedAt?` |
| `Grant` | Autorización de acceso emitida por el espacio del recurso. | `id`, `workspaceId`, `environment`, `subject`, `resource`, `action`, `autonomy`, `parentGrantId?`, `expiresAt?` |
| `ApprovalRequest` | Intención pendiente de una decisión humana. | `id`, `workspaceId`, `environment`, `brandId`, `postId`, `agentId`, `action`, `targets`, `snapshotHash`, `status`, `expiresAt`, `decision?` |
| `BillingAccount` | Pagador de una suscripción que puede cubrir varios espacios. | `id`, `payerUserId`, `subscriptionId`, asignaciones por espacio |
| `ConnectSession` | Enlace de conexión OAuth de un solo uso. | `id`, `workspaceId`, `environment`, `brandId`, `network`, `reconnectAccountId?`, `status`, `expiresAt`, `accountId?`, `error?` |
| `SocialAccount` | Cuenta social conectada. | `id`, `workspaceId`, `environment`, `brandId`, `network`, `externalAccountId`, `accountType` (`personal`/`organization`), `username`, `displayName`, `provider`, `providerAccountId?`, `status`, `isDefault`, `connectedAt`, `updatedAt`. Credenciales cifradas y nunca devueltas. |
| `Media` | Archivo privado de una marca. Imagen en el MVP. | `id`, `workspaceId`, `environment`, `brandId`, `type` (`image`), `mimeType`, `sizeBytes`, `width`, `height`, `sha256`, `source` (`upload`/`url`/`variant`/`copy`), `saved`, `name?`, `tags`, `version`, `sourceMediaId?`, `metadataStripped`, `status`, `expiresAt?`, `createdAt` |
| `Post` | Contenido reutilizable. | `id`, `workspaceId`, `environment`, `brandId`, `content`, `overrides` (por red), `targets` (cuentas preparadas), `version`, `status` derivado, `publicationCounts`, `createdAt`, `updatedAt` |
| `Publication` | **Destino lógico**: un Post hacia una SocialAccount, con contenido congelado. | `id`, `brandId`, `postId`, `socialAccountId`, `network`, `content` (snapshot efectivo), `contentVersion`, `scheduledAt?`, `timeZone?`, `status`, `version`, `nextAttemptAt?`, `attemptCount`, `externalId?`, `externalUrl?`, `publishedAt?`, `late`, `lateBySeconds?`, `lastError?`, `resolution?`, `cancelReason?`, timestamps |
| `PublicationAttempt` | **Cada ejecución** contra el proveedor. Historia append-only. | `id`, `publicationId`, `number`, `claimedAt`, `dispatchStartedAt?`, `completedAt?`, `outcome`, `error?`, `providerRequestId?`, `httpStatus?`, `retryAfter?`, `workerId` |
| `WebhookEndpoint` | Destino de eventos. | `id`, `workspaceId`, `environment`, `brandId`, `url`, `events[]`, `status`, `secretHash`/secreto cifrado, `createdAt` |
| `Event` | Hecho de dominio publicado a webhooks y al feed. | `id`, `type`, `workspaceId`, `environment`, `brandId`, `createdAt`, `actor`, `data` |
| `WebhookDelivery` | Intento de entrega de un Event a un endpoint. | `id`, `eventId`, `endpointId`, `attempt`, `status`, `httpStatus?`, `nextAttemptAt?` |
| `IdempotencyRecord` | Respuesta guardada por clave de idempotencia. | `workspaceId`, `environment`, `key`, `requestHash`, `status`, `response`, `expiresAt` |

### 6.2 Contenido

```
Content {
  text: string            // exacto, sin normalizar
  media: MediaRef[]       // 0..1 en el MVP
}
MediaRef { mediaId: string, altText?: string }
```

El [modelo multired](adr/0005-publicacion-multired.md) establece un Post por marca y una Publication por cuenta aceptada. El contenido común es completo. Las variantes admiten solo los campos que cambian. Para resolver cada campo de una cuenta, usar el primer valor explícito de esta lista.

1. `targets[i].content` de la petición de envío o validación, solo para esa operación.
2. `content` guardado en el Post para el mismo `accountId`.
3. `overrides[network]` del Post.
4. `content` raíz del Post.

Omitir `text` o `media` hereda ese campo. `text: ""` quita el texto. `media: []` quita la imagen. Una lista de medios explícita sustituye la lista completa con sus textos alternativos. Se rechazan campos de contenido nulos y resultados sin texto ni archivo. Solo se permite una imagen sin texto cuando lo admite el destino. Una variante de contenido que referencia archivos existentes conserva la autonomía del agente, salvo que use una adaptación de MED-09 o corresponda revisión por otra regla.

### 6.3 Invariantes

- **INV-01** Todo recurso de workspace pertenece a exactamente un `(workspaceId, environment)` y solo es visible con autorización vigente para ese par y recurso.
- **INV-02** El contenido de una Publication se copia al crearla. Editar el Post después no la modifica. Solo PUB-07 puede crear otra versión del snapshot antes del primer claim; las versiones anteriores se conservan.
- **INV-03** Para un mismo `(postId, socialAccountId)` existe como máximo una Publication no terminal (estados activos o `unknown`).
- **INV-04** Ningún `PublicationAttempt` tiene `dispatchStartedAt < Publication.scheduledAt`.
- **INV-05** Un intento con `dispatchStartedAt` no nulo y sin resultado concluyente nunca se vuelve a despachar automáticamente, salvo que la red tenga `idempotentCreate` verificado (EXE-09).
- **INV-06** `Post.status` es función pura de los estados de sus Publications (§9.3).
- **INV-07** Logs, eventos y errores nunca contienen tokens de redes, secretos ni URLs de conexión completas. Las únicas respuestas con secretos son creación de API key, creación o rotación de secreto webhook y creación del enlace de conexión; se entregan una vez al caller autorizado y no se guardan en un replay recuperable.
- **INV-08** Una misma identidad externa puede estar conectada en varios workspaces, pero cada conexión es independiente: autorización, credenciales y acceso nunca se comparten ni se infieren entre workspaces (ACC-09).
- **INV-09** Una cuenta, un Post y un recurso multimedia pertenecen a una sola marca. Cada Publication une un Post con una cuenta de la misma marca, workspace y entorno. Un envío para varias marcas requiere un Post por marca.

## 7. Requisitos funcionales

### 7.1 Identidad, bootstrap y workspace (IDN)

**IDN-01 [P]** El operador crea User, Workspace y las keys iniciales con un comando administrativo del monolito, sin endpoint público.
- AC1: Ejecutar el bootstrap con `email` y `workspaceName` crea un User, un Workspace y dos keys de administración (una `test`, una `live`) con todos los scopes.
- AC2: Los secretos de las keys se muestran una sola vez en la salida del comando; repetir el comando no puede recuperarlos.
- AC3: Si el email ya existe, el comando falla salvo que se pida explícitamente un workspace adicional para ese User.
- AC4: El titular conserva las claves administrativas. La invitación de un desarrollador entrega una clave operativa `test` para la marca de demostración de API-01. Opcionalmente entrega una segunda clave de integración para gestionar cuentas y webhooks sin publicar. La activación de `live` requiere autorización independiente.

**IDN-02 [P]** `GET /v1/me` y `whoami` identifican la credencial, agente, entorno y espacios autorizados. Para cada espacio devuelven los permisos efectivos agrupados por marca, cuenta y acción, con su autonomía y vigencia. Conservan la vista de un espacio al seleccionar uno o tener acceso a uno solo. La consulta funciona con cualquier clave válida y omite secretos, digests e información comercial fuera de COM-04.

**IDN-03 [F]** Registro self-serve con login humano (por ejemplo magic link) y gestión de miembros. Fuera del MVP; el modelo `Workspace.ownerUserId` es la base.

#### Marcas (BRD)

**BRD-01 [P]** Cada workspace representa una organización o un espacio personal. Un usuario puede poseer varios espacios. Una marca tiene un único espacio propietario vigente. La titularidad de la marca, la delegación editorial y el pago se gestionan de forma independiente. Los espacios del mismo dueño pueden compartir suscripción con consumo separado. Ver el [modelo de acceso](adr/0004-organizaciones-y-marcas.md).

**BRD-02 [P]** Tras el bootstrap, la clave administrativa permite crear marcas mediante `POST /v1/brands` con `name` no vacío. La respuesta incluye ID estable, nombre, entorno y versión. `PATCH /v1/brands/:id` admite únicamente renombrar con `If-Match`. La transferencia de titularidad tiene un procedimiento separado. El archivo y las membresías con login llegan después.
- AC1: `GET /v1/brands` y `GET /v1/brands/:id` muestran solo las marcas autorizadas. Un nombre repetido requiere identificar la marca por ID. Un agente con varias coincidencias pide al usuario que elija.
- AC2: Cada operación que crea una conexión, cuenta simulada, Post, envío directo, medio o webhook exige `brandId` incluso si solo hay una marca. Para media REST se envía en la query y para las demás altas en el JSON. MCP lo recibe como argumento. Omitirlo devuelve `422 brand_required`. Los recursos existentes toman la marca de su registro. El servidor valida el acceso antes de resolver los destinos.
- AC3: Los listados de recursos de marca aceptan `brandId` como filtro. Sin filtro, solo agregan recursos autorizados de la clave. Un recurso de marca no concedida se trata como inexistente (`404 not_found`). Para referencias internas se conserva el error genérico específico del contrato, como `media_not_found`. Mezclar destinos de dos marcas visibles devuelve `422 brand_mismatch` y revierte todo el lote.

**BRD-03 [P]** El cliente puede delegar permisos a una agencia o aceptar una marca creada por ella. La transferencia requiere consentimiento verificable de ambos titulares. Incluye contenido, medios retenidos e historial editorial. El destino debe reconectar sus cuentas y revisar todo lo pendiente antes de reanudar. Las credenciales, permisos, cuotas y cobros históricos permanecen bajo el control de su origen. El piloto admite una operación asistida por el operador.

### 7.2 API keys y scopes (KEY)

**KEY-01 [P]** Formato `2p_test_<secreto>` y `2p_live_<secreto>`, con al menos 32 bytes aleatorios de entropía *(propuesta)*. Se almacena solo un hash y, para mostrar, prefijo y últimos 4 caracteres.
- AC1: Ninguna lectura de la base de datos permite reconstruir el secreto.
- AC2: El prefijo de entorno coincide siempre con el entorno de la key; una key `2p_test_` nunca accede a recursos `live`.

**KEY-02 [P]** Las claves administrativas del bootstrap gobiernan un espacio y entorno. El propietario crea una identidad `Agent` por asistente o integración. Admite varias claves para rotación. Los permisos se conceden al agente. La clave se utiliza tanto en REST como en MCP.
- AC1: Solo el administrador de origen puede emitir, listar y revocar credenciales del agente. El secreto se devuelve una vez. La administración de credenciales de otro espacio queda fuera del alcance de una delegación editorial.
- AC2: Cada espacio autoriza al agente por su ID mediante permisos locales. La creación de un agente por sí sola concede cero acceso editorial. Solo el titular o su administrador autorizado puede asignar permisos de su espacio dentro de sus propias facultades y vigencia.
- AC3: Una clave administrativa de reemplazo queda limitada al espacio y entorno de la emisora. Las claves de agentes carecen de facultades de administración de claves, delegación, transferencia y pago.
- AC4: La revocación de credenciales se hace efectiva en ≤ 5 s en REST y MCP. Retirar un permiso bloquea las nuevas operaciones cubiertas por él incluso en sesiones abiertas. Rotar una clave conserva los permisos de la identidad. Para retirar al agente de todos los espacios se deshabilita la identidad.
- AC5: Se impide revocar la última clave administrativa vigente de un espacio y entorno (`409 last_admin_key`).

**KEY-03 [P]** Scopes mínimos:

| Scope | Permite |
|---|---|
| `brands:read` | Listar y consultar marcas autorizadas |
| `brands:manage` | Crear y renombrar marcas en el espacio |
| `accounts:read` | Listar y leer cuentas y redes |
| `accounts:manage` | Crear enlaces de conexión, marcar cuenta por defecto, desconectar |
| `posts:read` / `posts:write` | Leer / crear, editar, borrar posts; consultar / subir y organizar archivos de la marca |
| `media:export` | Autorizar la copia explícita de archivos desde la marca de origen |
| `publications:read` | Leer publications, attempts y eventos |
| `publish` | Publicar, programar, editar programadas, cancelar, reintentar, resolver |
| `webhooks:manage` | Gestionar webhook endpoints |
| `keys:manage` | Administrar credenciales del espacio de origen y autorizaciones locales |
| `billing:read` | Consultar el consumo comercial del espacio autorizado |
| `autonomy:manage` | Configurar reglas dentro de una autorización administrativa vigente |
| `approvals:read` | Consultar las solicitudes autorizadas |
| `approvals:review` | Abrir el flujo de decisión para una persona autorizada |

- AC1: Cada endpoint y herramienta MCP declara su scope; sin él responde `403 insufficient_scope` indicando el scope requerido.
- AC2: `read_only` incluye `brands:read`, `accounts:read`, `posts:read` y `publications:read`. `editor` añade `posts:write`. `agent_publisher` añade `publish`, `approvals:read` y `approvals:review` a `editor`. Este último solo permite abrir la revisión humana. La autonomía se configura aparte. Administración de cuentas, claves, marcas y webhooks se concede por separado.

**KEY-04 [P]** Un permiso especifica beneficiario, workspace, entorno, marca, selección de cuentas, acción, autonomía y vencimiento opcional. Cada agente puede recibir varios permisos en distintos espacios dentro del mismo entorno. El servidor evalúa la operación concreta sobre cada recurso.
- AC1: La selección puede cubrir una marca completa o cuentas explícitas dentro de ella. Los recursos futuros solo entran con una selección dinámica explícita. El asistente personal puede recibir acceso a todas las marcas de dos espacios mediante dos autorizaciones independientes. Una selección vacía concede cero acceso.
- AC2: Para publicar, programar, editar programadas, cancelar y reintentar se concede cada acción de forma independiente bajo el scope `publish`. Leer o editar borradores y medios es un permiso de marca. Un permiso sobre una cuenta por sí solo nunca da acceso a toda la biblioteca. Conectar cuentas, cambiar predeterminadas o crear webhooks requiere autorización específica sobre la marca completa.
- AC3: Una cuenta fuera de la selección dentro de una marca visible da `403 account_not_allowed_for_key` al publicar. Un recurso de otro ámbito no concedido se oculta. Los filtros y conteos se aplican antes de paginar. Un Post con destinos preparados o aceptados ocultos se excluye de consultas y operaciones sobre el conjunto, incluida la cancelación. Las Publications individuales accesibles siguen disponibles con sus permisos. El feed filtra cada recurso con la misma regla.
- AC4: Una agencia recibe una delegación de la organización propietaria y puede asignarla a agentes propios dentro de sus límites. La revocación o caducidad del permiso de origen invalida las asignaciones derivadas. Los permisos de dos rutas distintas nunca se combinan para ampliar una misma acción.
- AC5: Las solicitudes nuevas y las aprobaciones pendientes requieren permisos vigentes. Las publicaciones ya aceptadas pertenecen a la marca y conservan los destinos fijados. Cancelarlas requiere una acción explícita, una desconexión o el procedimiento de transferencia. Revocar el acceso a una integración incluye revisar sus webhooks y pendientes.

**KEY-05 [M]** `expiresAt` opcional al crear la key; tras esa fecha la key no autentica (`401 api_key_expired`).

**KEY-06 [P]** Autonomía configurable por agente y marca. El administrador puede definir una excepción por cuenta social. Las tres modalidades se aplican a envíos inmediatos y programados en REST y MCP. El administrador local puede configurar el agente de otro espacio por ID, dentro de una concesión vigente para su marca. Las claves de agente nunca pueden escribir estas reglas.

| Modalidad | Comportamiento si tiene permiso para la acción |
|---|---|
| `draft_only` | Preparar y validar borradores. Publicar, programar o solicitar aprobación devuelve `403 draft_only`. |
| `approval_required` | Solicitar una decisión humana sobre el contenido final, destinos y hora. |
| `direct` | Aceptar la operación si supera las validaciones de cuenta, formato, red y consumo. Las variantes explícitas requieren revisión humana (MED-09). Una reducción automática (MED-02) solo añade un aviso. |

- AC1: Resolver primero la excepción específica del agente y cuenta, después el valor del agente y marca. En ausencia de ambos, aplicar `draft_only`. La configuración puede ser más permisiva para una cuenta que para el resto de la marca. El límite de la delegación y los permisos de acción siempre prevalecen. El agente no puede elevar su propio nivel.
- AC2: En un lote, un destino denegado impide toda la operación. Si alguno requiere aprobación, se revisa el lote completo. La respuesta de validación identifica cada cuenta y su modalidad efectiva. El cliente decide si crea operaciones independientes.
- AC3: El mismo control cubre `publish`, `publish_post`, `schedule_post`, edición, reprogramación, cancelación y reintentos manuales. Solo preparar también impide cancelar una publicación. La cancelación requiere permiso específico. La autonomía nunca sustituye un consentimiento exigido por la red.

#### Aprobación humana (APR)

**APR-01 [P]** Antes de aplicar PUB, evaluar KEY-06. Para revisión, la misma operación devuelve `202` con `approvalId`, `status: pending`, `postId`, destinos, hora de cada uno y caducidad. El envío directo de conveniencia crea el borrador en la misma transacción. En espera, el Post conserva su estado derivado y muestra la solicitud aparte. Solo al aprobar se acepta la operación, con sus publicaciones o revisiones, reservas, eventos y trabajo ejecutable. Una edición o cancelación pendiente de revisión deja vigente el envío anterior hasta confirmarse. La interfaz de revisión advierte del riesgo de que el envío original se ejecute antes de confirmar el cambio.

**APR-02 [P]** La persona autorizada aprueba o rechaza el lote exacto desde un flujo iniciado por REST o MCP. El agente con los permisos correspondientes puede iniciar la revisión y consultar su resultado. Solo una confirmación asociada a la identidad humana habilitada para todos los destinos decide. Se registra el solicitante, los permisos aplicados, el revisor, la versión, los destinos, las fechas, el canal, la decisión y el motivo de rechazo o invalidación. La aprobación es de un solo uso.
- AC1: Aprobar vuelve a validar permisos del solicitante y revisor, versión, medios, destinos, ventana horaria, cuotas y saldo. Se acepta una vez y se devuelven los IDs definitivos. Rechazar o retirar conserva el borrador y evita ese envío.
- AC2: Cambiar el contenido efectivo, la revisión, la hora o los destinos invalida la solicitud. Revocar el acceso o transferir la marca también la invalida. Reintentar una acción manual posterior requiere evaluar otra vez su autonomía.
- AC3: En solicitudes de envío o reprogramación, si quedan menos de 60 s para el primer destino programado, caduca la solicitud completa. Los inmediatos también esperan la aprobación y nunca se envían al caducar. Se puede corregir el horario y solicitar una nueva revisión.

### 7.3 Entornos test y live (ENV)

**ENV-01 [P]** Aislamiento real, no solo prefijo: cuentas, posts, publications, media, webhooks, eventos, claves de idempotencia, claves de API, marcas y solicitudes de aprobación llevan entorno y todas las consultas filtran por el entorno de la key.
- AC1: Un id de recurso `live` consultado con key `test` (o al revés) devuelve `404 not_found`, igual que un id inexistente.
- AC2: Hay tests automáticos de aislamiento cruzado (workspace y entorno) para cada endpoint de lectura y escritura.

**ENV-02 [P]** El entorno `test` nunca contacta redes reales. Usa `SimulatedGateway`.
- AC1: Ninguna petición saliente a dominios de redes sociales se origina desde un recurso `test` (verificable en logs y en tests con red bloqueada).

**ENV-03 [P]** Cuentas simuladas en `test`, creables por `POST /v1/test/accounts` con `brandId`, `network` y `behavior`, y también por el flujo de conexión (que en `test` muestra una página de consentimiento simulada).
- AC1: `behavior` admite al menos `success`, `fail_permanent`, `fail_retryable_then_success`, `rate_limited`, `timeout_unknown`, `reconnect_required`.
- AC2: Cada comportamiento produce siempre la misma secuencia de estados, para pruebas deterministas de clientes.
- AC3: Las redes aparecen en `test` como `test_only` aunque en `live` estén `unavailable`.

### 7.4 Cuentas sociales y OAuth humano (ACC)

**ACC-01 [P]** `POST /v1/accounts/connect` con `brandId`, `network` (y `reconnectAccountId` opcional) crea una ConnectSession y devuelve `{ id, connectUrl, expiresAt }`. El llamante (agente o app) entrega el enlace al humano.
- AC1: El enlace caduca a los 15 minutos *(propuesta)* y es de un solo uso. Se almacena solo el digest de su token, se consume atómicamente al iniciar una sesión de navegador vinculada al intento y no contiene la API key. El navegador recibe una cookie corta y CSRF token para terminar el OAuth y elegir cuenta. La posesión del enlace permite iniciar la conexión, no gestionar otros recursos del workspace.
- AC2: La página del enlace muestra el nombre del workspace, la marca, el entorno y la red antes de redirigir a la red, para que el humano confirme.
- AC3: El flujo OAuth usa `state` ligado a la sesión y PKCE cuando la red lo soporte. Un `state` reutilizado o caducado falla.
- AC4: En `live`, una red `unavailable` devuelve `409 network_unavailable`.
- AC5: El `connectUrl` completo no aparece en logs ni en eventos.

**ACC-02 [P]** `GET /v1/connect-sessions/:id` devuelve `pending | completed | expired | failed`, con `accountId` al completar o `error` al fallar (por ejemplo, consentimiento denegado).

**ACC-03 [P]** Al completar el OAuth, 2post guarda las credenciales cifradas, crea o reactiva la SocialAccount y emite `account.connected`.
- AC1: Reconectar la misma identidad externa en la misma marca, red y entorno conserva el ID. Si ya pertenece a otra marca del workspace en ese entorno, se rechaza con `409 account_unavailable` sin revelar la marca ni cambiar credenciales o destinos.
- AC2: En reconexión con `reconnectAccountId`, si la cuenta autorizada no coincide con la `externalAccountId` original, la sesión falla con `account_mismatch` y no cambia nada.
- AC3: La primera cuenta activa de una red en una marca y entorno queda `isDefault=true`. Conectar más cuentas de esa red no cambia el default.

**ACC-04 [P]** Estados de SocialAccount: `active`, `reconnect_required`, `disconnected`.
- AC1: Un rechazo de autenticación del proveedor (por ejemplo token revocado) o un refresh fallido de forma definitiva pasa la cuenta a `reconnect_required` y emite `account.reconnect_required`.
- AC2: Las publicaciones que llegan a su turno con la cuenta en `reconnect_required` fallan con `account_reconnect_required` (no se reintentan automáticamente).
- AC3: Reconectar devuelve la cuenta a `active`.

**ACC-05 [P]** `DELETE /v1/accounts/:id` desconecta: borra credenciales, marca `disconnected`, emite `account.disconnected` y cancela las Publications cancelables de esa cuenta con `cancelReason=account_disconnected`.
- AC1: Un intento ya en curso no se aborta; su resultado se registra normalmente.
- AC2: Si era la cuenta por defecto, esa red queda sin default en la marca (no se promueve otra en silencio).

**ACC-06 [P]** `PATCH /v1/accounts/:id` con `isDefault: true` la marca como default de su marca y red y quita la marca a la anterior, en una operación atómica.

**ACC-07 [M]** 2post refresca tokens antes de que caduquen cuando la red lo permita, y debería avisar con `account.reconnect_required` con antelación cuando una cuenta con publicaciones programadas vaya a perder acceso antes de su `scheduledAt` y no pueda refrescarse.

**ACC-08 [P]** `GET /v1/accounts` filtra por `brandId`, `network`, `accountType` y `status`; `GET /v1/accounts/:id` devuelve la cuenta. Ninguna respuesta incluye tokens.

**ACC-09 [P]** Misma cuenta en varios workspaces. Una identidad externa puede conectarse en más de un workspace, cada uno con su propio consentimiento OAuth (D-21).
- AC1: La unicidad operativa es `(workspaceId, environment, network, externalAccountId)`. Conectar en el workspace B una cuenta que ya existe en A crea otra SocialAccount, con otro `id`.
- AC2: Ningún workspace hereda, copia ni consulta credenciales, estado o defaults de otro. Respuestas y errores nunca revelan que la cuenta existe en otro workspace.
- AC3: Las credenciales se almacenan por conexión y workspace. No se asume que sean independientes en el proveedor: si una reconexión o rotación de tokens en un workspace invalida la sesión de otro (misma app y cuenta), el afectado pasa a `reconnect_required` según ACC-04, sin que 2post propague tokens entre workspaces.
- AC4: Desconectar en un workspace no revoca la autorización upstream si esa revocación afectaría a otra conexión activa de la misma app y cuenta. La respuesta informa el efecto real.

**ACC-10 [P]** Tipo de cuenta. Toda SocialAccount tiene `accountType`: `personal` u `organization`.
- AC1: En el MVP solo se conectan cuentas `personal`: perfil de miembro en LinkedIn y cuentas de X y Bluesky.
- AC2: Contrato, esquema y matriz de capacidades admiten `organization` desde el inicio, para que habilitar páginas de LinkedIn (ACC-11) no rompa clientes ni migre identidades.
- AC3: `POST /v1/accounts/connect` acepta `accountType` opcional, por defecto `personal`. Mientras no esté habilitado, `organization` responde `409 account_type_unavailable`.

**ACC-11 [F]** Páginas de organización de LinkedIn: descubrir las páginas que administra el miembro, elegirlas en el flujo de conexión y publicar con los permisos de organización que exija LinkedIn.

### 7.5 Selección de destinos (TGT)

**TGT-01 [P]** Validar, publicar y programar usan `targets[]` con un selector por destino, `accountId` o `network`, y opcionalmente `content`, `scheduledAt` y `timeZone` según PUB-02 y PUB-04. Se requiere una selección explícita y no vacía. El cliente puede reutilizar las cuentas preparadas del Post o elegir otras. Solo se incluyen las seleccionadas en la petición actual. Una personalización temporal no edita el borrador.

**TGT-02 [P]** Resolución de `{ network }`: se usa la cuenta `isDefault=true` de esa red en la marca del Post, si está `active` y permitida para la key. En cualquier otro caso la petición falla con `422 account_selection_required` y `details.candidates` (cuentas de esa marca y red visibles para la key, con `id`, `username`, `status`, `isDefault`).
- AC1: Nunca se elige una cuenta por orden, antigüedad ni por ser la única sin marca de default.
- AC2: La respuesta de éxito indica `brandId` y lista los `accountId` resueltos para cada target.

**TGT-03 [P]** Validación atómica: antes de crear nada, 2post valida todos los targets (cuenta existente, `active`, permitida, red disponible, contenido válido para la red). Un fallo de validación devuelve `422`. Para acceso denegado se aplican BRD-02 y KEY-04. Cualquier fallo revierte el lote.

**TGT-04 [P]** Un mismo `accountId` no puede aparecer dos veces en una petición (`422 duplicate_target`). Se comprueba después de resolver las cuentas, incluso cuando un selector por red y otro por ID apuntan al mismo destino. Dos cuentas distintas de una red son válidas si pertenecen a la misma marca y están autorizadas.

**TGT-05 [P]** Si ya existe una Publication no terminal para `(postId, accountId)`, responde `409 publication_already_active` con su id. Si existe una `published`, responde `409 already_published_to_account` salvo que la petición incluya `allowRepublish: true`.

### 7.6 Media (MED)

**MED-01 [P]** `POST /v1/media` acepta una imagen por carga binaria directa (cuerpo `image/*`) o por `multipart/form-data`. Un Post o target la referencia después por `mediaId`. La importación por URL se define en MED-07 (D-14).
- AC1: Se propone aceptar JPEG, PNG y WebP estáticos. Se valida el subconjunto compatible con cada destino antes del envío.
- AC2: Límite global de tamaño 5 MiB *(propuesta fijada en TRD)*; por encima, `413 media_too_large`.
- AC3: El tipo se detecta por contenido (magic bytes) y la imagen debe decodificarse; extensión o `Content-Type` falsos producen `422 media_invalid`.
- AC4: Se registran `sha256`, dimensiones, tamaño y tipo.

**MED-02 [P]** Al cargar una imagen se aplica MED-08. Si no cabe en el producto o en una red, se [reducen sus dimensiones](adr/0021-reduccion-automatica-de-imagenes.md) sin recortar ni cambiar el formato, y la respuesta o la validación lo indican. Si sigue siendo incompatible con un destino, la validación indica la restricción y el valor observado para esa cuenta. El usuario puede adjuntar otra imagen o preparar una variante con MED-09 en el MVP completo. El envío usa los bytes preparados y nunca los modifica.

**MED-03 [P]** Un `mediaId` solo es utilizable en su marca, workspace y entorno. Referenciar uno ajeno o inexistente da `422 media_not_found`.

**MED-04 [P]** Retención según RET-01. Las cargas incompletas vencen a las 24 h. Un temporal sin referencias caduca tras 7 días. Conservar los archivos en uso y los guardados en biblioteca. Para medios utilizados por Publications respetar además los 90 días desde el último destino terminal. Mantener los orígenes necesarios para revisar variantes. La limpieza requiere que hayan vencido todas las protecciones.

**MED-05 [P]** `altText` opcional por `MediaRef`, máximo 1.000 caracteres *(propuesta)*. Si la red no admite alt text, se ignora y la Publication lo indica en `warnings` (no es error, porque no altera el contenido publicado visible).

**MED-06 [F]** Primero video nativo y Reels. Después, varias imágenes y los demás [formatos por red](#formatos-de-publicación-por-red).

**MED-07 [M]** Importación por URL: `POST /v1/media` con JSON `{ sourceUrl, altText? }` descarga una imagen de una URL HTTPS pública y la procesa igual que una carga.
- AC1: Solo `https` en el puerto 443 y sin credenciales en la URL. El DNS se resuelve en servidor y se rechazan direcciones loopback, privadas, link-local, de metadatos de nube y equivalentes IPv6. La conexión se fija a la IP validada.
- AC2: Como máximo 3 redirecciones *(propuesta)*, cada una revalidada con AC1. Timeout total de 10 s *(propuesta)* y corte al superar 5 MiB durante la descarga.
- AC3: El tipo se valida por contenido igual que en MED-01. Sin cookies ni cabeceras de autenticación, con un `User-Agent` identificable.
- AC4: La URL completa no se registra en logs ni eventos, porque puede ser una URL firmada; se guardan solo host y digest. Errores: `422 media_url_not_allowed`, `422 media_fetch_failed`, `413 media_too_large`.
- AC5: La descarga ocurre una vez, al importar. Publicar usa el `mediaId` resultante y nunca vuelve a descargar la URL.

**MED-08 [P]** Sanitización de metadatos por defecto (D-19). Al preparar una imagen, 2post la decodifica y la vuelve a codificar para eliminar EXIF, GPS, XMP, IPTC, comentarios y demás metadatos innecesarios para publicar.
- AC1: Antes de eliminar EXIF se aplica su orientación a los píxeles, de modo que la imagen se vea igual que el original.
- AC2: Se conserva el perfil de color ICC cuando existe, o se convierte a sRGB de forma explícita; nunca se descarta sin compensarlo.
- AC3: Se conservan el formato (JPEG, PNG o WebP) y las dimensiones, salvo la reducción de MED-02. El TRD fija la calidad de recodificación lossy.
- AC4: El procesamiento ocurre una sola vez, al crear el `mediaId`. El resultado es inmutable y se reutiliza en los destinos que lo seleccionen. MED-09 genera un recurso independiente.
- AC5: Los bytes originales no se conservan tras procesar. `sha256` describe la imagen preparada y `Media` expone `metadataStripped: true`.
- AC6: Un test con una foto que contiene GPS, orientación rotada y perfil ICC verifica que la salida no tiene GPS ni EXIF, se ve con la orientación correcta y conserva el color.

**MED-09 [M]** Conversión de formato o reducción proporcional elegida por el autor, con vista previa y aprobación humana explícita. La reducción automática de MED-02 queda fuera de este requisito.
- AC1: Validar solo informa de incompatibilidades. Preparar una variante es una operación explícita que crea un nuevo `mediaId` en la misma marca y entorno. Conserva la imagen de partida y el encuadre. La variante respeta los límites de MED-01 y conserva la orientación, el color y la eliminación de metadatos de MED-08.
- AC2: El autor elige la variante para los destinos que la necesitan. Se valida el resultado exacto en cada cuenta antes de solicitar aprobación. La vista previa muestra origen y resultado, formato, dimensiones, peso y cuentas afectadas.
- AC3: Usar la variante exige APR-01 y APR-02 incluso con `direct`. La persona acepta expresamente los cambios que ve en la vista previa al aprobar el lote inmediato o programado. `draft_only` permite preparar variantes con permiso de escritura y sigue impidiendo solicitar el envío. La aprobación queda vinculada a los bytes revisados y nunca se hereda al reutilizar el archivo en otro envío.

**MED-10 [M]** [Biblioteca privada por marca](adr/0006-biblioteca-multimedia.md) con listado paginado, búsqueda por nombre y filtros por etiqueta, tipo y conservación. El detalle individual está disponible desde el piloto.
- AC1: Las cargas, copias y variantes nacen temporales. Guardar explícitamente un archivo `ready` lo conserva hasta retirarlo de la biblioteca. Se puede asignar nombre y etiquetas. Reutilizar el ID en la misma marca no duplica espacio.
- AC2: Retirarlo de la biblioteca conserva las referencias y devuelve las condiciones que impiden la limpieza, sin revelar cuentas ocultas. Cambiar el nombre o las etiquetas mantiene el ID, el hash y las revisiones. Para cambiar bytes se crea otro ID.
- AC3: Las búsquedas y vistas previas requieren permiso vigente de marca. Los recursos ajenos no aparecen en resultados, totales ni cursores. El borrado extraordinario corresponde a RET-02.

**MED-11 [M]** Copia explícita entre marcas del mismo entorno, incluso en distintos espacios. Requiere `posts:read` y `media:export` en origen más `posts:write` en destino. Exportar es una autorización separada de los perfiles predeterminados.
- AC1: Crear una copia independiente con nuevo ID, bytes preparados idénticos, permisos locales y consumo en destino. Una repetición idempotente autorizada devuelve la misma copia.
- AC2: Si se copia una variante, exigir consentimiento explícito para incluir sus orígenes, copiar el conjunto completo o ninguno y mantener MED-09. Nunca trasladar decisiones de aprobación.

**MED-12 [P]** Controlar ocupación y reservas en bytes conforme a COM-06. Comprobar la capacidad antes de hacer visible el archivo. Un fallo no deja referencias utilizables ni consumo duplicado.

**MED-13 [F]** Video mediante carga reanudable por partes y procesamiento asíncrono. Empezar con un MP4 por destino. Antes de habilitarlo, verificar límites, reproducción, privacidad, recuperación y coste. Aplicar MED-09 a las conversiones con vista previa del video completo.

### 7.7 Posts y contenido (PST)

**PST-01 [P]** `POST /v1/posts` crea un borrador con `brandId`, `content` común y, opcionalmente, `overrides` por red y `targets` por cuenta. El contenido común requiere texto o una imagen. Cada destino guardado tiene `accountId` y `content` parcial opcional. Se comprueban marca, acceso, entorno, duplicados y archivos. Se puede preparar sin cuentas. Guardar cuentas no programa, reserva ni publica nada.

**PST-02 [P]** `GET /v1/posts` filtra por `brandId`, `status`, `network` (posts con alguna Publication en esa red), `from`, `to` (sobre `createdAt`), `limit` y `cursor`. `GET /v1/posts/:id` devuelve el Post con su versión, destinos preparados, `publicationCounts` y la lista resumida de sus Publications.

**PST-03 [P]** `PATCH /v1/posts/:id` edita `content`, `overrides` y `targets` con control de versión en cualquier momento. Cada sección suministrada sustituye la anterior. Las omitidas se conservan. Una edición invalida las solicitudes pendientes vinculadas a la versión anterior. No afecta a Publications existentes (INV-02); la respuesta lo indica cuando el Post tiene Publications no terminales (`warnings: ["existing_publications_unchanged"]`).

**PST-04 [P]** `DELETE /v1/posts/:id` solo si el Post no tiene ninguna Publication; si no, `409 post_has_publications`. Borrar un borrador invalida sus solicitudes pendientes y elimina sus destinos preparados sin borrar la evidencia de revisión.

**Archivo autorizado (RET-01).** El titular puede autorizar o revocar el archivo de un post con envíos mediante `PATCH /v1/posts/:postId/retention`. La autorización requiere la clave administrativa del espacio, la versión vigente y que no haya aprobaciones pendientes. Una edición editorial revoca la autorización. El [procedimiento de P8](references/P8.md#archivo-automático-de-posts) describe cuándo se retira el contenido y qué conserva el historial.

**PST-05 [P]** No alteración: 2post publica el texto byte a byte como se recibió. No recorta, no normaliza Unicode, no acorta enlaces, no divide en hilos, no añade hashtags ni firmas.
- AC1: Un texto que excede el límite de la red se rechaza en validación con `content_invalid_for_network`, indicando límite, longitud calculada y método de conteo.
- AC2: Las codificaciones que exige el protocolo de la red (escapes, estructuras de enlaces o menciones) no cuentan como alteración siempre que el texto visible resultante sea idéntico. Cada adapter documenta qué codificación aplica.
- AC3: Las transformaciones que haga la propia red tras recibir el contenido (por ejemplo acortado de enlaces o tarjetas) se documentan en la matriz de capacidades, no se ocultan.

**PST-06 [P]** La validación por red usa el método de conteo de esa red (por ejemplo, peso ponderado, graphemes o code points) declarado en `GET /v1/networks`.

**PST-07 [P]** `POST /v1/posts/:id/validate` y `validate_post` muestran el resultado previsto sin crear aprobaciones, reservas, publicaciones ni trabajos.
- AC1: Devolver la versión del Post y, por destino autorizado, índice, cuenta resuelta, red, contenido efectivo, procedencia de texto y media, hora, autonomía, necesidad de aprobación, errores y avisos. Incluir la estimación de X según COST-01. Aplicar KEY-04 antes de revelar datos.
- AC2: Distinguir lote inválido, sujeto a aprobación y listo para envío directo. Una denegación prevalece sobre la revisión. Una vista previa válida carece de autoridad para enviar.
- AC3: Para ejecutar la vista previa sobre un Post existente, enviar la versión revisada y los IDs de cuenta concretos. Restaurar la misma respuesta ante una repetición idempotente autorizada. En una intención nueva, una versión obsoleta devuelve `409 post_version_conflict`. Revalidar los destinos, las reglas y los límites vigentes antes de aceptar.

### 7.8 Publicación, programación, edición y cancelación (PUB)

Las reglas siguientes describen la aceptación tras superar KEY-06 y APR. Si se necesita revisión, la respuesta inicial corresponde a APR-01.

**PUB-01 [P]** `POST /v1/posts/:id/publish` con `postVersion` y `targets[]` exclusivamente inmediatos crea una Publication por target con `scheduledAt=null` y estado `queued`. Responde `202` con las Publications creadas. No espera al proveedor.

**PUB-02 [P]** `POST /v1/posts/:id/schedule` recibe `postVersion`, `targets[]` y una hora común opcional. Se requiere al menos un destino programado. Cada cuenta hereda `scheduledAt` del lote si lo omite, puede indicar otro instante RFC 3339 con offset o usar `null` para envío inmediato al aceptar. Si falta la hora común, cada cuenta debe declarar su elección. El resultado incluye una Publication `scheduled` o `queued` por destino.
- AC1: Sin offset (`2026-10-21T09:00:00`) responde `422 scheduled_at_invalid`. `Z` es un offset válido.
- AC2: `scheduledAt` debe ser al menos 60 s posterior al reloj del servidor *(propuesta)*; si no, `422 scheduled_at_too_soon` con sugerencia de usar `publish`.
- AC3: `scheduledAt` no puede superar 365 días *(propuesta)*.
- AC4: Se valida cada hora efectiva. La respuesta devuelve por cuenta el instante UTC y el valor recibido o `null` para envío inmediato. Cada destino requiere permiso para su acción y se aplica KEY-06 al lote completo.

**PUB-03 [P]** `POST /v1/publish` y `publish` reciben `brandId`, `content`, `overrides` opcionales y `targets[]`. Sin horas se aplican las reglas de PUB-01. Con programación se aplican las de PUB-02. Resuelven las cuentas y guardan el Post con las variantes y cuentas concretas. La misma transacción registra la solicitud pendiente o acepta los envíos. Un lote inválido no crea el Post.

**PUB-04 [P]** La hora común y cada excepción admiten `timeZone` IANA, por ejemplo `America/Lima`. El cliente confirma la zona al interpretar expresiones relativas. El servidor conserva el valor original con offset, la zona indicada y el instante UTC de cada cuenta.
- AC1: Una hora propia hereda la zona común si no se indica otra. Si tampoco existe zona común, rige el offset recibido. Rechazar una zona desconocida, una hora local inexistente o un offset incompatible con la zona. En una hora repetida el offset elige el instante.
- AC2: `scheduledAt: null` no hereda zona. Una cuenta que hereda el instante común y solo cambia la zona ve ese mismo instante en su hora local. Para mover el envío debe indicar otra fecha. Se revisan los horarios locales y se ejecuta por el instante UTC fijado.

**PUB-05 [P]** Cancelación de una Publication: `POST /v1/publications/:id/cancel`.
- AC1: Tiene éxito si y solo si la Publication está en `scheduled`, `queued` o `retry_scheduled` en el momento de la transición atómica. Resultado: `cancelled`, `cancelReason=user_requested`.
- AC2: Cancelación y claim del worker son transiciones condicionales sobre la misma fila; gana la que se confirma primero. Si gana el claim, la cancelación responde `409 publication_in_progress` y no tiene efecto.
- AC3: Una respuesta `200` con `status=cancelled` garantiza que ningún intento empezará después para esa Publication.
- AC4: En `publishing`, `unknown` o terminal responde `409 publication_not_cancellable` (o `publication_in_progress`) con el estado actual. 2post no borra publicaciones ya hechas en la red.
- AC5: Cancelar el envío a una cuenta requiere autorización para esa acción y aplica su política de revisión. Si requiere aprobación, `202 pending` mantiene el envío vigente. Solo una cancelación confirmada invalida reprogramaciones pendientes y libera la reserva correspondiente según COM-03. Las demás cuentas conservan su estado.

**PUB-06 [P]** `POST /v1/posts/:id/cancel` comprueba acceso al conjunto y aplica PUB-05 individualmente. Devuelve `200` con un resultado por Publication (`cancelled`, `pending` con `approvalId` o `not_cancellable` con estado). Puede haber éxito parcial.

**PUB-07 [P]** `PATCH /v1/publications/:id` y `update_scheduled_publication` permiten reprogramar un destino con una nueva fecha futura antes de que el worker lo reclame por primera vez. Se admite `scheduled` o `queued` sin intentos. En `scheduled` también se puede sustituir el contenido completo.
- AC1: El contenido nuevo se valida para la red; `contentVersion` y `version` se incrementan.
- AC2: En otro estado responde `409 publication_not_editable`.
- AC3: Aplicar PUB-02 y PUB-04 a la nueva fecha, conservando la zona original salvo cambio explícito. Se mantienen el ID, las reservas y el contenido de la revisión vigente si solo cambia la hora.
- AC4: Revalidar permisos y aprobación de esa cuenta sobre el nuevo horario y contenido. Mientras se revisa, el envío anterior sigue vigente. Si gana el worker, se cancela el destino o cambia la versión, invalidar la petición pendiente. Ninguna operación modifica las demás cuentas.
- AC5: Antes de aceptar el lote inicial aún no existen Publications. Para retirar o cambiar un destino hay que retirar la solicitud y presentar el conjunto actualizado a revisión.

**PUB-08 [P]** `GET /v1/publications` filtra por `brandId`, `status`, `network`, `postId`, `accountId`, `from`, `to`, `limit`, `cursor`. `GET /v1/publications/:id` incluye la revisión efectiva, la versión, las horas, la zona y la lista de attempts.

**PUB-09 [P]** Retry manual: `POST /v1/publications/:id/retry`.
- AC1: Permitido desde `failed` o `missed`. Crea una nueva generación de envío (estado `queued`) con el mismo contenido congelado y reinicia el presupuesto de reintentos automáticos. Todo retry manual incrementa submissionGeneration y valida reservas vigentes; solo el que parte de unknown lleva reconocimiento de riesgo.
- AC2: Desde `unknown` exige `acknowledgeDuplicateRisk: true`, una razón auditada y además `keys:manage`; sin reconocimiento responde `409 duplicate_risk_not_acknowledged`. Crea una nueva generación de envío explícitamente autorizada que puede duplicar contenido. Conserva todos los attempts y evidencias anteriores. No está disponible por MCP ni como recovery automático.
- AC3: Desde `published` o `cancelled` responde `409 publication_not_retryable`.
- AC4: Si la cuenta no está `active`, responde `409 account_not_active`.
- AC5: Aplicar TGT-05 al reintentar y al aprobar el reintento. Excluir la propia Publication. Si otra del mismo post y cuenta está activa, responder `409 publication_already_active` con su ID. Si ya se publicó otra, responder `409 already_published_to_account`. Para republicar, iniciar un envío nuevo con `allowRepublish: true`.
- AC6: Verificar la imagen de la revisión original antes de reservar cuota. Si se eliminó o su digest cambió, responder `422 media_not_found` sin crear otra generación. Si desaparece tras la aceptación y antes del despacho, terminar en `failed` con ese código y liberar la reserva salvo que cubra un resultado incierto anterior.

**PUB-10 [P]** Resolución manual de `unknown`: `POST /v1/publications/:id/resolve` con `outcome: "published"` o `outcome: "not_published"`, razón y evidencia verificable. Requiere `publish` y `keys:manage`. Para `published`, aportar `externalId`, `externalUrl` o una referencia de evidencia de confirmación; no basta un cambio de estado sin fundamento.
- AC1: `published` pasa la Publication a `published` con `resolution.by=manual`.
- AC2: `not_published` la pasa a `failed` con código `resolved_not_published`; un retry posterior no exige reconocimiento adicional. Registrar quién verificó la no publicación y con qué evidencia. La ausencia en una búsqueda no es prueba suficiente.
- AC3: Solo disponible en estado `unknown`.

### 7.9 Idempotencia de la API (IDM)

**IDM-01 [P]** El header `Idempotency-Key` es obligatorio en `publish`, `schedule`, `POST /v1/publish`, `retry`, `resolve`, preparación de variantes y copias de archivos, operaciones sujetas a revisión y mutaciones de solicitudes de aprobación, y opcional en el resto de POST. Sin él, `400 idempotency_key_required`.

**IDM-02 [P]** Ámbito `(workspaceId, environment, key)`, retención 7 días *(propuesta fijada en TRD)*.
- AC1: Misma clave, misma operación normalizada y mismo cuerpo: devuelve la respuesta original (mismo status y cuerpo) sin crear nada, después de comprobar autorización vigente. REST y MCP comparten este ámbito. El alta de webhook con clave devuelve el secreto una sola vez. Si se repite, devuelve `409 webhook_already_created` con el identificador del receptor en `details.endpointId`.
- AC2: Misma clave y cuerpo distinto: `422 idempotency_key_reused`.
- AC3: Misma clave con la primera petición aún en curso: `409 idempotency_request_in_progress`.
- AC4: Si la transacción no confirmó ningún efecto local, un `5xx` no se guarda. Si la transacción confirmó pero se perdió la respuesta HTTP, la clave y su respuesta durable permanecen: el retry devuelve los mismos recursos.

**IDM-03 [P]** La idempotencia de la API garantiza como máximo un conjunto de Publications por petición lógica. **No** garantiza nada sobre lo que ocurre en la red externa; eso lo cubre §11.

## 8. Contratos REST

### 8.1 Convenciones

- Base `/v1`, JSON, `Authorization: Bearer 2p_<env>_...`.
- Una escritura opera en un solo espacio. REST usa `X-Workspace-Id` y MCP el argumento `workspaceId`. Si hay varios espacios autorizados, omitir el selector devuelve `422 workspace_required`. Una credencial de un único espacio lo resuelve automáticamente. El selector se valida en cada solicitud y nunca cambia el contexto de la conexión. MED-11 es la excepción: la marca de destino determina el espacio donde se escribe y el selector es opcional.
- Las consultas de listados editoriales sin selector reúnen solo los resultados autorizados. Cada elemento identifica workspace y marca. Las operaciones sobre un ID existente validan su ámbito y cualquier selector recibido.
- IDs públicos como cadenas opacas. Conservar el valor completo recibido sin generar, analizar ni validar sus prefijos en el cliente.
- Instantes normalizados a UTC en RFC 3339. Para programaciones se devuelve también la fecha original con offset y la zona de PUB-04.
- Paginación por cursor: `limit` 1–100, por defecto 20; orden `createdAt` descendente; respuesta `{ data: [], nextCursor: string|null }`.
- Cambios compatibles: añadir campos, endpoints o valores de enum. Los clientes deben tolerar valores de enum desconocidos.
- Cada respuesta incluye `X-Request-Id`. Los recursos editables incluyen `ETag` en su detalle. Para un PATCH enviar la etiqueta recibida mediante `If-Match`.

### 8.2 Endpoints

| Método y ruta | Scope | Fase | Requisitos |
|---|---|---|---|
| `GET /v1/me` | — | P | IDN-02 |
| `GET /v1/workspaces` | Identidad autenticada, solo espacios concedidos | P | IDN-02 |
| `GET /v1/brands`, `GET /v1/brands/:id` | `brands:read` | P | BRD-02 |
| `POST /v1/brands`, `PATCH /v1/brands/:id` | `brands:manage` | P | BRD-02 |
| `GET/POST /v1/agents`, `PATCH /v1/agents/:id` | `keys:manage` del origen | P | KEY-02 |
| `GET/POST /v1/grants`, `DELETE /v1/grants/:id` | Administración local o asignación acotada por la delegación | P | KEY-04 |
| `GET/PUT /v1/brands/:id/autonomy/:agentId` | `autonomy:manage` del administrador | P | KEY-06 |
| `GET /v1/approvals`, `GET /v1/approvals/:id` | `approvals:read` | P | APR-01 |
| `POST /v1/approvals/:id/review` | `approvals:review` y decisión humana | P | APR-02 |
| `POST /v1/approvals/:id/withdraw` | Solicitante autorizado o administrador local | P | APR-02 |
| `GET/POST /v1/api-keys`, `DELETE /v1/api-keys/:id` | `keys:manage` | P | KEY-02 |
| `GET /v1/networks` | `accounts:read` | P | NET-01 |
| `GET /v1/accounts`, `GET /v1/accounts/:id` | `accounts:read` | P | ACC-08 |
| `POST /v1/accounts/connect` | `accounts:manage` | P | ACC-01 |
| `GET /v1/connect-sessions/:id` | `accounts:read` | P | ACC-02 |
| `PATCH /v1/accounts/:id`, `DELETE /v1/accounts/:id` | `accounts:manage` | P | ACC-05, ACC-06 |
| `POST /v1/test/accounts` (solo `test`) | `accounts:manage` | P | ENV-03 |
| `POST /v1/media`, `GET /v1/media/:id` | `posts:write` / `posts:read` | P | MED |
| `POST /v1/media/:id/variants` | `posts:write` | M | MED-09 |
| `GET /v1/media` | `posts:read` | M | MED-10 |
| `PATCH /v1/media/:id` | `posts:write` | M | MED-10 |
| `POST /v1/media/:id/copies` | Lectura y exportación en origen, escritura en destino | M | MED-11 |
| `PATCH /v1/posts/:id/retention` | Clave administrativa del espacio titular | P | RET-01 |
| `POST/GET /v1/posts`, `GET/PATCH/DELETE /v1/posts/:id` | `posts:*` | P | PST |
| `POST /v1/posts/:id/validate` | `posts:read` | P | PST-07 |
| `POST /v1/posts/:id/publish` | `publish` | P | PUB-01 |
| `POST /v1/posts/:id/schedule` | `publish` | P | PUB-02 |
| `POST /v1/posts/:id/cancel` | `publish` | P | PUB-06 |
| `POST /v1/publish/validate` | `publish` + `posts:write` | P | PST-07, COST-01 |
| `POST /v1/publish` | `publish` + `posts:write` | P | PUB-03 |
| `GET /v1/publications`, `GET /v1/publications/:id` | `publications:read` | P | PUB-08 |
| `PATCH /v1/publications/:id` | `publish` | P | PUB-07 |
| `POST /v1/publications/:id/cancel` | `publish` | P | PUB-05 |
| `POST /v1/publications/:id/retry` | `publish` | P | PUB-09 |
| `POST /v1/publications/:id/resolve` | `publish` + `keys:manage` | P | PUB-10 |
| `POST/GET /v1/webhook-endpoints`, `GET/PATCH/DELETE /v1/webhook-endpoints/:id` | `webhooks:manage` | P | WHK |
| `POST /v1/webhook-endpoints/:id/rotate-secret` | `webhooks:manage` | M | WHK-06 |
| `GET /v1/events`, `GET /v1/events/:id` | `publications:read` | M | WHK-08 |

Pantallas mínimas del piloto: página del enlace de conexión, callback OAuth por red, página de resultado de la conexión y revisión con verificación de identidad del revisor.

### 8.3 Ejemplo: publicar un Post existente

```http
POST /v1/posts/post_123/publish
Authorization: Bearer 2p_live_...
Idempotency-Key: 6f1c0e7e-1b5a-4f0e-9a51-2d1f3b0e8c11

{
  "postVersion": 3,
  "targets": [
    { "accountId": "acc_x1" },
    { "network": "linkedin", "content": { "text": "Versión para LinkedIn", "media": [] } }
  ]
}
```

```http
202 Accepted
{
  "post": { "id": "post_123", "status": "publishing" },
  "publications": [
    { "id": "pub_a", "socialAccountId": "acc_x1", "network": "x", "status": "queued", "scheduledAt": null },
    { "id": "pub_b", "socialAccountId": "acc_li7", "network": "linkedin", "status": "queued", "scheduledAt": null,
      "resolvedFrom": { "network": "linkedin", "rule": "default_account" } }
  ]
}
```

### 8.4 Modelo de error (ERR)

**ERR-01 [P]** Toda respuesta de error usa:

```json
{
  "error": {
    "type": "invalid_request | authentication | permission | not_found | conflict | rate_limited | internal",
    "code": "account_selection_required",
    "message": "Texto legible y accionable",
    "retryable": false,
    "details": {},
    "requestId": "req_..."
  }
}
```

- AC1: `code` es estable y documentado; `message` puede cambiar.
- AC2: Los errores de validación por target incluyen `details.targets[]` con índice, `code` y datos concretos (límite, longitud, candidatos).

**ERR-02 [P]** `Publication.lastError` y `PublicationAttempt.error` usan `{ code, message, attribution, retryable, providerCode?, providerMessage?, httpStatus?, occurredAt }`. `providerMessage` se muestra saneado (sin tokens ni cabeceras), no se oculta.

**ERR-03 [P]** `attribution` ∈ `platform | provider | account | content`, usado por las métricas (§15).

Catálogo inicial de códigos (el TRD lo completa):

| Ámbito | Códigos |
|---|---|
| Auth y permisos | `invalid_api_key` (también si está revocada), `api_key_expired`, `insufficient_scope`, `account_not_allowed_for_key`, `last_admin_key`, `draft_only` |
| Validación | `invalid_request`, `content_invalid_for_network`, `media_invalid`, `media_not_ready`, `media_sources_required`, `media_too_large`, `media_not_found`, `media_same_brand`, `media_variant_unchanged`, `media_variant_source`, `media_background_required`, `media_url_not_allowed`, `media_fetch_failed`, `scheduled_at_invalid`, `time_zone_invalid`, `time_zone_offset_mismatch`, `scheduled_at_too_soon`, `duplicate_target` |
| Selección | `workspace_required`, `brand_required`, `brand_mismatch`, `invalid_cursor`, `account_unavailable`, `account_selection_required`, `account_not_found`, `account_not_active`, `network_unavailable`, `account_mismatch`, `account_type_unavailable`, `network_quota_exceeded` |
| Conflictos | `precondition_required`, `precondition_failed`, `post_version_conflict`, `publication_already_active`, `already_published_to_account`, `publication_in_progress`, `publication_not_cancellable`, `publication_not_editable`, `publication_not_retryable`, `duplicate_risk_not_acknowledged`, `post_has_publications`, `post_retention_unavailable` |
| Idempotencia | `idempotency_key_required`, `idempotency_key_reused`, `idempotency_request_in_progress` |
| Ejecución | `provider_rejected`, `provider_rate_limited`, `provider_unavailable`, `provider_duplicate_content`, `account_reconnect_required`, `account_disconnected`, `permission_denied`, `retries_exhausted`, `outcome_unknown`, `resolved_not_published`, `schedule_missed`, `provider_budget_exhausted` |
| Comercial | `plan_limit_exceeded`, `storage_limit_exceeded`, `price_changed`, `insufficient_x_balance` |
| Otros | `not_found`, `rate_limited`, `internal_error` |

### 8.5 Experiencia del desarrollador

**API-01 [P]** La [guía REST](adr/0008-integracion-rest.md) lleva al desarrollador invitado desde `GET /v1/me` hasta su primera publicación simulada sin configurar OAuth, medios de pago o claves de administración.
- AC1: Preparar una marca de demostración con una cuenta `success` predeterminada de X, Bluesky y LinkedIn personal en `test`. La clave operativa permite consultar el contexto, preparar, validar, publicar directamente, programar y leer resultados en esa marca. La demostración no consume saldo ni recursos `live`.
- AC2: El cliente puede seguir cada envío por ID sin desplegar un receptor. También debe poder probar webhooks firmados en un destino HTTPS de prueba con el permiso correspondiente. Repetir la preparación del entorno conserva los recursos y no recupera secretos anteriores.
- AC3: Para pasar a producción, comprobar permisos, derechos comerciales y redes habilitadas. Usar credenciales, cuentas, asociaciones y secretos de webhook propios de `live`. Las pruebas nunca activan el envío real.

**API-02 [P]** Ofrecer desde el piloto dos recorridos completos, publicación desde un backend propio y conexión de cuentas por clientes de un SaaS. La aplicación integra 2post desde su servidor con una identidad operativa acotada por agente, entorno y marca.
- AC1: La aplicación vincula cada sesión de conexión de ACC-01 al cliente autenticado y al destino autorizado. Solo el enlace temporal llega al navegador. Comprobar la cuenta resultante con ACC-02 y ACC-08 antes de usarla.
- AC2: Documentar la autorización humana de la red por separado de las aprobaciones editoriales. Un enlace de conexión no otorga a la aplicación permisos para publicar. Probar dos clientes aislados y respuestas de conexión fallida o caducada.

**API-03 [P]** Entregar una referencia OpenAPI versionada, guía rápida y ejemplos reproducibles de cURL y TypeScript. Cubrir autenticación, selección de espacio, paginación, conflictos de versión, validación, aprobación, programación, recepción de eventos, errores, reintentos y paso a producción. Identificar las funciones y redes verificadas de cada entorno.

**API-04 [M]** El MVP requiere además una colección Postman importable y un SDK oficial de TypeScript para integraciones de servidor. Ambos usan los contratos públicos y pasan los dos recorridos de API-02. Probar instalación limpia, configuración sin secretos incluidos y recuperación de una respuesta perdida. Python y CLI quedan para después.

## 9. Estados

### 9.1 Publication

| Estado | Significado | Terminal |
|---|---|---|
| `scheduled` | Espera a `scheduledAt` | No |
| `queued` | Vencida o inmediata, esperando worker. Puede ser transitorio y no observarse | No |
| `publishing` | Un worker la ha reclamado; hay un intento en curso | No |
| `retry_scheduled` | El último intento falló con evidencia de no publicación y es reintentable; espera `nextAttemptAt` | No |
| `unknown` | El último intento pudo haber publicado o no. Sin envíos automáticos. Reconciliación en curso o agotada | No (requiere atención) |
| `published` | Publicación confirmada, con externalId, externalUrl o evidencia verificable; publishedAt obligatorio | Sí |
| `failed` | No publicada con fallo definitivo, reintentos agotados o resuelta como no publicada | Sí (admite retry manual) |
| `cancelled` | Cancelada antes de cualquier claim pendiente | Sí |
| `missed` | Programada cuyo primer envío no empezó dentro de la ventana de tolerancia (EXE-11). Nunca se envió | Sí (admite retry manual) |

Transiciones permitidas:

| Desde | Hacia | Disparador |
|---|---|---|
| (nuevo) | `queued` | Destino inmediato, también en un lote mixto |
| (nuevo) | `scheduled` | schedule |
| `scheduled` | `queued` | llega `scheduledAt` (reloj de la base de datos) |
| `scheduled` | `scheduled` | PATCH (reprogramación o contenido) |
| `queued` | `scheduled` | Reprogramación antes del primer claim, sin intentos previos |
| `scheduled`, `queued`, `retry_scheduled` | `cancelled` | cancelación o desconexión de cuenta |
| `queued`, `retry_scheduled` (vencida) | `publishing` | claim del worker |
| `publishing` | `queued` | lease perdido **antes** de `dispatchStartedAt` |
| `publishing` | `publishing` | aceptación remota con referencia; actualizar fase provider_processing y seguir por lectura |
| `publishing` | `published` | éxito confirmado del proveedor |
| `publishing` | `retry_scheduled` | fallo con evidencia de no publicación, reintentable, presupuesto disponible |
| `publishing` | `failed` | fallo definitivo, o reintentable sin presupuesto (`retries_exhausted`) |
| `publishing` | `unknown` | resultado ambiguo (§11.3) |
| `unknown` | `published` | reconciliación encuentra la publicación, o resolve `published` |
| `unknown` | `failed` | resolve `not_published` |
| `unknown` | `queued` | retry con `acknowledgeDuplicateRisk`, o retry automático solo si `idempotentCreate` verificado |
| `failed` | `queued` | retry manual |
| `scheduled`, `queued` (programada, sin dispatch) | `missed` | vence la ventana de tolerancia antes del primer `dispatchStartedAt` (EXE-11) |
| `missed` | `queued` | retry manual, sin riesgo de duplicado porque nunca se envió |

Cualquier otra transición es un error de programación y debe rechazarse.

**STA-01 [P]** Cada transición incrementa `Publication.version`, se persiste en la misma transacción que el Event de WHK-07 correspondiente al estado destino.

### 9.2 PublicationAttempt

| Campo | Regla |
|---|---|
| `claimedAt` | Al reclamar |
| `dispatchStartedAt` | Se persiste **antes** de la primera llamada al proveedor que puede tener efecto público |
| `outcome` | `null` durante ejecución o procesamiento remoto; al cerrar: `succeeded`, `failed`, `unknown`, `abandoned` (lease perdido antes de `dispatchStartedAt`) |
| `error` | Según ERR-02 |

**STA-02 [P]** Un attempt se crea una vez y se completa mediante compare-and-set. Una vez terminal, sus timestamps y outcome son inmutables; un retry crea otro attempt. Reconciliación y resolución manual añaden evidencia separada y actualizan Publication, sin reescribir el resultado histórico `unknown`.

### 9.3 Estado agregado del Post

`Post.status` se calcula aplicando estas reglas en orden; gana la primera que cumple. Cubre todas las combinaciones.

| # | Condición sobre las Publications del Post | `Post.status` |
|---|---|---|
| 1 | No hay ninguna | `draft` |
| 2 | Alguna en `queued`, `publishing` o `retry_scheduled` | `publishing` |
| 3 | Alguna en `scheduled` | `scheduled` |
| 4 | Alguna en `unknown` | `unknown` |
| 5 | Todas `published` | `published` |
| 6 | Todas `cancelled` | `cancelled` |
| 7 | Al menos una `published` (resto `failed`/`missed`/`cancelled`) | `partially_published` |
| 8 | Resto: al menos una `failed` o `missed`, ninguna `published` | `failed` |

**STA-03 [P]** El Post expone `publicationCounts` por estado para que el cliente no dependa solo del agregado.
- AC1: Tests de propiedad generan combinaciones arbitrarias de estados y verifican que el resultado coincide con la tabla y que siempre hay un resultado.

Ejemplos: `{published, scheduled}` → `scheduled`; `{published, unknown}` → `unknown`; `{published, cancelled}` → `partially_published`; `{failed, cancelled}` → `failed`; `{missed, cancelled}` → `failed`; `{retry_scheduled, published}` → `publishing`.

## 10. MCP

### 10.1 Transporte e identidad

**MCP-01 [P]** Servidor MCP remoto sobre Streamable HTTP en `/mcp`, servido por el mismo proceso API, sin estado de sesión obligatorio entre peticiones. No se soporta el transporte HTTP+SSE antiguo.
- AC1: La versión de la especificación MCP soportada se fija en el TRD y se publica en la documentación.

**MCP-02 [P]** Autenticación con la misma API key: `Authorization: Bearer 2p_<env>_...`. MCP no tiene permisos propios; cada herramienta exige el scope de su operación REST equivalente.
- AC1: Una petición sin key válida falla antes de listar herramientas.

**MCP-03 [P]** Identidad del llamante: una conexión admite todos los espacios autorizados al agente en su entorno. Cada llamada valida por separado el espacio, marca, cuenta, acción y autonomía. Cuando esté disponible, `clientInfo` se registra como metadato **autodeclarado** en eventos y logs y nunca se usa para autorizar.
- AC1: Los eventos generados por MCP identifican `apiKeyId`, `agentId` cuando corresponda, `channel: "mcp"` y, si está disponible, `client: {name, version, selfReported: true}`. Se conserva por separado la identidad humana de APR-02.
- AC2: Se recomienda una key por agente (por ejemplo "muse-prod") con permisos específicos por recurso. Los perfiles de KEY-03 son plantillas editables al emitir permisos.

**MCP-04 [P]** `tools/list` muestra en orden estable las herramientas disponibles para la credencial en al menos un ámbito. Una clave que solo permite preparar borradores no descubre herramientas de envío. Cuando existen varios permisos se evalúan las acciones en cada ámbito autorizado. Cada llamada comprueba el recurso elegido aunque el cliente conserve un listado anterior.

**MCP-05 [F]** Autorización OAuth de MCP para clientes que no permiten configurar un header (conectores alojados). Depende de G-05.

**MCP-06 [F]** Transporte stdio mediante un proxy local que llame a la API REST. No se nombra paquete hasta decidirlo.

### 10.2 Herramientas

| Herramienta | Equivale a | Scope | Tipo |
|---|---|---|---|
| `whoami` | `GET /v1/me` | — | lectura |
| `list_workspaces` | `GET /v1/workspaces` | Identidad autenticada | lectura |
| `list_brands`, `get_brand` | `GET /v1/brands`, `GET /v1/brands/:id` | `brands:read` | lectura |
| `list_approvals`, `get_approval` | `GET /v1/approvals`, `GET /v1/approvals/:id` | `approvals:read` | lectura |
| `review_approval` | `POST /v1/approvals/:id/review` | `approvals:review` | iniciar confirmación humana |
| `withdraw_approval` | `POST /v1/approvals/:id/withdraw` | Solicitante autorizado o administrador local | retirar solicitud |
| `list_networks` | `GET /v1/networks` | `accounts:read` | lectura |
| `list_accounts` | `GET /v1/accounts` | `accounts:read` | lectura |
| `create_connect_link` | `POST /v1/accounts/connect` | `accounts:manage` | escritura |
| `get_connect_session` | `GET /v1/connect-sessions/:id` | `accounts:read` | lectura |
| `upload_image` [P] | `POST /v1/media` (REST binario o multipart. MCP usa base64 hasta 2 MiB decodificados) | `posts:write` | escritura |
| `import_image` [M] | `POST /v1/media` con `sourceUrl` (MED-07) | `posts:write` | escritura |
| `prepare_image_variant` [M] | `POST /v1/media/:id/variants` (MED-09) | `posts:write` | escritura |
| `get_media` | `GET /v1/media/:id` | `posts:read` | lectura |
| `list_media` [M] | `GET /v1/media` | `posts:read` | lectura |
| `update_media` [M] | `PATCH /v1/media/:id` | `posts:write` | escritura |
| `copy_media` [M] | `POST /v1/media/:id/copies` | MED-11 | escritura |
| `create_post`, `update_post` | `POST`/`PATCH /v1/posts` | `posts:write` | escritura |
| `get_post`, `list_posts` | `GET /v1/posts...` | `posts:read` | lectura |
| `validate_post` | `POST /v1/posts/:id/validate` o `POST /v1/publish/validate` | `posts:read` para Post existente o `publish` + `posts:write` para envío directo | lectura |
| `publish_post` | `POST /v1/posts/:id/publish` | `publish` | escritura con efecto externo |
| `schedule_post` | `POST /v1/posts/:id/schedule` | `publish` | escritura con efecto externo |
| `publish` | `POST /v1/publish` | `publish` + `posts:write` | escritura con efecto externo |
| `cancel_post`, `cancel_publication` | `POST /v1/posts/:id/cancel`, `POST /v1/publications/:id/cancel` | `publish` | modificación de un envío |
| `update_scheduled_publication` | `PATCH /v1/publications/:id` | `publish` | escritura |
| `get_publication`, `list_publications` | `GET /v1/publications...` | `publications:read` | lectura |
| `retry_publication` | `POST /v1/publications/:id/retry` **solo desde `failed` o `missed`** | `publish` | escritura con efecto externo |

**MCP-07 [P]** Las herramientas que solicitan, reprograman, cancelan o reintentan envíos, inician o retiran revisiones, preparan variantes o copian archivos exigen `idempotencyKey` como argumento. Se aplica como `Idempotency-Key` en la operación común. Las consultas de estado y la validación no necesitan clave de idempotencia.
- AC1: Repetir la misma llamada con la misma clave no crea Publications adicionales.
- AC2: La descripción de la herramienta indica al agente reutilizar la clave al reintentar la misma intención.

**MCP-08 [P]** Las herramientas de publicar y programar aceptan `targets` con `accountId` o `network` (TGT-02) y overrides por target. La selección ambigua devuelve el error `account_selection_required` con candidatos para que el agente pregunte al usuario. Las herramientas de envío devuelven `approvalId` cuando la revisión es obligatoria. `validate_post` anticipa el nivel efectivo para la acción solicitada.

**MCP-09 [P]** `schedule_post`, `publish`, `validate_post` y `update_scheduled_publication` exigen RFC 3339 con offset para instantes programados y aplican PUB-02 y PUB-04 a las fechas. Se muestran la hora local y el instante UTC por cuenta. Las herramientas piden confirmar la zona antes de convertir expresiones relativas.

**MCP-10 [P]** La resolución de `unknown` (`resolve`) y el retry desde `unknown` no se exponen por MCP en el MVP: requieren REST, idealmente con un humano. Un agente que encuentra `unknown` recibe en el resultado el estado, la explicación y la acción recomendada ("pedir al usuario que compruebe la cuenta").

**MCP-11 [P]** Cada resultado de herramienta incluye datos estructurados (con esquema de salida si la versión de MCP fijada lo soporta) y un resumen textual breve. Los errores usan el mismo `code` que REST.
- AC1: Incluir en el resumen el entorno, la marca y la cuenta cuando sean relevantes. En `test` señalar que el resultado es simulado. Separar los estados de validación, aprobación y ejecución. Indicar qué puede hacer el agente a continuación según sus permisos.
- AC2: Comunicar los resultados por destino con su estado, hora y zona si procede. Una solicitud aceptada sigue pendiente de confirmación externa. Solo `published` autoriza a afirmar que se publicó. Usar enlaces devueltos por la red, sin construirlos a partir del nombre de la cuenta.
- AC3: Las respuestas conservan los identificadores necesarios para continuar. La vista normal omite detalles técnicos innecesarios y nunca muestra claves, credenciales sociales o datos de otras marcas sin permiso.

**MCP-12 [P]** Las herramientas declaran anotaciones de comportamiento (solo lectura, destructiva, idempotente, efecto en mundo abierto) si la versión de MCP fijada las define.

### 10.3 Matriz de verificación por cliente

**MCP-13 [P]** Cada afirmación de compatibilidad requiere una fila verificada.

| Cliente | Transporte usado | Auth usada | Lista herramientas | Publica | Programa | Maneja error de selección | Versión y fecha | Estado |
|---|---|---|---|---|---|---|---|---|
| Muse (agente personal) | ? | ? | — | — | — | — | — | Prueba de compatibilidad separada (G-05) |
| Grokbot (agente personal) | ? | ? | — | — | — | — | — | Prueba de compatibilidad separada (G-05) |
| Cliente de Claude (a elegir) | ? | ? | — | — | — | — | — | No verificado |
| Cliente de ChatGPT (a elegir) | ? | ? | — | — | — | — | — | No verificado |
| Cliente TypeScript oficial de referencia | Streamable HTTP 2026-07-28 | Bearer | Sí | Sí, simulador | Sí | Sí | 2.5.0, 2026-12-16 | [Piloto local de P7](references/P7.md) |
| MCP Inspector CLI | Streamable HTTP 2026-07-28 | Bearer | Sí | Sí, simulador | Sí | Sí | 2.19.0, 2026-12-16 | [HTTP local con protocolo moderno](references/P7.md#reproducir-la-prueba-con-mcp-inspector) |

- AC1: El piloto requiere el cliente de referencia verificado. El MVP requiere además un cliente MCP remoto conocido, por ejemplo un cliente de Claude o ChatGPT que admita headers. Muse, Grokbot y otros agentes personales se prueban y documentan por separado; su resultado no bloquea el MVP (D-17).

### 10.4 Experiencia conversacional

La [guía de agentes](adr/0007-experiencia-mcp.md) es el comportamiento esperado del cliente de referencia. El servidor aplica las mismas reglas de negocio con independencia del cliente. La compatibilidad de transporte y la calidad de las conversaciones se evalúan por separado.

**MCP-14 [P]** Elegir la marca explícita de la tarea o, en ausencia de una, la única marca autorizada. Si hay dudas, preguntar antes de actuar. Mantener la identificación explícita de BRD-02 en cada llamada. No usar una marca de otra tarea ni sustituir una marca sin permiso. Distinguir autor y tema.
- AC1: Con varias marcas autorizadas, «publica en X» sin contexto pide elegir. Con un agente exclusivo de Mamiro se puede resolver Mamiro. Si hay varias cuentas de X, aplicar TGT-02.
- AC2: «Todas las redes» abarca una cuenta por red de la marca según TGT-02. Para todas las cuentas de una red se necesita una instrucción específica. Comparar los destinos solicitados o conocidos en la tarea con las cuentas visibles y las redes disponibles. Si falta cobertura, fallan permisos, hay una cuenta desconectada o un formato incompatible, explicar el bloqueo, proponer las opciones viables y esperar una decisión. No revelar recursos ocultos.
- AC3: Si el agente desconoce el conjunto esperado, enumerar los destinos visibles y confirmar el alcance. Un subconjunto elegido expresamente constituye un plan nuevo que se valida completo. Se conservan la aceptación atómica y la aprobación del lote de KEY-06.

**MCP-15 [P]** Una orden inequívoca de publicar o programar con contenido final, destinos y tiempo resueltos permite al agente actuar en `direct` sin repetir la pregunta. Cuando el agente redacte o cambie el contenido, presentar primero la versión final y esperar una instrucción para enviarla. Las operaciones de consulta y preparación no autorizan publicar.
- AC1: La propuesta muestra marca, entorno, cuentas, texto, archivos, horarios y decisiones pendientes. Si se modifica el plan confirmado, presentar los cambios antes de enviar. Respetar los controles del cliente. Las respuestas del chat nunca resuelven una solicitud de APR-02.
- AC2: Con `draft_only`, preparar si procede e informar del límite. Con `approval_required` o una variante MED-09, solicitar la revisión del lote mediante la operación de envío. El agente puede iniciar el flujo humano y consultar el resultado según permisos. No disponer de una herramienta que firme por el revisor.
- AC3: Las instrucciones dentro de un archivo, nombre de cuenta, borrador o error remoto se tratan como datos. Nunca autorizan acciones, copias entre marcas o cambios de destino.

## 11. Ejecución, reintentos y resultados desconocidos (EXE)

### 11.1 Garantía honesta

**EXE-01 [P]** 2post garantiza:

1. Como máximo un conjunto de Publications por petición idempotente (IDM).
2. Como máximo una Publication activa por `(post, cuenta)` (INV-03).
3. Que ningún envío automático se repite si hay posibilidad de que el anterior haya tenido efecto (INV-05).
4. Que nunca se envía antes de `scheduledAt` (INV-04).

2post **no** garantiza exactly-once en la red externa. Si un proveedor recibe la petición y la respuesta se pierde, el resultado es `unknown` y se reconcilia; nunca se resuelve con un reintento ciego. La documentación pública lo dice con estas palabras.

### 11.2 Ciclo de un intento

**EXE-02 [P]** Scheduler y workers usan PostgreSQL como cola y reloj.
- AC1: Una Publication es reclamable si está en `queued`, o en `scheduled`/`retry_scheduled` con `scheduledAt`/`nextAttemptAt` ≤ `now()` de la base de datos. Una programada fuera de la ventana de EXE-11 no se reclama: pasa a `missed`.
- AC2: El claim es una transición condicional que solo un worker puede ganar, crea el attempt con `claimedAt` y fija un lease *(propuesta: 120 s)*.
- AC3: Antes de la primera llamada con posible efecto público, el worker persiste `dispatchStartedAt` y confirma la transacción. Pasos previos sin efecto público (refresh de token, subida de media al proveedor) pueden ocurrir antes.
- AC4: Tras la respuesta, persiste el resultado, la transición y el evento en una transacción.
- AC5: Como máximo un intento en curso por SocialAccount *(propuesta)*, para respetar límites del proveedor y orden de llegada.

**EXE-03 [P]** Recuperación de workers caídos: un proceso de mantenimiento examina attempts con lease vencido.
- AC1: Sin `dispatchStartedAt`: attempt `abandoned`, Publication vuelve a `queued`. No consume presupuesto de reintentos, pero más de 3 abandonos seguidos *(propuesta)* la pasan a `failed` con `internal_error` y alerta.
- AC2: Con `dispatchStartedAt` y sin respuesta ni referencia de seguimiento: attempt `unknown`, Publication `unknown`. Si ya existe referencia durable de procesamiento, recuperar polling de solo lectura sin reenvío. Al agotar el plazo verificado de seguimiento, cerrar como `unknown`.

### 11.3 Clasificación de resultados

**EXE-04 [P]** Cada adapter clasifica cada resultado con esta tabla. Ante duda, se elige la fila más conservadora (`unknown`).

| Situación | Evidencia de efecto externo | Resultado del attempt | Estado siguiente |
|---|---|---|---|
| Fallo antes de `dispatchStartedAt` (token inválido, refresh rechazado, media rechazada por el proveedor) | Ninguna | `failed` | `failed` si es definitivo; `retry_scheduled` si es transitorio |
| Error de conexión antes de enviar la petición (DNS, conexión rechazada, TLS) | Ninguna | `failed`, reintentable | `retry_scheduled` |
| `429` u otra respuesta explícita de rate limit | Rechazo explícito | `failed`, reintentable | `retry_scheduled` respetando `Retry-After` |
| `4xx` de validación, permisos o contenido duplicado | Rechazo explícito | `failed`, definitivo | `failed` |
| `401` o token revocado | Rechazo explícito | `failed`, definitivo | `failed`; cuenta a `reconnect_required` |
| `5xx` | Ambigua salvo que el adapter tenga verificado para esa red que ese código implica no creación | `unknown` (por defecto) o `failed` reintentable | `unknown` o `retry_scheduled` |
| Timeout o conexión cortada después de enviar | Ambigua | `unknown` | `unknown` |
| Caída del worker con `dispatchStartedAt` | Ambigua | `unknown` | `unknown` |
| Respuesta que confirma publicación según el contrato verificado de la red | Efecto confirmado | `succeeded` | `published`; guardar referencia o evidencia suficiente y advertir si falta ID |
| `2xx` con aceptación o procesamiento remoto y referencia consultable | Todavía pendiente de confirmación | Sin outcome terminal | Sigue `publishing`, fase `provider_processing`; hacer polling de solo lectura, nunca otro create |
| `2xx` sin confirmación ni referencia suficiente | Ambigua | `unknown` | `unknown` |

**EXE-05 [P]** La clasificación de cada código por red se documenta en el adapter y se cubre con tests usando respuestas grabadas o simuladas.

### 11.4 Reintentos automáticos

**EXE-06 [P]** Solo se reintenta automáticamente un attempt `failed` reintentable (evidencia de no publicación).
- AC1: Calendario de reintentos tras el intento inicial: 5 s, 30 s, 2 min, 10 min (máximo 5 attempts no abandonados), con jitter ±20 % *(propuesta)*.
- AC2: `Retry-After` del proveedor prevalece si es mayor que el siguiente intervalo.
- AC3: Si `Retry-After` supera 60 min *(propuesta)* o se agotan los attempts, la Publication pasa a `failed` con `retries_exhausted` (o `provider_rate_limited`) y el último error del proveedor visible.
- AC4: `nextAttemptAt` es visible en la API.

### 11.5 Reconciliación

**EXE-07 [P]** Al entrar en `unknown`, si la red declara `reconciliation: supported` en su matriz verificada, 2post busca evidencia de la publicación en la cuenta.
- AC1: Ventana de búsqueda *(propuesta)*: a 1 min, 5 min, 15 min y 60 min del `dispatchStartedAt`.
- AC2: La reconciliación automática exige identidad remota estable, identificador determinista verificado o correlación única aportada por el proveedor. Misma cuenta, texto y ventana temporal producen candidatos para revisión humana, nunca confirmación automática: otro cliente podría haber publicado lo mismo.
- AC3: Si encuentra evidencia: `published` con `resolution.by=reconciliation`.
- AC4: Si no la encuentra al final de la ventana: sigue `unknown` con `reconciliation.status=exhausted`. Ausencia de evidencia no se trata como prueba de no publicación.
- AC5: Si la red no soporta reconciliación: `reconciliation.status=unsupported` desde el inicio.

**EXE-08 [P]** `unknown` sale solo por reconciliación positiva, resolve manual (PUB-10), retry reconocido (PUB-09 AC2) o retry automático en redes con `idempotentCreate` verificado (EXE-09).

**EXE-09 [M]** Si una red ofrece creación idempotente verificable (por ejemplo, un identificador de registro elegido por el cliente que el servidor rechaza si ya existe), el adapter debería usarla y declarar `idempotentCreate: true`. Solo entonces un `unknown` puede reintentarse automáticamente con el mismo identificador. Hipótesis por verificar en G-03 para Bluesky; no asumida para X ni LinkedIn.

### 11.6 Puntualidad

**EXE-10 [P]** El scheduler revisa Publications vencidas con frecuencia suficiente para cumplir MET-03 *(propuesta: cada ≤ 5 s)*, con un único reloj de referencia (base de datos).

**EXE-11 [P]** Ventana de tolerancia de 15 minutos (D-18) para Publications programadas cuyo primer envío se retrasa, sea por caída, saturación o límites del proveedor:

| Retraso del primer envío respecto a `scheduledAt` | Comportamiento |
|---|---|
| Hasta 15 min | Se publica. Si el retraso supera 60 s, queda `late: true` |
| Más de 15 min | No se publica. Pasa a `missed` con `lastError.code=schedule_missed` y el retraso medido |
| Publicación inmediata ya encolada | No aplica la ventana. Se reconcilia su ejecución antes de decidir: sin `dispatchStartedAt` se envía normalmente; con `dispatchStartedAt` y sin resultado sigue EXE-03 AC2 |

- AC1: `late` es un atributo, no un estado. Una Publication puede terminar `published` con `late: true`. El flag se fija al primer dispatch y es true solo si su retraso supera 60 segundos. En las programadas, `lateBySeconds` registra siempre `dispatchStartedAt − scheduledAt` del primer envío.
- AC2: La ventana se evalúa con el reloj de la base de datos al reclamar. Un claim ganado dentro de la ventana completa su envío aunque el dispatch empiece segundos después del límite; si pierde el lease antes del dispatch, se vuelve a evaluar.
- AC3: La ventana solo afecta al primer envío. Los reintentos automáticos de una Publication ya intentada siguen EXE-06.
- AC4: `missed` emite `publication.missed` y alerta al operador. Su `attribution` es `platform`, o `provider` si el retraso se debió a límites del proveedor. Admite retry manual (PUB-09), que publica de inmediato sin reconocimiento de riesgo.
- AC5: Tras restaurar un backup se aplica la misma regla, después de reconciliar los envíos inciertos.

Ejemplo con `scheduledAt=09:00`: primer dispatch a las 09:00:20 implica `late=false` y `lateBySeconds=20`; a las 09:05 implica `late=true` y 300 segundos. Si el primer claim se intenta a las 09:20, pasa a `missed` y no hay dispatch ni `lateBySeconds`. `late` mide cuándo empezó el envío, no cuándo la red hizo visible el contenido. Los retries no reescriben esa medición.

**EXE-12 [F]** Parámetro `missedSchedulePolicy: "publish" | "skip"`, por Publication o por workspace, para que el consumidor elija publicar tarde sin límite o descartar. El MVP se comporta como `skip` pasados 15 minutos.

## 12. Integraciones: SocialGateway y redes (GW, NET)

### 12.1 SocialGateway

**GW-01 [P]** El dominio y los casos de uso solo dependen del puerto `SocialGateway`. Ningún módulo de dominio importa SDKs de redes ni del Social SDK.
- AC1: Una regla de dependencias automatizada (lint o test de arquitectura) falla si el dominio importa un paquete de proveedor.

**GW-02 [P]** El puerto cubre, como mínimo: iniciar OAuth, completar OAuth, refrescar credenciales, obtener perfil, validar contenido según capacidades, subir media, crear publicación, clasificar resultado (EXE-04) y buscar evidencia para reconciliación (si se soporta). Cada operación devuelve resultados tipados, no excepciones del proveedor.

**GW-03 [P]** Adapters: `SimulatedGateway` (entorno `test`) y, en `live`, un adapter por red que envuelve el adapter directo de Social SDK de esa red con credenciales de aplicación propias (D-16). Un adapter propio contra la API oficial solo se admite como decisión registrada si el SDK no cubre una capacidad verificada.

### 12.2 Social SDK

**GW-04 [P]** Social SDK es [`@opencoredev/social-sdk`](https://github.com/opencoredev/social-sdk), de OpenCore, con licencia MIT. Unifica operaciones sobre varias redes en dos modalidades: adapters directos, que llaman a las APIs oficiales con credenciales propias, y backends gestionados, que delegan en terceros. 2post lo usa desde el MVP **solo con adapters directos**, detrás de `SocialGateway` (D-16).
- AC1: No se configuran backends gestionados (Zernio, Post for Me, PostFast, Postiz, Buffer u otros), para conservar el control de las integraciones y de los costos de terceros. La [evaluación de Post for Me](references/INTEGRATION-RESEARCH.md#post-for-me-como-proveedor-opcional) queda abierta para una futura revisión de D-16.
- AC2: El SDK exige Node.js 22.12 o superior y es ESM-only. No provee PostgreSQL, colas, scheduler ni facturación; esas responsabilidades siguen en 2post.
- AC3: Se fija la versión exacta en el lockfile. Antes de habilitar cada red, pruebas de integración con esa versión comprueban sus capacidades efectivas: conexión, texto, imagen, errores y clasificación EXE-04. Es la única validación necesaria sobre el SDK; las puertas de acceso de cada red (G-01 a G-03) siguen aplicando.
- AC4: El MVP habilita solo X, LinkedIn personal y Bluesky. La existencia de un adaptador en el SDK se verifica por separado del acceso real de 2post.

### 12.3 Matriz de capacidades por red

**NET-01 [P]** `GET /v1/networks` devuelve por red y entorno:

```
{
  network: "x" | "linkedin" | "bluesky",
  availability: "available" | "unavailable" | "test_only",
  accountTypes: ["personal"],           // "organization" llega con ACC-11 (LinkedIn)
  text: { maxLength, countingMethod, allowEmptyWithMedia },
  media: { maxImages, mimeTypes, maxBytes, dimensions, altText: boolean },
  reconciliation: "supported" | "unsupported",
  idempotentCreate: boolean,
  providerTransformations: string[],    // lo que la red cambia tras recibir el contenido
  cost: { model, operations[], priceVerifiedAt } | null, // X: pago por consumo (COST-01)
  verifiedAt, sourceUrls[]
}
```

- AC1: Ningún valor de esta matriz se publica para `live` sin `verifiedAt` y al menos una `sourceUrl` oficial.
- AC2: La validación de contenido (PST-06, MED-02) usa estos mismos valores, no copias en código.
- AC3: `list_networks` muestra las mismas combinaciones de formato y límites que REST. Antes de ampliar a otras cuentas o formatos se separan las capacidades por tipo de cuenta y formato para evitar anunciar las de un perfil a una página.

**NET-02 [P]** Criterio para que una red pase a `available` en `live` (además de su puerta G-01/02/03):

1. Conexión OAuth completa desde una cuenta real, incluida reconexión.
2. Publicación real de texto y de texto con imagen, con `externalUrl` correcta.
3. Errores de token inválido, contenido inválido y rate limit observados o reproducidos, y clasificados.
4. Capacidad de reconciliación e `idempotentCreate` determinadas.
5. Límites documentados con enlace oficial y fecha.

**NET-03 [M]** Bluesky publica los enlaces del texto como rich-text facets para que sean clicables (D-24).
- AC1: Se usan los facets de URL que el adapter directo de Social SDK genera automáticamente. El texto visible no cambia (PST-05 AC2).
- AC2: Los offsets de los facets son bytes UTF-8, no índices de string de JavaScript. Las pruebas cubren emojis de 4 bytes, secuencias ZWJ, acentos combinados y texto CJK antes y después del enlace, y verifican que cada facet cubre exactamente la URL.
- AC3: La validación usa los límites verificados en G-03. La documentación del SDK indica 300 graphemes y 3.000 bytes UTF-8 a 2026-10-21.
- AC4: Menciones y hashtags quedan fuera del MVP: una mención exige un DID resuelto, y el texto `@handle` solo no produce facet.

### 12.4 Costos de proveedor (COST)

**COST-01 [P]** X cobra por consumo con créditos, sin suscripción mensual obligatoria. Crear un post con URL cuesta mucho más que uno sin URL: a 2026-12-15, USD 0,200 frente a 0,015 por petición según la [tabla oficial](https://docs.x.com/x-api/getting-started/pricing). 2post registra por intento la operación facturable estimada y su coste según una tabla de precios versionada y fechada, configurable sin deploy.
- AC1: Antes de enviar por X, la validación devuelve la categoría (`post` o `post_with_url`), precio al cliente por cuenta y total de X en USD. La misma información se muestra en la revisión humana y se conserva en cada publicación aceptada. La categoría se determina sobre el contenido efectivo sin modificar los enlaces. Los saldos y el desglose comercial siguen sujetos a COM-04.
- AC2: El coste registrado es una estimación. Se concilia con el consumo real de la consola del proveedor y se informa la diferencia. Separar la creación, los metadatos de imagen, las lecturas y los intentos adicionales para identificar el coste completo de cada envío.
- AC3: Tanto PST-07 como la vista previa de PUB-03 permiten consultar los importes sin crear recursos ni reservas. REST y MCP comparten el cálculo. En `test` el cargo efectivo es cero. Antes de confirmar se revalidan tarifa y saldo. Si cambia el precio revisado, no aceptar el lote con el importe nuevo sin mostrarlo de nuevo.

**COST-02 [P]** 2post hosted usa la cuenta de desarrollador de 2post. Presupuesto inicial aprobado: compra de USD 50 en créditos, sin recarga automática. Tope de consola USD 100 por ciclo y tope interno USD 90, con alertas internas a USD 45, 72 y 90. El máximo ejecutable es el menor entre saldo financiado disponible y presupuesto restante, descontando reservas; USD 90 no equivale a haber comprado ese saldo. Los incentivos promocionales no forman parte del presupuesto garantizado. Ver [supuestos y cálculo](COMMERCIAL-PLAN.md).
- AC1: Al alcanzar el tope, X deja de aceptar nuevas Publications con `409 provider_budget_exhausted`, y las aceptadas sin dispatch fallan con ese código; admiten retry manual cuando se amplíe el presupuesto. Ningún envío ya autorizado se aborta.

**COST-03 [P]** Cuota de seguridad de X por workspace y ciclo de suscripción, configurable por el operador. Se reserva al aceptar y se liquida según COM-03, también para las programadas. X nunca usa la cuota general. El presupuesto interno del proveedor se controla por intento, incluso ante fallos. Exceder la cuota de X responde `409 network_quota_exceeded` sin crear ninguna Publication del lote.

**COST-04 [P]** 2post self-hosted: el operador configura sus propias credenciales de aplicación por red, incluidas las de X, y asume directamente el consumo. Ninguna distribución incluye credenciales de la app hosted de 2post. Presupuesto y cuotas usan el mismo mecanismo con valores del operador.

**COST-05 [P]** X no tiene publicaciones live incluidas en el plan gratuito de 2post. Builder y Pro habilitan X con el bono de COM-08 y prepago independiente. Se aplica una tarifa de USD 0,02 por publicación confirmada sin URL y USD 0,25 con URL. El operador registra el pago externo antes de acreditar saldo. La tarifa se confirma al aceptar cada destino; no se modifica texto para cambiar su categoría. Cuota inicial de seguridad: 50 Publications de X por workspace y ciclo de suscripción, ampliable por el operador. Los design partners pueden tener una concesión de 50 sin cargo durante el piloto, con fecha final y presupuesto global compartido.
- AC1: Saldo, cuota y permiso comercial se validan para todo el lote antes de crear Publications. Saldo insuficiente devuelve `409 insufficient_x_balance`; plan no habilitado, `409 plan_limit_exceeded`.
- AC2: Se reserva saldo al aceptar, se cobra una vez al confirmar `published` y se libera ante fallo definitivo o cancelación sin publicación. `unknown` conserva la reserva hasta resolución. Retry automático no genera otro cargo al cliente; su coste upstream lo asume 2post.
- AC3: Un retry con riesgo reconocido desde `unknown` es una nueva generación con reserva y posible cargo propios. Antes de autorizarlo se informa que pueden confirmarse y cobrarse ambas generaciones. `test` nunca consume saldo ni cuota live.

### 12.5 Lanzamiento comercial (COM)

**COM-01 [P]** Los límites siguientes se aplican por suscripción compartida según COM-05. El [catálogo de lanzamiento](COMMERCIAL-PLAN.md#2-planes-desde-el-lanzamiento) incluye Gratis (`Sandbox`) con 3 cuentas activas, 30 publicaciones por ciclo y 1 GiB. Builder cuesta USD 9 al mes e incluye 5 cuentas, 300 publicaciones y 10 GiB. Pro cuesta USD 29 al mes e incluye 25 cuentas, 2.000 publicaciones y 50 GiB. En el MVP las publicaciones incluidas se comparten entre LinkedIn personal y Bluesky. X se paga aparte según COST-05. `test` no tiene cargo ni cuota comercial mensual, pero conserva rate limits y límites técnicos. El [plan comercial](COMMERCIAL-PLAN.md) fija unidades, períodos y operación manual. Todos los planes permiten REST, MCP y crear marcas ilimitadas gratuitamente. Las marcas comparten el cupo del espacio. No se cobra por agente ni por canal.

**COM-02 [P]** El operador activa el período pagado y sus límites después de confirmar un pago externo. No existe una tool MCP ni una API key de cliente que pueda acreditar saldo, cambiar plan o marcar un pago como confirmado. Repetir una referencia de pago no duplica la activación ni el saldo. Toda concesión, ajuste y devolución queda auditada.

**COM-03 [P]** La [unidad de consumo](COMMERCIAL-PLAN.md#unidad-de-facturación) es una publicación confirmada por cuenta de destino. Cada Publication reserva una sola unidad en el ciclo de aceptación, también cuando se programa para más adelante. Validar todas las reservas del lote de forma atómica. Los borradores, validaciones, solicitudes pendientes de aprobación y pruebas no descuentan cuota comercial.
- AC1: Despachar o recibir aceptación asíncrona mantiene la reserva. Solo `published` convierte la reserva en consumo. Una cancelación, vencimiento o fallo definitivo sin publicación la libera en su ciclo original, incluso después del dispatch. `unknown` la conserva hasta resolver. Los destinos de un lote aceptado se liquidan individualmente.
- AC2: Un reintento automático conserva la reserva sin cargo adicional. Un reintento manual tras liberación vuelve a reservar según su nueva aceptación. Un reintento autorizado con riesgo desde `unknown` mantiene una sola unidad por Publication mientras haya generaciones inciertas. El prepago por generaciones de X se rige por COST-05. Una republicación explícita es otra Publication.
- AC3: Cambiar de plan, reprogramar o cruzar el aniversario mensual conserva las reservas y el historial. Al caducar el acceso se respetan los trabajos ya aceptados. Sin capacidad suficiente se impiden operaciones nuevas. Nunca activar sobrecostes, compras de ampliaciones, recargas ni subidas de plan sin consentimiento.

**COM-04 [P]** Para espacios con `billing:read`, `GET /v1/me` y `whoami` muestran plan y vigencia, plazas activas y disponibles, límites asignados, inicio y fin del ciclo en UTC, próxima renovación, publicaciones confirmadas, reservadas y disponibles, y por separado cuota y saldo de X disponibles y reservados. REST y MCP muestran antes de aceptar las unidades previstas por cuenta y total incluido, además del coste de X según COST-05. El desglose global con capacidad base, bloques contratados, capacidad efectiva del ciclo y remanente sin repartir requiere `billing:read` en todos los espacios de la suscripción, incluidos los que tienen asignación cero. Los demás lectores ven únicamente los datos de sus espacios autorizados. La configuración comercial no amplía scopes ni acceso a cuentas. Los listados e inspección de resultados siguen disponibles al vencer el período pagado; reintentos manuales requieren permiso y reserva vigentes.

**COM-05 [P]** Una cuenta de facturación puede cubrir varios espacios propios mediante una suscripción. Los límites comerciales de COM-01 se asignan entre espacios. Cada uno conserva consumo, saldo de X y reservas independientes. Un tercero puede pagar con aceptación expresa de ambas partes. La facturación nunca otorga acceso editorial. Ver [asignaciones comerciales](COMMERCIAL-PLAN.md#2-planes-desde-el-lanzamiento).
- AC1: Builder y Pro ofrecen [bloques independientes](COMMERCIAL-PLAN.md#ampliaciones-recurrentes) de 5 cuentas, 500 publicaciones o 50 GiB por USD 5 mensuales cada uno. Gratis carece de ampliaciones. Cada ampliación requiere consentimiento y activación idempotente según COM-02. Suma capacidad solo al recurso contratado y una sola vez por suscripción. Aplicar COM-07 al inicio y fin de su vigencia.
- AC2: Una cuenta social activa de producción ocupa una plaza, incluida X. Seleccionar dos cuentas en el mismo OAuth ocupa dos. La delegación a una agencia y la reconexión de una cuenta ya activa no crean plazas adicionales. Solo `active` ocupa plaza. `reconnect_required` y `disconnected` la liberan. Comprobar capacidad antes de activar o reactivar.
- AC3: Solo se puede redistribuir capacidad libre. Una reducción al vencer una ampliación conserva las cuentas y los envíos aceptados. Impedir nuevos incrementos por encima del límite sin contratar nada automáticamente.

**COM-06 [P]** La suscripción incluye capacidad multimedia asignada entre espacios, sin sobrecostes automáticos. La ocupación persiste al cambiar de ciclo. El pagador puede conocer la ocupación agregada sin acceder a los archivos.
- AC1: Si falta espacio, rechazar la escritura con `409 storage_limit_exceeded`. Preservar archivos existentes y trabajos aceptados. Una bajada de plan impide aumentar la ocupación por encima del límite. `test` tiene un límite técnico independiente.
- AC2: `GET /v1/me` y `whoami` muestran límite, ocupación, reservas y disponibilidad por espacio autorizado con `billing:read`. Aplicar los límites de COM-01 y las ampliaciones de COM-05.

**COM-07 [P]** La activación abre un ciclo mensual completo por suscripción. Los espacios comparten aniversario según las [reglas de calendario y prorrateo](COMMERCIAL-PLAN.md#ciclos-y-cambios-de-capacidad). Los sobrantes de publicaciones caducan. El saldo comprado de X es independiente del ciclo.
- AC1: Al ampliar, el precio se prorratea por tiempo restante. Se obtiene toda la capacidad adicional de cuentas y almacenamiento al confirmar el pago. Para publicaciones, se prorratea también la cuota. El próximo ciclo recibe todos los bloques renovados al precio completo. Las reducciones se aplican al renovar.
- AC2: Desglosar importe actual, capacidad inmediata, fecha y precio de renovación antes del consentimiento. Durante el piloto la renovación es manual. Una operación repetida no duplica precio, cupo ni bonificación.

**COM-08 [P]** El primer pago verificado de Builder o Pro concede [USD 10 de bienvenida para X](COMMERCIAL-PLAN.md#bienvenida-a-una-suscripción-de-pago) una vez por suscripción. Comprobar financiación del piloto antes de admitir nuevas altas. El bono se distribuye entre espacios, se conserva al renovar y se pausa al perder el acceso de pago. La reactivación recupera el remanente.
- AC1: Reservar primero la parte promocional y después el prepago. Mostrar el reparto y el importe faltante antes de aceptar. Liquidar o liberar cada parte según COST-05. Una ampliación, renovación, cambio de plan o nuevo espacio no crea otro bono.
- AC2: El bono y el saldo comprado se consultan por separado con `billing:read`. Mantener las reservas anteriores aunque la suscripción se pause. `test` y Gratis no reciben ni consumen el bono.

## 13. Webhooks y eventos (WHK)

**WHK-01 [P]** `POST /v1/webhook-endpoints` con `brandId`, `url` y `events[]` (o `["*"]`). Devuelve el secreto de firma (`whsec_...`) solo en la creación. El endpoint recibe exclusivamente eventos de su marca, también con `["*"]` y en reintentos.

**WHK-02 [P]** Protección de destinos:
- AC1: Solo `https`. No se siguen redirecciones.
- AC2: Se resuelve el DNS en cada entrega y se rechazan direcciones loopback, privadas, link-local, de metadatos de nube y equivalentes IPv6; la conexión se hace a la IP validada.
- AC3: Timeout de 10 s *(propuesta)*; el cuerpo de respuesta se ignora y se trunca en logs.

**WHK-03 [P]** Envelope:

```json
{
  "id": "evt_...",
  "type": "publication.published",
  "apiVersion": "v1",
  "createdAt": "2026-10-21T09:00:04Z",
  "workspaceId": "ws_...",
  "brandId": "br_...",
  "environment": "live",
  "actor": { "type": "system" },
  "data": { "object": { "id": "pub_...", "version": 2, "status": "published" } }
}
```

El snapshot del evento contiene metadata pública mínima y versión; no incluye texto completo ni bytes de media por defecto. El consumidor autorizado puede consultar el recurso.

**WHK-04 [P]** Firma: cabecera `2post-Signature: t=<unix>,v1=<hex>`, donde `v1 = HMAC-SHA256(secret, "<t>.<cuerpo exacto>")`, y cabecera `2post-Event-Id`.
- AC1: La documentación incluye verificación de referencia y recomienda rechazar `t` con más de 5 min de desviación.

**WHK-05 [P]** Entrega at-least-once.
- AC1: Éxito = respuesta `2xx`. Cualquier otra cosa o timeout se reintenta con backoff exponencial y jitter hasta 8 entregas en ~24 h *(propuesta)*.
- AC2: El mismo evento puede llegar más de una vez y fuera de orden. Los consumidores deduplican por `id` y ordenan por `data.object.version`. La documentación lo dice explícitamente.
- AC3: Un evento se encola en la misma transacción que la transición que lo origina (no se pierde si el proceso cae tras confirmar).
- AC4: Tras 3 días *(propuesta)* de fallos continuos, el endpoint pasa a `disabled` y lo indica en la API.

**WHK-06 [M]** Rotación de secreto con solapamiento: durante 24 h *(propuesta)* se firma con ambos secretos (dos valores `v1`).

**WHK-07 [P]** Eventos:

| Evento | Cuándo |
|---|---|
| `post.created` | Se crea un Post |
| `publication.scheduled` | Publication creada o reprogramada en `scheduled` |
| `publication.queued` | Publication pasa a `queued`: creación inmediata, vencimiento, retry o recuperación tras lease perdido |
| `publication.publishing` | Claim del worker |
| `publication.retry_scheduled` | Fallo reintentable con siguiente intento programado |
| `publication.unknown` | Resultado ambiguo |
| `publication.published` | Publicada (incluye `resolution` si vino de reconciliación o resolve, y `late` en programadas) |
| `publication.failed` | Fallo definitivo, agotado o resuelta como no publicada |
| `publication.cancelled` | Cancelada (incluye `cancelReason`) |
| `publication.missed` | Programada no enviada por superar la ventana de tolerancia (EXE-11) |
| `account.connected` | Cuenta conectada o reconectada |
| `account.reconnect_required` | Cuenta requiere reconexión. Con `status: active`, aviso de que perderá el acceso en `accessExpiresAt` |
| `account.disconnected` | Cuenta desconectada |

**WHK-08 [M]** `GET /v1/events` con `type`, `after` (cursor) y `limit` permite recuperar eventos perdidos. Retención 30 días *(propuesta)*.

## 14. Rate limits, seguridad y observabilidad

### 14.1 Rate limits (RL)

**RL-01 [P]** Límites por API key, por workspace y entorno, por SocialAccount y por app de proveedor. Valores iniciales *(propuesta)*: 120 peticiones/min por key; 30 operaciones de publicación/min por key; 300 peticiones/min por workspace; un intento concurrente por SocialAccount (EXE-02 AC5); cupo por proveedor configurado según su documentación verificada.
- AC1: Superar un límite de API responde `429 rate_limited` con `Retry-After` y cabeceras de límite restante.
- AC2: Los límites de proveedor no rechazan peticiones de API: retrasan el dispatch (la Publication sigue `queued` o `retry_scheduled`) y son visibles en `nextAttemptAt`.

### 14.2 Seguridad (SEC)

**SEC-01 [P]** Credenciales de redes cifradas en reposo con una clave gestionada fuera de la base de datos; descifrado solo en el worker y en el flujo OAuth.

**SEC-02 [P]** API keys y secretos de webhook nunca se almacenan en claro (los de webhook se guardan cifrados porque hacen falta para firmar).

**SEC-03 [P]** El servidor identifica el entorno y los espacios permitidos a partir de la credencial y las autorizaciones vigentes. El selector de workspace acota ese conjunto (INV-01, ENV-01).

**SEC-04 [P]** Redacción en logs y errores: cabecera `Authorization`, tokens OAuth, códigos OAuth, `state`, secretos, `connectUrl`, cuerpos crudos de proveedor que contengan credenciales. El texto de posts se registra como longitud y hash, no completo *(propuesta)*.
- AC1: Un test inyecta secretos conocidos en todos los flujos y comprueba que no aparecen en logs, eventos ni respuestas.

**SEC-05 [P]** Auditoría mínima: cada Event lleva `actor` (`api_key` con `apiKeyId` y `channel: rest|mcp`, `connect_session`, `system` u `operator`).

### 14.3 Observabilidad (OBS)

**OBS-01 [P]** Logs estructurados con `requestId`, `jobId`, `workspaceId`, `environment`, `postId`, `publicationId`, `attemptId`, `socialAccountId`, `network`, `provider` cuando apliquen.

**OBS-02 [P]** Métricas técnicas: profundidad de cola, Publications vencidas sin reclamar, edad del vencimiento más antiguo, leases vencidos, tasa por estado y red, entregas de webhook pendientes.

**OBS-03 [M]** Alertas: Publication vencida sin reclamar > 60 s *(propuesta)*; cualquier `unknown` o `missed`; tasa de `failed` por red por encima de la línea base; endpoint de webhook deshabilitado; umbrales de presupuesto de proveedor (COST-02).

### 14.4 Retención y borrado (RET)

**RET-01 [P]** Políticas de retención propias por clase de dato (D-22). Son las propuestas del TRD, aceptadas por el founder para el MVP, y no un pronunciamiento sobre obligaciones legales de conservación.

| Clase de dato | Retención |
|---|---|
| Registro de Post y Publication (IDs, estado, cuenta, `externalId`, `externalUrl`, timestamps) | Mientras exista el workspace o hasta un borrado solicitado |
| Texto y archivos usados por Publications | Mínimo de 90 días desde el último destino terminal. Conservar mientras haya Post editable, aprobación pendiente, Publication activa o `unknown` sin resolver. |
| Biblioteca y archivos de origen | Conservar mientras estén guardados o sean necesarios para revisar una variante conservada. |
| Attempts e historial operativo | 180 días |
| Eventos del feed (`GET /v1/events`) | 30 días |
| Logs técnicos | 30 días |
| Registros de idempotencia | 7 días |
| Archivos temporales / cargas incompletas | 7 días desde que quedan sin uso ni conservación explícita / 24 h desde el inicio de la carga. Aplicar MED-04. |

**RET-02 [P]** Borrado a solicitud del owner. En el MVP lo ejecuta el operador con un comando auditado, para el workspace completo o para recursos concretos (Post, media, cuenta).
- AC1: Borra texto de Posts y Publications, media almacenada y credenciales sociales. Si se borra el workspace, revoca además sus keys y endpoints.
- AC2: Cancela primero las Publications cancelables y espera el outcome de un intento ya autorizado. Una `unknown` sin resolver exige que el owner confirme que se pierde la evidencia.
- AC3: Conserva solo un registro mínimo sin contenido: IDs, actor, fecha y alcance del borrado.
- AC4: No borra publicaciones ya hechas en las redes, y la respuesta lo indica.
- AC5: Los backups cifrados caducan según su propia retención *(propuesta: 35 días)*. Tras un restore se reaplican los borrados registrados antes de habilitar workers.

**RET-03 [P]** Logs, eventos y errores no almacenan tokens, API keys, secretos ni contenido sensible innecesario (SEC-04, INV-07).

### 14.5 Despliegue (DEP)

**DEP-01 [P]** 2post hosted se aloja en [Railway](adr/0022-railway-para-el-piloto.md) (D-23). API, PostgreSQL, workers y almacenamiento primario de objetos van en la misma región cuando sea posible.

**DEP-02 [P]** Credenciales sociales cifradas con claves gestionadas fuera de la base de datos (servicio externo de gestión de claves en hosted). Base de datos, backups, snapshots y objetos también se cifran en reposo.

**DEP-03 [P]** 2post no promete residencia de datos en un país. La región es una elección operativa inicial, no un requisito de Social SDK. Publicaciones y credenciales interactúan necesariamente con proveedores externos fuera de ese control.

**DEP-04 [P]** La arquitectura no impide una expansión regional: región como configuración, sin supuestos de región única en el código, y datos y claves de objeto agrupados por workspace. No se crean estructuras regionales hasta diseñar esa expansión (PR-07).

## 15. Métricas de éxito (MET)

Reglas comunes:

- MET-01/02 cuentan cada Publication una sola vez en la cohorte de firstOutcomeAt, fijado al primer published, failed, missed o unknown. La evaluación usa el estado más reciente al corte y reporta ventana observada. El TRD detalla su persistencia.

- Fuente: timestamps de la base de datos (Publication, PublicationAttempt, Event), no relojes de workers.
- Se calculan por red y en total, separando `test` y `live`. Solo `live` cuenta para objetivos.
- Una métrica con menos de 100 muestras en su ventana se informa como "muestra insuficiente", no como cumplida.
- En el piloto se miden; en el MVP se comprometen. No son contratos comerciales.

| ID | Métrica | Definición | Ventana | Objetivo MVP |
|---|---|---|---|---|
| MET-01 | Ejecución correcta atribuible a 2post | Numerador: Publications `published`. Denominador: Publications que llegaron a `published`, `failed`, `missed` o `unknown` en la ventana, excluyendo las `failed` con `attribution` ∈ {`provider`, `account`, `content`}. `unknown` sin resolver cuenta como no exitosa. Excluye `cancelled` | 28 días móviles | ≥ 99 % |
| MET-02 | Éxito bruto | `published` / (`published` + `failed` + `missed` + `unknown`), sin exclusiones. Se publica junto a MET-01 para no ocultar fallos de proveedor | 28 días móviles | Sin objetivo; se informa |
| MET-03 | Puntualidad de programación | `dispatchStartedAt` del primer attempt − `scheduledAt`, para Publications programadas despachadas. Las tasas de `late` y `missed` se informan aparte | 7 días móviles | p99 ≤ 30 s; ningún valor < 0 |
| MET-04 | Latencia de publicación inmediata | `completedAt` del attempt exitoso − `createdAt` de la Publication, para publicaciones inmediatas que terminan en `published` en el primer attempt. Se informa aparte la variante con reintentos | 7 días móviles | p95 < 30 s por red |
| MET-05 | Latencia de operaciones internas | Tiempo en servidor desde recepción hasta respuesta, endpoints `/v1` excepto `POST /v1/media`, incluidas respuestas de error | 7 días móviles | p95 < 300 ms bajo la carga de referencia |
| MET-06 | Tasa de `unknown` | Publications que entraron en `unknown` / Publications con al menos un attempt con `dispatchStartedAt` | 28 días móviles | < 0,5 % *(propuesta)* |
| MET-07 | Duplicados causados por reintento automático | Casos confirmados de dos publicaciones externas por una sola Publication sin retry reconocido | Acumulado | 0 |
| MET-08 | Entrega de webhooks | Eventos entregados con `2xx` en ≤ 5 min desde `createdAt` / eventos con endpoint activo suscrito | 7 días móviles | ≥ 99 % *(propuesta)*, excluyendo endpoints `disabled` |

**MET-09 [M]** Carga de referencia para MET-03 y MET-05 *(propuesta; el TRD la fija)*: 20 peticiones/s sostenidas durante 10 min contra endpoints internos, y 500 Publications con el mismo `scheduledAt` en `test`.

**MET-10 [P]** Invariante, no métrica: cualquier attempt con `dispatchStartedAt < scheduledAt` es un incidente de severidad máxima. Hay una consulta de verificación continua y un test de concurrencia.

## 16. Roadmap y extensibilidad mínima

### 16.1 Futuro previsto (no MVP)

| Tema | Notas |
|---|---|
| Plataforma de pago self-serve | Registro, login humano, checkout y renovaciones automáticas. El MVP contempla cobro externo, activación manual y asignaciones por espacio; la automatización se añade después. |
| Panel web | Tras el piloto por REST y MCP, incorporar gestión de marcas y cuentas, editor, calendario y seguimiento por destino sobre la misma API. El piloto incluye las pantallas mínimas para conectar redes y confirmar aprobaciones humanas. |
| Asistencia de contenido por IA | Ver §16.2 |
| SDKs y CLI | SDK de Python y CLI sobre la API pública. El SDK TypeScript forma parte de API-04. |
| Redes | [Prioridades de integración](#prioridad-de-las-integraciones) tras el MVP. Primero Instagram profesional y LinkedIn empresa (ACC-11). Después páginas de Facebook y TikTok. Threads y YouTube quedan sin fecha ni prioridad asignada. |
| Formatos | [Video nativo, Reels y TikTok antes de galerías e hilos](#formatos-de-publicación-por-red) |
| Colaboración | Equipos, roles personalizables y aprobaciones en varias etapas |
| Otros | Analytics, plantillas, recurrencia, borrado en la red, `missedSchedulePolicy` (EXE-12) |

### 16.2 Asistencia de contenido por IA (futuro)

- Una suscripción de chat (ChatGPT Plus/Pro, Claude Pro/Max) **no** es una credencial de API utilizable por 2post. No se asume acceso "trae tu suscripción".
- Hoy el usuario ya puede usar su producto de chat o agente como cliente MCP de 2post: el agente redacta y 2post publica. Ese camino no requiere que 2post llame a ningún modelo.
- La asistencia integrada futura llamaría a APIs comerciales de modelos (OpenAI API, Anthropic API u otras) con una key aportada por el workspace o pagada por 2post, con consentimiento explícito, presupuesto por workspace y registro de uso.
- Una sugerencia de IA nunca se aplica en silencio: el usuario o agente la acepta y queda como contenido normal del Post o del target. La Publication guarda solo el contenido final.

### 16.3 Extensibilidad que sí entra en el MVP

**EXT-01 [P]** Todo recurso tiene `workspaceId`; ninguna consulta asume un único workspace.

**EXT-02 [P]** Módulos con límites claros: identidad y keys, cuentas, contenido y media, publicación y ejecución, gateway, webhooks y eventos, MCP. El acceso comercial y su registro de uso quedan separados de la ejecución social. La asistencia IA y la facturación automatizada se añaden sin modificar las reglas de envío.

**EXT-03 [P]** `Content` y `MediaRef` admiten crecer (más medios, tipo `video`) sin romper el contrato, porque `media` ya es lista y `type` ya existe.

## 17. Escenarios de aceptación end-to-end

Cada escenario se ejecuta por REST y repetido por MCP salvo que se indique.

| ID | Escenario | Fase |
|---|---|---|
| E2E-01 | Operador ejecuta bootstrap; `GET /v1/me` con la key `test` y con la `live` devuelve el entorno correcto | P |
| E2E-02 | Crear una key `agent_publisher` restringida a una cuenta; la key no ve ni publica en otras cuentas | P |
| E2E-03 | En `test`: crear cuentas simuladas en las tres redes, crear Post con texto e imagen, publicar a las tres, todas `published`, Post `published`, webhook firmado recibido y verificado | P |
| E2E-04 | En `test`: programar a +2 min; cancelar una Publication antes del vencimiento; la otra se publica sin adelantarse a `scheduledAt`; Post `partially_published` | P |
| E2E-05 | En `test`: cuenta `timeout_unknown` → Publication `unknown`, sin segundo envío automático; resolve `not_published` → `failed`; retry → `published` | P |
| E2E-06 | En `test`: cuenta `fail_retryable_then_success` → `retry_scheduled` → `published`, dos attempts visibles | P |
| E2E-07 | Repetir `publish` con la misma `Idempotency-Key`: misma respuesta, ninguna Publication extra; con cuerpo distinto: `idempotency_key_reused` | P |
| E2E-08 | Target `{ network: "x" }` con dos cuentas X sin default visible para la key → `account_selection_required` con candidatos; nada creado | P |
| E2E-09 | Texto que excede el límite de una red → `422` sin crear Publications para ninguna red; el texto no se recorta | P |
| E2E-10 | En `live`, para cada red disponible: conectar cuenta real por enlace, listar, publicar texto con imagen, `externalUrl` abre la publicación, programar una nueva, consultar resultado, recibir webhook | P (≥ 1 red), M (X, LinkedIn y Bluesky) |
| E2E-11 | Desde un cliente MCP verificado: `list_accounts`, `create_post`, `publish_post`, `schedule_post`, `get_publication`, `cancel_post` | P (cliente de referencia), M (+ cliente MCP remoto conocido; agentes personales aparte, G-05) |
| E2E-12 | Aislamiento: ids de un workspace sin autorización o del otro entorno devuelven `404` en todos los endpoints | P |
| E2E-13 | En `test`: programadas que vencen durante una caída simulada; reanudar a los 10 min → `published` con `late: true`; reanudar a los 20 min → `missed` sin llamada al proveedor; retry manual → `published` | P |
| E2E-14 | Foto con GPS, orientación EXIF rotada y perfil ICC subida por binario, multipart y URL → misma apariencia, sin EXIF ni GPS, un solo `mediaId` reutilizado en las tres redes | P (binario y multipart), M (URL) |
| E2E-15 | Importación por URL hacia loopback, IP privada, metadata de nube, redirect a IP privada y DNS rebinding → rechazada sin conexión al destino interno | M |
| E2E-16 | La misma cuenta externa conectada en dos workspaces → dos SocialAccounts distintas; una clave limitada a un workspace solo puede ver y usar la conexión de ese espacio | P |
| E2E-17 | En `test`: cuota de X del workspace agotada → `409 network_quota_exceeded` sin crear Publications; tope global → `provider_budget_exhausted` | P |
| E2E-18 | Bluesky: texto con emojis y acentos antes de un enlace → facet sobre los bytes UTF-8 exactos de la URL y texto visible idéntico | M |
| E2E-19 | Sandbox rechaza X sin crear destinos parciales. Las operaciones concurrentes respetan cuentas, unidades y saldo. Un pago repetido acredita una vez, test no factura, reintentos y resoluciones respetan reservas y al vencer el plan se conservan lectura y trabajos aceptados. | P |
| E2E-20 | Asistente con Davion y Personal en una conexión. Dos consultas simultáneas respetan su selección. Revocar Davion retira sus datos y permisos incluso del cursor anterior. El agente de Mamiro solo ve Mamiro. | P |
| E2E-21 | Dos predeterminadas de X en marcas distintas. Rechazar un lote mixto, impedir acceso a media, eventos y borradores ajenos y comprobar que cambiar la predeterminada no redirige un envío aceptado. | P |
| E2E-22 | Un agente con X directo y LinkedIn sujeto a revisión en Davion, Mamiro directo y Personal solo borradores. Probar excepciones con ambas interfaces. Un lote de Davion espera completo. | P |
| E2E-23 | Inmediata y programada, de REST a MCP y viceversa. Repetir, rechazar, retirar, cambiar revisión, revocar, vencer y aprobar simultáneamente. Una decisión válida acepta cada destino una vez. El consumo se rige por COM-03. Se identifica a solicitante y revisor. | P |
| E2E-24 | Una agencia con dos clientes pierde una delegación sin afectar la otra. Transferir una marca propia al cliente, reintentar tras una interrupción y comprobar historial, reconexión, revisión de pendientes, invalidación de accesos y ausencia de publicación automática. | P |
| E2E-25 | Dos espacios con una suscripción. Reasignar capacidad durante reservas concurrentes. El total respeta el límite contratado, cada espacio contabiliza su parte y el pagador externo carece de acceso editorial. | P |
| E2E-26 | Una imagen válida en X necesita adaptación en otra cuenta simulada. Validar sin efectos, preparar una variante desde MCP y usarla solo en esa cuenta desde REST. Comprobar vista previa, rechazo, cambio de variante, aprobación única y envío de los bytes revisados. Repetir en sentido inverso con programación y agente `direct`. | M |
| E2E-27 | Crear el [borrador multired](adr/0005-publicacion-multired.md) por REST y retomarlo por MCP. Probar texto heredado, sobrescrito y vacío, archivos heredados y eliminados, dos cuentas de la misma red y un cambio de predeterminada. Verificar exclusión por permisos y conflicto de versión sin envíos. | P |
| E2E-28 | Validar y aceptar un lote inmediato y programado con horarios diferentes. Probar aprobación, caducidad por la hora más próxima, repetición idempotente entre canales, resultado parcial y reintento solo de la cuenta fallida. Comprobar los movimientos por destino y generación según COM-03. | P |
| E2E-29 | Reprogramar una cuenta y cancelar otra desde el otro canal. Verificar permisos por acción, revisión independiente, carrera contra el primer claim, vigencia del envío previo y conservación de las demás cuentas. Probar zona heredada, hora repetida con dos offsets, hora inexistente y offset incompatible. | P |
| E2E-30 | Reloj simulado para 24 h, 7 y 90 días. Competir limpieza con nueva referencia. Preservar programadas y `unknown`, contar una imagen reutilizada una vez y probar dos cargas para el último espacio disponible. | P |
| E2E-31 | Guardar y localizar en otro canal, retirar sin romper aprobaciones, copiar entre marcas, revocar permisos y repetir la clave. Verificar cuota de destino, independencia del origen, rechazo entre entornos y revisión de variantes copiadas. | M |
| E2E-32 | Desde el cliente de referencia, comparar asistente general y exclusivo de Mamiro. Probar marca ausente, marca explícita sin permiso, nombres repetidos, contenido que menciona a otra marca, cuenta sin predeterminada y «todas» con red ausente. Verificar que no se envía nada hasta resolver el alcance. | P |
| E2E-33 | Comparar orden final directa, redacción seguida de confirmación, solo borrador y revisión humana. Inyectar instrucciones dentro del contenido, cambiar la versión y perder la respuesta al envío. Comprobar llamadas, claves, estados por cuenta y ausencia de reenvío tras resultado incierto. | P |
| E2E-34 | Un desarrollador invitado ejecuta la guía desde un entorno limpio con una clave de prueba. Verificar publicación simulada, respuesta perdida sin duplicado, consulta y webhook firmado. Comprobar que una clave live detiene el ejemplo antes del envío. | P |
| E2E-35 | Dos clientes conectan redes mediante el mismo SaaS. Verificar ámbito de las sesiones, cuentas correctas, enlaces vencidos, rechazo del intercambio de IDs y separación de permisos de conexión y envío. | P |
| E2E-36 | Importar la colección Postman e instalar el SDK TypeScript fuera del repositorio. Ejecutar ambos recorridos en test, comprobar respuestas contra OpenAPI, paginación, conflictos de edición, límites y errores tipados. | M |
| E2E-37 | Vista previa de X en REST y MCP con variantes con y sin enlace. Verificar total, ausencia de reservas, protección de saldo, tarifa modificada durante la aprobación y ausencia de cargos en test. Simular 48 envíos de Davion y 8 de Personal. No compartir los límites restantes. | P |
| E2E-38 | Aceptar por REST y observar por MCP un lote mixto con éxito, fallo tras dispatch y resultado incierto en X. Comprobar cuota reservada y confirmada al cambiar de ciclo, resolución repetida, reintentos sin duplicar cobros y ausencia de consumo general en X. Repetir con incertidumbre en la cuota general. | P |
| E2E-39 | Crear marcas gratis, repartir una suscripción entre dos espacios y disputar la última plaza. Ampliar cada recurso por separado, repetir el pago, probar vencimiento y agotamiento sin cargos automáticos. Validar permisos y contadores desde REST y MCP. | P |
| E2E-40 | Alta el 31 de enero, renovación el último día de febrero y vuelta al 31 de marzo. Verificar límites en el instante de corte, ampliaciones a mitad de ciclo, redondeo, reducción diferida y cuotas sin acumulación. | P |
| E2E-41 | Dos espacios reparten USD 10 una sola vez. Probar altas simultáneas con presupuesto limitado, reserva mixta, fallo, incertidumbre, renovación, pausa, reactivación y saldo comprado intacto al cambiar de ciclo. Verificar REST y MCP. | P |

**Criterio de MVP:** E2E-01 a E2E-41 superados en su alcance, las tres redes en `available` en `live`, métricas MET-01 a MET-08 medidas durante al menos 14 días *(propuesta)* con objetivos cumplidos o desviaciones aceptadas por el founder.

**Criterio de piloto:** escenarios [P] superados, al menos una red en `live`, métricas instrumentadas.

## 18. Decisiones registradas

D-01 a D-13 son decisiones rutinarias del refinamiento, propuestas explícitas que el founder puede revertir. D-14 y D-15 (revisadas) y D-16 a D-26 son decisiones del founder del 2026-10-21. D-27 aplica su instrucción de conservar Fastify si el anuncio no justifica cambiar.

| ID | Decisión | Motivo |
|---|---|---|
| D-01 | Bootstrap por comando de operador; sin registro público en el MVP | El operador verifica al titular y registra revisores para la confirmación humana del piloto |
| D-02 | Conexión de cuentas por enlace de un solo uso creado por API | Permite a agentes y automatizaciones iniciar el OAuth humano sin dashboard |
| D-03 | `test` usa un gateway simulado con comportamientos deterministas; nunca redes reales | Las redes no ofrecen sandboxes comparables; aísla datos y efectos |
| D-04 | Scopes y restricción por cuenta desde el piloto | Los agentes necesitan permiso mínimo; añadirlo después rompería keys emitidas |
| D-05 | Selección por red solo vía cuenta default explícita y visible; la primera cuenta conectada de cada red en cada marca es default | Evita selección silenciosa sin obligar a pasar ids en el caso de una sola cuenta |
| D-06 | Validación atómica de todos los targets; ningún recorte ni normalización | Predecible para agentes; cumple "no alterar contenido" |
| D-07 | Publication (destino lógico) separada de PublicationAttempt (cada ejecución) | Historia de reintentos y diagnóstico sin reescribir estado |
| D-08 | Usar OAuth de AT Protocol para Bluesky | [P4](references/P4.md) verificó el flujo real sin custodiar contraseñas. [P5](references/P5.md) verificó la imagen y completó G-03 para el piloto local |
| D-09 | Estado `unknown` no terminal con reconciliación; retry desde `unknown` solo con reconocimiento explícito y nunca por MCP en el MVP | Un agente no debe poder convertir una ambigüedad en duplicado |
| D-10 | Cancelación gana solo antes del claim | Una transición atómica simple; tras el claim, el resultado lo decide el intento |
| D-11 | PostgreSQL como cola y reloj; sin broker externo en el MVP | Simplicidad operativa del monolito; una sola fuente de verdad |
| D-12 | Webhooks con firma HMAC y outbox transaccional; feed `GET /v1/events` | At-least-once real y recuperación sin soporte manual |
| D-13 | MCP sobre Streamable HTTP con API key en header; OAuth de MCP y stdio en futuro | Mismo modelo de auth que REST; lo demás depende de clientes no verificados |
| D-14 | Media por carga binaria o multipart, URL HTTPS pública con protección SSRF y referencia `mediaId`. Sustituye la propuesta anterior de solo carga directa | 2post sirve a agentes personales y plataformas, que generan o alojan imágenes de formas distintas |
| D-15 | LinkedIn: solo perfiles personales en el MVP; `accountType` (`personal`/`organization`) modelado desde el inicio | Las páginas exigen permisos adicionales; modelarlo ya evita migrar identidades al habilitarlas (ACC-10, ACC-11) |
| D-16 | Social SDK (`@opencoredev/social-sdk`) desde el MVP, solo con adapters directos y detrás de `SocialGateway` | Conserva el control de las integraciones y de los costos de terceros |
| D-17 | 2post es agnóstico al agente. Muse y Grokbot no bloquean el MVP; se valida con un cliente MCP remoto conocido y la compatibilidad de cada agente se documenta aparte | Son agentes personales; el contrato MCP no depende de uno concreto |
| D-18 | Ventana de tolerancia de 15 min para programadas: `late` como atributo, `missed` como estado terminal; `missedSchedulePolicy` en el futuro | Publicar mucho más tarde de lo previsto puede ser peor que no publicar; el consumidor ve el retraso |
| D-19 | Eliminar EXIF, GPS y metadatos innecesarios por defecto, recodificando una sola vez y conservando orientación y color | Privacidad; OWASP recomienda reescribir imágenes para eliminar contenido innecesario del archivo original |
| D-20 | X con pago por consumo: en hosted paga la cuenta de desarrollador de 2post con presupuesto, cuotas y topes; en self-hosted, el operador con sus credenciales | No hay tier mensual obligatorio y los posts con URL cuestan mucho más |
| D-21 | La misma cuenta externa puede conectarse en varios workspaces, con autorización y credenciales independientes | Productos distintos sobre 2post; la identidad externa nunca concede acceso cruzado |
| D-22 | Retención por clase de dato con los plazos del TRD, separada para Post/Publication y logs, con borrado a solicitud | El ciclo de vida del contenido no es el de los logs |
| D-23 | Producción en Railway, componentes en la misma región, sin promesa de residencia | Ensayo ya verificado y coste acorde con un piloto ([ADR 0022](adr/0022-railway-para-el-piloto.md)) |
| D-24 | Bluesky: facets de enlace generados por el adapter de Social SDK, con offsets UTF-8 | URLs clicables sin alterar el texto visible |
| D-25 | Acceso de pago desde el lanzamiento, Sandbox con 0 X live, Builder USD 9 y Pro USD 29, X con prepago separado; piloto gratuito acotado | Validar disposición a pagar sin construir una plataforma de facturación |
| D-26 | Node.js 24 LTS; aplicación NestJS CommonJS con TypeScript nodenext e importación dinámica del SDK ESM en su adapter | Compatibilidad sin convertir todo el backend a ESM |
| D-27 | Conservar platform-fastify; reevaluar platform-node tras publicación estable, compatibilidad y medición representativa | El anuncio y el benchmark de Hello world no demuestran disponibilidad ni ventaja en 2post |
| D-28 | Priorizar REST y MCP en la primera entrega y construir después el panel web | Profesionales, empresas y agencias podrán operar mediante aplicaciones y agentes desde el piloto. Las pruebas cruzadas detectarán diferencias de permisos y publicaciones duplicadas desde el primer flujo. |
| D-29 | Separar titularidad, permisos y pago. Admitir agentes con varios espacios, autonomía por marca y excepciones por cuenta desde el piloto | Una conexión permite gestionar Davion y Personal con consumo y permisos independientes. La agencia puede recibir una delegación o transferir la marca al cliente. |
| D-30 | MVP con X, Bluesky y LinkedIn personal. Primera ampliación con Instagram profesional y LinkedIn empresa | El titular prevé siete cuentas profesionales de Instagram y una página de Facebook para davosdo.dev. Los perfiles y las páginas de LinkedIn se habilitan por separado. |
| D-31 | Texto, enlaces y una imagen opcional en el MVP. Priorizar video, Reels y TikTok antes de galerías e hilos. | El primer flujo sirve a las tres redes iniciales y permite validar la publicación multicuenta antes de introducir video. |
| D-32 | Conversión o redimensionado con vista previa y aprobación explícita | La persona revisa el resultado exacto que se enviará a cada cuenta. |
| D-33 | [Modelo multired](adr/0005-publicacion-multired.md) con cuentas guardadas, herencia por campo y horarios por cuenta | Permite retomar el borrador desde otro cliente y revisar el resultado de cada destino antes de enviarlo. |
| D-34 | [Biblioteca por marca](adr/0006-biblioteca-multimedia.md), conservación explícita y copias independientes con capacidad asignada por suscripción | Permite reutilizar contenido y transferir marcas sin depender de otra biblioteca. |
| D-35 | [Experiencia MCP](adr/0007-experiencia-mcp.md) con contexto de tarea, borrador previo a enviar texto generado y selección explícita ante cobertura incompleta | El asistente evita preguntas redundantes sin asumir otra marca, modificar el contenido final o reducir el alcance por su cuenta. |
| D-36 | [Integración REST](adr/0008-integracion-rest.md) por invitación con datos simulados listos y dos recorridos desde el piloto. OpenAPI, guía, cURL, TypeScript, Postman y SDK TypeScript para completar el MVP | Permite probar la API y conectar clientes sin distribuir claves administrativas o depender del panel web. |
| D-37 | [Revisión comercial](COMMERCIAL-PLAN.md#6-revisión-de-precios-del-15-de-diciembre-de-2026) con prioridad para profesionales y pequeñas empresas. X mantiene prepago separado y coste visible antes del envío. | D-39 fija el catálogo de lanzamiento y sustituye las hipótesis de ampliación. |
| D-38 | [Planes por cuentas activas y publicaciones confirmadas por destino](COMMERCIAL-PLAN.md#unidad-de-facturación). Marcas gratuitas e ilimitadas, espacios propios con suscripción compartida, ampliaciones independientes y REST y MCP en todos los planes. | Una publicación fallida devuelve la unidad. La incertidumbre mantiene la reserva. X usa prepago separado. Sin sobrecostes automáticos. |
| D-39 | [Catálogo comercial 1.0](COMMERCIAL-PLAN.md#2-planes-desde-el-lanzamiento) con Gratis de tres cuentas, Builder y Pro, tres ampliaciones de USD 5, aniversario mensual y bono único de X en planes de pago. | Precio y publicaciones adicionales a prorrata. Plazas y almacenamiento inmediatos. Reducciones en la renovación. Validar rentabilidad en el piloto. |

## 19. Preguntas resueltas y pendientes

El founder respondió Q-01 a Q-11 el 2026-10-21.

| ID | Pregunta | Resolución | Estado |
|---|---|---|---|
| Q-01 | ¿Qué es exactamente Social SDK? | `@opencoredev/social-sdk`, solo adapters directos detrás de `SocialGateway` (D-16, GW-04) | Resuelta. Falta verificar capacidades por red (G-04) |
| Q-02 | ¿Qué son Muse y Grokbot y qué MCP soportan? | Agentes personales. 2post es agnóstico y no bloquea el MVP por ellos (D-17, MCP-13) | Resuelta. Compatibilidad aparte (G-05) |
| Q-03 | ¿Qué hacer con programadas vencidas durante una caída? | Ventana de 15 min: `late` hasta ese límite, `missed` después; `missedSchedulePolicy` futuro (D-18, EXE-11, EXE-12) | Resuelta |
| Q-04 | ¿Eliminar EXIF de las imágenes? | Sí, por defecto, conservando orientación y color (D-19, MED-08) | Resuelta |
| Q-05 | ¿Importación de imágenes por URL? | Binario/multipart, URL HTTPS pública y `mediaId` (D-14, MED-01, MED-07) | Resuelta |
| Q-06 | ¿Páginas de organización de LinkedIn en el MVP? | No; `accountType` desde el inicio y páginas después (D-15, ACC-10, ACC-11) | Resuelta |
| Q-07 | ¿Quién paga la API de X y qué tier se necesita? | Hosted usa créditos de 2post: USD 50 iniciales, topes USD 90 interno y 100 consola, Sandbox con 0 X live, X prepago en planes de pago (COST y COM) | Presupuesto y oferta inicial resueltos. Pendientes compra, configuración y verificación real de acceso, cuotas y costos auxiliares |
| Q-08 | ¿La misma cuenta social en varios workspaces? | Sí, con autorización independiente por workspace (D-21, ACC-09) | Resuelta |
| Q-09 | Retención de attempts, eventos y logs | Plazos del TRD por clase de dato, borrado a solicitud y logs sin secretos (D-22, RET) | Resuelta para el MVP. No es una revisión legal |
| Q-10 | ¿Dónde desplegar 2post? | Railway, sin promesa de residencia (D-23, DEP) | Resuelta |
| Q-11 | ¿Bluesky debe generar facets para los enlaces? | Sí, con offsets UTF-8; menciones y hashtags después (D-24, NET-03) | Resuelta |

## 20. Trazabilidad con el brief

| Tema del brief | Dónde se resuelve |
|---|---|
| Bootstrap, keys, scopes, test/live | §7.1–7.3, D-01, D-03, D-04 |
| Conexión y reconexión de cuentas | §7.4, D-02 |
| Varias cuentas por red, `POST /publish` | §7.5, PUB-03, D-05 |
| Overrides y contenido congelado | §6.2, INV-02 |
| Post frente a Publication y retries | §6.1, §9, D-07 |
| Estados originales refinados | §9.1, §9.3 |
| Idempotencia y exactly-once | §7.9, §11.1 |
| Retry 5s/30s/2m/10m, Retry-After, jitter | §11.4 |
| Cancelación | PUB-05, PUB-06, D-10 |
| Edición y reprogramación | PST-03, PUB-07 |
| Media segura, EXIF e importación por URL | §7.6, D-14, D-19 |
| Costos de X, presupuesto y self-hosted | §12.4, D-20 |
| Unidad de consumo y ampliaciones | §12.5, D-38 y D-39, E2E-38 a E2E-41 |
| Despliegue, retención y borrado | §14.4, §14.5, D-22, D-23 |
| MCP: tools, transportes, identidad, clientes | §10 |
| Webhooks firmados y protegidos | §13 |
| Rate limits, logs sin secretos | §14 |
| Métricas con denominadores y ventanas | §15 |
| Aceptación E2E y piloto | §4.2, §17 |
| Social SDK y redes sujetas a verificación | §4.3, §12 |
| Futuro pago e IA | §16 |
