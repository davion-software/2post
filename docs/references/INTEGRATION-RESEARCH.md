# Verificación inicial de integraciones

Investigación inicial del 2026-10-20 y 2026-10-21. Revisión de redes y adaptadores del 2026-12-15. Las fuentes describen capacidades de los proveedores. La [matriz de P0](P0.md) registra el cliente MCP de referencia y los adaptadores directos sobre HTTP simulado. Siguen pendientes las cuentas reales y los demás clientes MCP.

## Social SDK

El founder confirmó que Social SDK es [`@opencoredev/social-sdk`](https://github.com/opencoredev/social-sdk), de OpenCore, con [documentación oficial](https://social-sdk.dev/docs) y licencia MIT. Comprobado el 2026-10-21: la [guía de instalación](https://social-sdk.dev/docs/getting-started/installation) exige Node.js 22.12 o superior y declara un paquete ESM-only sin build CommonJS. El README lista adapters directos para Bluesky, Instagram, LinkedIn, Threads, TikTok, X y YouTube, y backends gestionados opcionales para Zernio, Post for Me, PostFast, Postiz y Buffer. El diseño aprobado para el MVP de 2post contempla solo adapters directos.

En la revisión de diciembre, el [manifiesto de la versión 0.6.0](https://registry.npmjs.org/@opencoredev/social-sdk/0.6.0) exporta `./bluesky`, `./x`, `./instagram`, `./linkedin`, `./facebook` y `./tiktok`. La [matriz de plataformas](https://social-sdk.dev/docs/platforms) incluye Facebook Pages. Es una versión candidata para P0. Verificar autenticación, formatos y resultados de cada adaptador antes de fijarla.

La [guía de publicación](https://social-sdk.dev/docs/publishing) distingue resultados por destino, incluida aceptación pendiente y resultado desconocido. El [modelo de idempotencia](https://social-sdk.dev/docs/concepts/idempotency) requiere almacenamiento durable para deduplicar llamadas y no garantiza deduplicación en APIs externas directas. Por ello, 2post conserva su propio estado e historial de intentos y debe verificar la semántica del SDK fijado antes de envolverlo.

La [guía de conexiones](https://social-sdk.dev/docs/authentication) separa identidad de la aplicación y autorización de cuentas sociales. La implementación debe verificar el almacenamiento durable de conexiones y la rotación de credenciales del paquete elegido. El mecanismo exacto de cada proveedor es una obligación del adapter, no un supuesto común del dominio.

### Post for Me como proveedor opcional

Revisión del 2026-12-15. [Post for Me](https://www.postforme.dev/) ofrece una API integrable, un [panel de gestión](https://www.postforme.dev/terms) y un [servidor MCP local](https://www.postforme.dev/resources/ai-integration-using-the-mcp-server). Su modalidad [Quickstart](https://www.postforme.dev/resources/quickstart-api-access-level) utiliza las aplicaciones del proveedor. White Label requiere configurar credenciales propias. El [paquete candidato de Social SDK](https://registry.npmjs.org/@opencoredev/social-sdk/0.6.0) exporta [`./cloud/post-for-me`](https://social-sdk.dev/docs/backends/post-for-me). Se verificó la exportación en el paquete publicado. Falta probar la integración.

La [evaluación de Post for Me](POST-FOR-ME.md) compara las dos políticas de X, los límites de enlaces y la capacidad para atender varias agencias. El uso gestionado queda pendiente de confirmar las condiciones de la suscripción y probar aislamiento, consentimiento, resultados e idempotencia. D-16 y GW-04 siguen vigentes. Priorizar Instagram profesional y LinkedIn empresa si las revisiones de las aplicaciones propias retrasan esas redes.

## Redes

El [orden de integración de 2post](../PRD.md#prioridad-de-las-integraciones) distingue el perfil y la página de LinkedIn. Los precios de X que siguen se volvieron a consultar el 2026-12-15. Para Instagram, contrastar el flujo del adaptador con Unified Login, la opción que Meta recomienda para nuevas integraciones. [Alternativas de inicio de sesión de Meta](https://developers.facebook.com/documentation/instagram-platform/overview).

- [X: Create Posts](https://docs.x.com/x-api/posts/create-post). Existe el endpoint de creación `POST /2/tweets`. Confirmar acceso vigente, permisos, cuotas y comportamiento de timeout con la aplicación y cuenta del piloto. No inferir una garantía de idempotencia externa. La [tabla de precios](https://docs.x.com/x-api/getting-started/pricing) describe pago por uso sin contratos, suscripciones ni gasto mínimo. A 2026-10-21, `Post: Create` cuesta USD 0,015 por petición y `Post: Create (with URL)`, USD 0,200. Los precios pueden cambiar: registrar la fecha al configurar la tabla de COST-01.
- Para LinkedIn se prueban por separado el perfil de miembro (`w_member_social`) y la página empresarial (`w_organization_social` y rol de página habilitado). Confirmar acceso a Community Management y comprobar pérdida de permisos del administrador. Fijar una versión de API vigente durante P0. [Posts API](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api) y [revisión de la aplicación](https://learn.microsoft.com/en-us/linkedin/marketing/community-management-app-review).
- Para Instagram, evaluar Instagram Login con `instagram_business_basic` e `instagram_business_content_publish` en cuentas profesionales Business y Creator. El primer formato será una imagen JPEG con pie de foto. El servidor debe proporcionar la imagen a Meta mediante una URL temporal accesible durante la ingestión, comprobar el contenedor y publicar una sola vez. El adaptador espera la autorización de la cuenta. Verificar el acceso para cuentas de clientes además de las propias. [Publicación de Meta](https://developers.facebook.com/documentation/instagram-platform/content-publishing) y [adaptador de Instagram](https://social-sdk.dev/docs/platforms/instagram).
- Para Facebook, la publicación automática se dirige a páginas con autorización de un administrador y los permisos de página correspondientes, incluido `pages_manage_posts`. El perfil personal queda fuera de ese flujo. [API de páginas](https://developers.facebook.com/documentation/pages-api/posts) y [retirada de la publicación en nombre del usuario](https://developers.facebook.com/docs/graph-api/changelog/non-versioned-changes/apr-24-2018).
- Para TikTok, la publicación directa pública requiere auditoría de la aplicación y un producto destinado a una audiencia amplia. El creador debe ver la cuenta, elegir la privacidad, revisar las opciones y consentir antes de subir el contenido. La autorización interna de un agente no sustituye ese paso. La prueba privada solo acredita el flujo privado. [Requisitos de Direct Post](https://developers.tiktok.com/docs/en/content-sharing-guidelines).
- [Bluesky: crear un post](https://docs.bsky.app/docs/tutorials/creating-a-post). La publicación usa registros AT Protocol. [OAuth de AT Protocol](https://atproto.com/specs/oauth) es la referencia para sesiones y autorización; no reducir una sesión a un par de tokens genéricos. Una estrategia de reconciliación por identidad de registro solo se habilita después de verificarla con el adapter concreto. La [guía del adapter Bluesky](https://social-sdk.dev/docs/platforms/bluesky) indica que crea facets de URL automáticamente, que las menciones requieren un DID resuelto con offsets en bytes UTF-8, y límites de 300 graphemes, 3.000 bytes y hasta cuatro imágenes de 2.000.000 bytes. Son valores documentales, a confirmar en G-03.

Actualizar la [matriz versionada de P0](P0.md) con red, tipo de cuenta, formato, adapter y versión, permisos, reconexión, media, resultado incierto, evidencia y fecha de comprobación. No guardar secretos ni contenido privado en esa evidencia.

### Formatos de publicación

Revisión del 2026-12-15 para la [matriz del PRD](../PRD.md#formatos-de-publicación-por-red). Se contrastaron los documentos de los proveedores con los adaptadores de la [distribución 0.6.0 de Social SDK](https://registry.npmjs.org/@opencoredev/social-sdk/-/social-sdk-0.6.0.tgz). Las cifras sirven para diseñar las pruebas. Cada formato requiere verificación con la versión fijada y una cuenta autorizada.

- **Bluesky.** Distinguir una URL marcada en el texto de una tarjeta externa. Probar imágenes con texto alternativo, enlaces y, más adelante, respuestas encadenadas y procesamiento de un video. Ver [publicaciones y enlaces](https://github.com/bluesky-social/bsky-docs/blob/main/docs/tutorials/creating-a-post.mdx) y [video](https://github.com/bluesky-social/bsky-docs/blob/main/docs/tutorials/video.mdx).
- **X.** Aplicar el [conteo ponderado de texto y enlaces](https://docs.x.com/fundamentals/counting-characters). La [API de publicación](https://docs.x.com/x-api/posts/create-post) documenta hasta 20 fotos o un video o un GIF animado. El [adaptador de X de la versión candidata](https://unpkg.com/@opencoredev/social-sdk@0.6.0/dist/platforms/x.js) rechaza más de cuatro fotos con `x.media_count`. De ahí el límite propuesto de cuatro para galerías. Comprobar también los [límites de carga](https://docs.x.com/x-api/media/introduction) y la autorización para responder antes de ofrecer hilos.
- **LinkedIn.** La [Posts API](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api) distingue texto, imagen, video y artículos con metadatos propios. Probar por separado las [publicaciones orgánicas con varias imágenes](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/multiimage-post-api) y la [carga de documentos](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/documents-api) para PDF.
- **Instagram y Facebook.** En [Instagram profesional](https://developers.facebook.com/documentation/instagram-platform/content-publishing), probar por separado foto JPEG, Reel y carrusel. En [páginas de Facebook](https://developers.facebook.com/documentation/pages-api/posts), verificar texto, enlaces y fotos antes de incorporar la [API de Reels](https://developers.facebook.com/documentation/video-api/guides/reels-publishing).
- **TikTok.** Priorizar [Direct Post para video](https://developers.tiktok.com/docs/en/content-posting-api-reference-direct-post). El [flujo de fotos](https://developers.tiktok.com/docs/en/content-posting-api-reference-photo-post) utiliza URL de origen verificadas y selección de portada. Para ambos formatos rigen los [requisitos de consentimiento del creador](https://developers.tiktok.com/docs/en/content-sharing-guidelines).

## Almacenamiento multimedia

Revisión del 2026-12-16. [C2.1](C2.1.md) selecciona Amazon S3 para el piloto en AWS. La implementación y la comprobación de permisos, recuperación y coste con tráfico real siguen pendientes.

- Aplicar [las prácticas de seguridad de S3](https://docs.aws.amazon.com/AmazonS3/latest/userguide/security-best-practices.html). Bloquear el acceso público, cifrar objetos y registros, usar TLS y credenciales temporales con permisos mínimos por proceso y entorno. Para integraciones entre servicios, acotar las políticas por cuenta y recurso de origen cuando proceda.
- Una [URL prefirmada](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html) puede reutilizarse hasta su vencimiento. Tratarla como un secreto. Generarla al preparar el envío solo si la red necesita leer el objeto. No devolverla en eventos, registros ni respuestas idempotentes.
- La [carga por partes](https://docs.aws.amazon.com/AmazonS3/latest/userguide/mpuoverview.html) permite reintentar partes del video. Las partes almacenadas generan costes hasta completar o abortar la carga. Añadir una [regla de limpieza de cargas incompletas](https://docs.aws.amazon.com/AmazonS3/latest/userguide/mpu-abort-incomplete-mpu-lifecycle-config.html) como respaldo del recolector. Esa regla no borra objetos completos abandonados.
- Medir bytes almacenados, solicitudes y transferencia de salida con las [tarifas de S3](https://aws.amazon.com/s3/pricing/). Medir también la preparación de imágenes y la futura conversión de video. Una imagen enviada a varias redes puede generar varias lecturas y transferencias aunque ocupe espacio una sola vez.

## Contratos REST para integradores

Referencias revisadas el 2026-12-15 para el diseño. La [especificación OpenAPI 3.1.1](https://spec.openapis.org/oas/v3.1.1.html) es la base propuesta para describir operaciones, esquemas y ejemplos. La prueba inicial generó el contrato desde [Zod](https://zod.dev/json-schema) para las rutas de salud y ejecutó un cliente de [Hey API](https://heyapi.dev/openapi-ts/get-started) contra el servicio compilado. La cobertura de producto queda pendiente.

- Para edición concurrente, aplicar [If-Match según RFC 9110](https://www.rfc-editor.org/rfc/rfc9110.html#section-13.1.1) y [428 según RFC 6585](https://www.rfc-editor.org/rfc/rfc6585.html#section-3). Distinguir la precondición HTTP de un conflicto de estado o de la versión editorial incluida en el cuerpo.
- Para webhooks, la [guía de validación de entregas de GitHub](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries) ilustra la comprobación de los bytes recibidos y la comparación de firmas en tiempo constante. El formato concreto de 2post, incluido el timestamp, se rige por [WHK-04](../PRD.md#13-webhooks-y-eventos-whk).

## MCP

La revisión publicada [2026-07-28 de Streamable HTTP](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http) cambió detalles respecto a 2025-11-25. Seleccionar revisiones por negociación y probar los clientes reales. No equiparar el nombre del transporte con interoperabilidad probada.

La [especificación de herramientas MCP](https://modelcontextprotocol.io/specification/2026-07-28/server/tools) permite adaptar el catálogo a la autorización de cada petición. Mantener orden estable y evitar que seleccionar una marca en una llamada cambie el menú de otra. Verificar en P0 el listado paginado, los esquemas, `structuredContent` y los errores de ejecución mediante `isError`. Distinguir los controles de consentimiento del cliente de la decisión humana autenticada en 2post. Una prueba de protocolo por sí sola no valida la interpretación de una orden en lenguaje natural.

La [especificación de autorización](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization) define un recurso HTTP protegido mediante OAuth y credenciales de entorno para stdio. El PRD elige MCP remoto con API key estática para clientes con headers configurables. Un cliente que exige discovery y OAuth remoto necesita una entrega adicional; un bridge stdio también es una posibilidad futura. Estas alternativas no están implementadas. Los tokens de redes sociales nunca son credenciales del cliente MCP ni se pasan desde este al proveedor.

Muse y Grokbot son agentes personales. 2post es agnóstico al agente y no bloquea el MVP por ellos; sus builds, transportes y autorización se prueban y documentan por separado.

## Runtime y jobs

[NestJS soporta Fastify mediante un adapter](https://docs.nestjs.com/techniques/performance). Se conserva como base de 2post. La [prueba de ambos adaptadores](../adr/0010-consolidacion-tecnica.md) del 2026-12-15 usa NestJS 12.6.3 y el [SDK TypeScript oficial de MCP](https://github.com/modelcontextprotocol/typescript-sdk). El adaptador Node ya está publicado y la prueba local funciona también en Fastify. La revisión [2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning) comunica metadatos por solicitud. El ensayo excluye el modo heredado.

### Node.js y módulos

La [tabla oficial de releases de Node.js](https://nodejs.org/en/about/previous-releases), consultada el 2026-10-21, clasifica Node.js 24 como LTS. Es el runtime elegido para 2post, por encima del mínimo del SDK. El entorno de desarrollo fija 24.24.0.

La [referencia de módulos de TypeScript](https://www.typescriptlang.org/docs/handbook/modules/reference.html#node16-node18-node20-nodenext) documenta que nodenext puede emitir CommonJS conservando import() nativo. En cambio, module=commonjs transforma import() en require(). La [nota de TypeScript 5.3](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-5-3.html#stable-support-resolution-mode-in-import-types) documenta resolution-mode para imports de tipos. Estas fuentes respaldan la estrategia de interoperabilidad del TRD; no sustituyen el spike de Nest y Social SDK. El diseño conserva Nest CommonJS y usa un provider asíncrono para cargar el SDK ESM únicamente en su adapter.


[pg-boss](https://pgboss.io/) 12.41.0 pasó la [prueba de commit y rollback](../../test/integration/queue.test.ts) con Drizzle y PostgreSQL 17.12. La seguridad contra publicaciones duplicadas pertenece al estado de dominio y a su protocolo de envío, aunque el sistema de jobs entregue otra vez.

[PostgreSQL: SELECT](https://www.postgresql.org/docs/18/sql-select.html) documenta `FOR UPDATE SKIP LOCKED`, útil para reclamar trabajo. No se mantienen transacciones abiertas mientras responde una API social. Los leases internos no pueden impedir por sí solos una escritura externa de un worker que ya obtuvo autorización para enviar.

## Pendientes que bloquean una promesa pública

1. Probar con la versión fijada de Social SDK las capacidades efectivas de cada red.
2. Obtener y verificar acceso de publicación de cada red con cuentas de prueba controladas.
3. Probar texto, una imagen, reconexión y diagnóstico de outcomes inciertos por adapter.
4. Ejecutar la compra y los topes de X aprobados y verificar consumo real, incluidos media y polling. La [oferta inicial](../COMMERCIAL-PLAN.md) ya fija presupuesto y publicaciones gratuitas.
5. Documentar aparte la compatibilidad de Muse, Grokbot y otros agentes personales; no bloquea el MVP.
6. Elegir proveedor de identidad si se habilita MCP remoto con OAuth y onboarding público.
