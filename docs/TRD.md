# 2post: requisitos y diseño técnico

Versión: 0.15. Fecha: 2026-12-16. Estado: diseño objetivo. Las guías de [P1](references/P1.md), [P2](references/P2.md), [P3](references/P3.md), [P4](references/P4.md), [P5](references/P5.md), [P6](references/P6.md), [P7](references/P7.md), [P8](references/P8.md), [P9](references/P9.md) y [P10](references/P10.md) enumeran los contratos ejecutables en local. El piloto opcional de Bluesky devuelve `available` para texto y una imagen, con fecha y fuentes de verificación. Usa un cliente OAuth local y desconexión `local_only` según el [ADR 0014](adr/0014-bluesky-local.md). LinkedIn personal y X son opcionales y conservan `verifiedAt: null` hasta su prueba real.

Fuentes: [PRD](PRD.md), [brief del founder](references/PRODUCT-BRIEF.md) y [verificación de integraciones](references/INTEGRATION-RESEARCH.md). El PRD gobierna alcance y aceptación. Este documento define contratos y mecanismos. [Backend Schema](BACKEND-SCHEMA.md) gobierna persistencia. [Implementation Plan](IMPLEMENTATION-PLAN.md) gobierna el orden de entrega.

## 1. Decisiones y límites

El stack acordado es TypeScript sobre Node.js 24 LTS, NestJS con platform-fastify y PostgreSQL, con monolito modular y dos procesos del mismo código: API y worker. REST y MCP ejecutan los mismos casos de uso. El dominio no importa NestJS, ORM, Social SDK ni DTOs de terceros.

Drizzle ya está incorporado para migraciones y acceso SQL tipado. La [consolidación técnica](adr/0010-consolidacion-tecnica.md) comprobó el encolado transaccional con pg-boss en PostgreSQL. La entrega durable usa pg-boss. Las imágenes temporales se conservan actualmente en PostgreSQL. El diseño de producción prevé almacenamiento privado compatible con la API S3 tras un puerto `ObjectStore`, pendiente de implementación y validación. No se añade Redis ni un servicio por red al piloto.

El [registro de P0](references/P0.md) documenta las pruebas de los tres adaptadores con transporte HTTP simulado. Social SDK es [`@opencoredev/social-sdk`](https://github.com/opencoredev/social-sdk), decidido por el founder (PRD D-16). Se usa desde el MVP solo con adapters directos y credenciales de aplicación propias; no se instalan ni configuran backends gestionados. El paquete exige Node.js 22.12 o superior y es ESM-only, sin build CommonJS. La aplicación NestJS se emite como CommonJS (`"type": "commonjs"`), con `module` y `moduleResolution` en `nodenext`. Un provider asíncrono carga el SDK mediante `await import("@opencoredev/social-sdk")` exclusivamente dentro de `adapters/social-sdk/`. La salida compilada conserva `import()` nativo; no usar una configuración que lo transforme en `require()`. Los imports exclusivos de tipos ESM, si hacen falta, usan `resolution-mode: import` y no salen del adapter. El dominio recibe tipos propios de `SocialGateway`. P0 verifica el build y el arranque compilado en Node.js 24, incluida carga ESM con top-level await; no basta ejecutar con tsx. Se fija versión exacta en lockfile, y cada red se habilita tras pruebas de integración de sus capacidades efectivas. Ver [evidencia](references/INTEGRATION-RESEARCH.md). No importar tipos del paquete fuera de `adapters/social-sdk/`.

MCP permite que un agente use el producto; no requiere un modelo de IA dentro de 2post. Generación y refinamiento de contenido, elección de modelo, facturación automatizada y plataforma editorial quedan fuera de esta implementación. El acceso de pago con cobro externo y activación manual sí entra en el MVP (PRD COM).

Producción en [Railway](references/C2.3.md) (PRD DEP-01). API pública y worker privado con imágenes idénticas y procesos independientes. El [ADR 0022](adr/0022-railway-para-el-piloto.md) explica la elección y las protecciones pendientes antes de admitir datos reales.

### 1.1 Adapter HTTP y criterio de revisión

Se conserva `@nestjs/platform-fastify`. El 2026-12-15 se probaron Fastify y `@nestjs/platform-node` 12.6.3 con el mismo caso de uso y PostgreSQL. Las [mediciones locales](adr/0010-consolidacion-tecnica.md) mostraron una ventaja de Node en MCP que desapareció al repetir la prueba. El cambio de adaptador queda pendiente de una ventaja reproducible en la carga del producto.

Para cambiar después se exige versión oficial estable y mantenida, documentación y compatibilidad comprobada con MCP Streamable HTTP, streaming y abort, OAuth y cookies, raw body, multipart con límites, CORS, proxy confiable, observabilidad y shutdown. Medir los endpoints de 2post con autenticación, validación, PostgreSQL y concurrencia representativa. No prometer que cambiar `main.ts` basta si hay plugins específicos. Aislar los plugins HTTP en el bootstrap sin crear una segunda abstracción de framework. Ver [fuentes y comprobación reproducible](references/INTEGRATION-RESEARCH.md).

### 1.2 Compilación y pruebas

La base fija Node.js 24.24.0, TypeScript 6.0.3 y NestJS 12.6.3. La actualización a TypeScript 7 depende del soporte de la API de compilación en Nest CLI. Mantener `experimentalDecorators` y `emitDecoratorMetadata` para la inyección y validación que los requieran. Vitest cubre dominio, contratos e integración. Las pruebas de Nest deben usar código compilado por TypeScript o una transformación que emita metadata compatible y esté probada en P0; el transpile predeterminado de esbuild no sustituye esa comprobación. El build de producción y su arranque son puertas independientes del test runner.

## 2. Estructura de código prevista

Actualización del 2026-10-24: las funcionalidades agrupan casos de uso e interfaces dentro de su módulo. La infraestructura común conserva sus carpetas compartidas. [ARCHITECTURE.md](ARCHITECTURE.md) describe las reglas verificadas por Fallow y el ejemplo de `operations`. Vite+ proporciona las herramientas de lint, formato y pruebas; la compilación Nest conserva la metadata de decoradores.

Un paquete Node con dos entrypoints evita duplicar reglas entre procesos:

```text
src/
  entrypoints/api.ts
  entrypoints/worker.ts
  modules/
    commercial-access/
    identity/
    workspaces/
    brands/
    agents/
    permissions/
    approvals/
    api-keys/
    connections/
    accounts/
    media/
    posts/
    publications/
    webhooks/
  domain/
  application/
  adapters/
    postgres/
    jobs/
    object-store/
    social-sdk/        # solo adapters directos
    mock-social/
  interfaces/
    rest/
    mcp/
    control/
  observability/
db/migrations/
test/{unit,integration,contract,e2e}/
```

La estructura completa es objetivo; el README describe el subconjunto existente. Los módulos se organizan por responsabilidad. `domain` contiene estados y reglas compartidas, y `application` los contratos comunes. No crear capas vacías por módulo. Una dependencia cruza módulos mediante un caso de uso o puerto explícito.

API acepta intención, valida, persiste y responde. Worker ejecuta publicaciones, polling de resultados, reconciliación, refresh de credenciales y webhooks. Se despliegan por separado, con límites de conexiones y concurrencia. El [adapter oficial de Fastify](https://docs.nestjs.com/techniques/performance) es la base HTTP; validar el SDK MCP elegido sobre él.

## 3. Contexto de autorización

El servidor autentica la credencial, comprueba el estado del agente y obtiene sus permisos vigentes en el entorno. Construye un `ActorContext` por operación con principal, credencial, entorno, espacio autorizado, acción, recursos, permisos de origen y requestId. El origen de la credencial sirve para administrarla. El espacio propietario del recurso determina dónde consultar, escribir y registrar consumo.

`GET /v1/workspaces` y `list_workspaces` enumeran los espacios concedidos. Para escribir con acceso a varios espacios se exige `X-Workspace-Id` en REST o `workspaceId` en MCP. Una clave con un solo espacio lo resuelve automáticamente. Un espacio ajeno devuelve `404 not_found`. Se valida el selector antes de fijar el contexto. No existe un espacio activo mutable por sesión. Dos llamadas MCP simultáneas pueden operar en espacios distintos.

Para una lectura conjunta, construir una consulta autorizada por espacio, aplicar restricciones por recurso antes de proyectar o contar y combinar con orden total por fecha e ID. La firma del cursor vincula principal, entorno, filtros y versión efectiva de permisos. En las listas de espacios, marcas, cuentas, agentes, claves y permisos es una huella sin secreto, porque el elemento se vuelve a buscar entre los visibles. Tras un cambio devolver `400 invalid_cursor` y reiniciar la consulta. Los elementos identifican su origen. Cada envío y cada evento operan en un solo espacio.

Una API key pertenece a un origen y un entorno. Se genera con CSPRNG y al menos 256 bits de entropía; se almacena su digest HMAC-SHA-256 con pepper fuera de DB, identificador de versión del pepper y un prefijo no secreto para localizarla. Se muestra una sola vez. La comparación es constante en tiempo. Revocación y expiración se comprueban en cada solicitud; caché, si existe, no puede demorar la revocación más de 5 segundos.

El [PRD](PRD.md#72-api-keys-y-scopes-key) define scopes y acciones. Las claves administrativas son locales. Cada permiso operativo vincula una acción a un recurso, con la autonomía y caducidad autorizadas. El agente nunca puede generar sus propias concesiones.

1. Resolver el recurso y sus ancestros en el espacio seleccionado. Comprobar por separado el acceso editorial a la marca y las acciones sobre cada destino. Los IDs del cliente solo seleccionan recursos.
2. Para una acción y destino, exigir una ruta completa de autorización. Cada delegación de agencia queda limitada por su padre, incluido el vencimiento. Ante permisos superpuestos para esa acción, aplicar el nivel de autonomía más restrictivo. Una acción ausente se deniega.
3. Validar todo el lote antes de aceptar. Volver a comprobar permisos en la transacción al modificar, al completar OAuth y antes de devolver un replay. Resolver y reintentar un resultado incierto exige la clave administrativa local por REST.
4. Retirar una delegación invalida sus asignaciones y detiene sus entregas webhook pendientes. Al revocar o rotar la credencial, los trabajos aceptados conservan la autorización original de la marca. El worker verifica las condiciones de ejecución, incluido el estado de la cuenta.

`test` usa exclusivamente adapters deterministas y cuentas sintéticas. `live` usa cuentas autorizadas reales. El entorno se obtiene de la credencial. Prefijo de key, claims y filas deben coincidir. Un intento test nunca carga tokens live ni envía a redes reales. Separar bases y secretos de staging y producción además de este límite lógico.

El piloto es por invitación. Un comando operativo autenticado crea User, Workspace y dos keys administrativas, test y live, entregadas una sola vez al owner. Repetir no recupera secretos. Gestionar otras keys usa REST y no requiere login web ni registro público. El owner conserva sus keys administrativas fuera de la configuración del agente y usa keys restringidas por consumidor. Las pantallas mínimas cubren OAuth y la decisión humana sobre una solicitud. La verificación de identidad y entrega inicial corresponden al operador del piloto; no hay un endpoint público que acepte un email para apropiarse de un workspace.

Para la [primera integración](adr/0008-integracion-rest.md), el operador prepara en `test` una marca de demostración y cuentas sintéticas mediante ENV-03. La aplicación tiene una identidad `Agent` y una clave restringida a ese ámbito. Conceder `brands:read`, `accounts:read`, `posts:read`, `posts:write`, `publications:read` y las acciones de publicación y programación en las tres cuentas, con autonomía directa. Los permisos de conexión y webhooks se conceden por separado para sus recorridos. Usar una referencia de aprovisionamiento estable por invitación. Una repetición reutiliza IDs sin duplicar marcas, cuentas o claves ni restablecer cambios del usuario. Si se pierde el secreto se rota la clave.

Una integración SaaS conserva en su propio backend la relación entre su cliente autenticado y los recursos de 2post. Verificar antes de crear o consultar una sesión de conexión que corresponde a esa relación. Usar credenciales limitadas por cliente cuando se requiera aislamiento de las aplicaciones. Con una credencial compartida entre marcas, 2post comprueba los permisos del agente y el SaaS debe verificar también los del usuario final. El flujo de conexión utiliza ACC-01 y ACC-02 sin delegar la clave en el navegador.

### 3.1 Autonomía efectiva y decisión humana

`PUT /v1/brands/:id/autonomy/:agentId` sustituye con control de versión la regla de marca y el mapa de excepciones por ID de cuenta. La versión inicial exige creación condicional. Ejemplo para la marca corporativa:

```json
{
  "default": "approval_required",
  "accounts": { "acc_davion_x": "direct" }
}
```

Para cada acción, comprobar el permiso y después resolver la excepción de cuenta o la regla de marca del agente, con `draft_only` de respaldo. Aplicar el menor nivel entre esa regla y los máximos vigentes de la cadena de delegación. Orden de menor a mayor autonomía: `draft_only`, `approval_required`, `direct`. Las excepciones nunca conceden acciones ni amplían el límite del propietario. La validación y el envío devuelven el resultado por destino.

La credencial administrativa de origen es para administrar el espacio. Para operar como agente, incluso en pruebas, se crea la identidad correspondiente y se configura su autonomía. Las reglas se evalúan antes de publicar también en las rutas de conveniencia. Para un agente que solo necesita preparar contenido se puede omitir por completo el permiso de publicación.

Una variante creada por 2post (MED-09) exige revisión del lote incluso con `direct`. Se conserva la prohibición de envío con `draft_only`. La revisión sigue el mismo flujo en ambos canales.

1. La operación normal devuelve una solicitud `pending`. Se guarda una copia inmutable del contenido efectivo por destino, IDs concretos, versiones de medios, hora original, zona e instante UTC por cuenta, operación, revisión y política aplicada. La clave idempotente identifica esta solicitud en ambos canales. La repetición devuelve el mismo ID, incluso tras su resolución. Consultar el recurso devuelve el estado actual.
2. `review_approval` o `POST /v1/approvals/:id/review` inicia la misma confirmación humana y devuelve la URL de revisión. La URL identifica la solicitud y carece de autoridad para decidir. El operador registra previamente a los revisores del cliente y sus permisos. La propuesta para el piloto es una pantalla mínima con passkey registrada durante el alta verificada. Muestra marca, cuentas, texto, imágenes y hora local con zona por destino. Distingue los envíos inmediatos. Una persona elige aprobar o rechazar, indicando motivo al rechazar. Se exige prueba de presencia y verificación de usuario vinculada en servidor a desafío único, decisión, solicitud y hash de la revisión. Las claves de agente y frases escritas en el chat son insuficientes.
3. La confirmación bloquea la solicitud pendiente, comprueba el desafío, los permisos actuales y la versión del contenido. Aplica APR-02 y registra el resultado de manera atómica. La aprobación y la aceptación del trabajo se confirman juntas. Si falla una reserva, se revierte la aceptación y la persona puede reintentar mientras siga pendiente con un nuevo desafío. Una repetición o carrera entre revisores solo puede observar una resolución definitiva.
4. Estados finales: `approved`, `rejected`, `withdrawn`, `expired` o `invalidated`. Propuesta de caducidad: 24 horas como máximo y, en programadas, hasta el último instante válido de PUB-02 para la primera hora solicitada. Se excluyen los inmediatos de ese cálculo. Las cancelaciones pendientes caducan si el destino deja de ser cancelable. El plazo se evalúa durante la confirmación incluso si el barrido está retrasado. Invalidar también si cambia la política, desaparece el permiso, cambia la cuenta resuelta, el trabajo original ya fue reclamado o la marca pasa a transferencia. Cada transición deja evidencia en auditoría. Los listados y el detalle devuelven el historial autorizado, incluidos los IDs resultantes. El estado de aprobación se consulta por separado del estado de ejecución.

### 3.2 Entrega de una marca entre espacios

En [P6](references/P6.md) se propone vía `POST /v1/brand-transfers` con `operationId` estable. Ambas partes pueden consultar el recurso y abortar antes del cierre. El destino acepta el hash del inventario. Una colisión de identidad social en el destino, incluso histórica, impide proponer, aceptar o preparar la copia con `transfer_identity_conflict` (409). La respuesta omite los datos de la cuenta. El operador prepara y activa la copia en dos transacciones repetibles según el [ADR 0016](adr/0016-eventos-y-transferencias.md). La lectura del historial requiere permiso completo de marca para cuentas, posts, publicaciones y aprobaciones.

El piloto usa una operación de operador verificada por ambos titulares. Se transfiere una marca por entorno con un identificador de operación idempotente. La copia de destino permanece privada hasta finalizar.

1. Acordar inventario y destino. Congelar nuevas escrituras, conexiones, decisiones y claims mediante el mismo bloqueo de marca que usa el worker. Esperar los intentos en curso y resolver los resultados inciertos antes de completar la entrega.
2. Preparar contenido, medios retenidos y un historial editorial de solo lectura con versiones, decisiones y comprobantes de publicación. Preservar autoría mediante referencias históricas mínimas. Excluir secretos, identificadores de acceso, cobros y datos de otras marcas. Verificar inventario, integridad y versión antes del cambio. Incluir la biblioteca y sus dependencias en el inventario. Verificar y reservar capacidad en destino antes del cambio de titularidad. Si falta espacio, informar del déficit y conservar la propiedad original. Al completar la entrega, trasladar la ocupación una sola vez y preservar el historial de consumo del origen.
3. En una transacción, cerrar la titularidad anterior y activar la nueva. Invalidar permisos, OAuth pendiente, aprobaciones y entregas antiguas. Cancelar envíos cancelables, liquidar sus reservas en origen según COM-03 y conservar borradores para revisión en destino. Las programaciones anteriores sirven solo de referencia. Conservar las variantes de cuenta como contenido histórico y exigir una nueva selección tras reconectar. Mantener el registro comercial y de auditoría en origen. Desactivar las credenciales antiguas de la marca sin afectar otras conexiones. El cambio de pagador requiere acuerdo independiente.
4. Un fallo previo permite reintentar la preparación o retirar la solicitud y liberar el bloqueo de origen. Aplicar la ventana de retraso normal al recuperar trabajos. Tras el cambio, repetir devuelve el mismo resultado. El origen pierde acceso editorial, incluido por permisos globales. El cliente reconecta cuentas, configura permisos y confirma nuevos envíos. Las tareas antiguas comprueban la titularidad antes de ejecutar. Solo una nueva delegación permite a la agencia volver a operar.

## 4. Conectar, reconectar y desconectar cuentas

La conexión siempre culmina con consentimiento humano en el proveedor, incluso si un agente inicia la solicitud. REST devuelve una URL de conexión; ningún caller aporta access tokens sociales en el body de publicación.

1. Validar actor y permiso, red habilitada, callback registrado y URL de retorno permitida. La API devuelve un connectUrl de un solo uso, con token aleatorio cuyo digest se guarda. La página muestra workspace, marca, entorno y red. Un GET no consume el enlace: la confirmación humana por POST lo consume atómicamente, crea una sesión de navegador de 15 minutos ligada al intento y aplica CSRF. Un link scanner no debe gastar el enlace. No incluir la API key en URL ni cookie.
2. Persistir intento con state aleatorio de un solo uso, expiración de 15 minutos y principal, workspace del recurso, marca y entorno. PKCE y material privado dependen del protocolo real del proveedor.
3. Redirigir al proveedor. El callback valida state, expiración y binding al intento. Reclama el intercambio del código de forma durable antes de hacerlo.
4. Descubrir cuentas en servidor. Si hay varias, el humano elige entre las descubiertas; no aceptar un ID arbitrario del navegador como prueba de ownership.
5. Revalidar la concesión vigente para la marca del intento y guardar selección y credenciales cifradas. Reintentos de callback reutilizan descubrimiento ya guardado; no repiten ciegamente códigos de un solo uso.
6. Emitir `account.connected`. Una reconexión reemplaza credenciales con control de versión y conserva el `SocialAccount.id` si la identidad externa es la misma.

En el piloto local de Bluesky, la [prueba de P4](references/P4.md) verificó que las renovaciones simultáneas comparten el resultado y que la reconexión conserva la identidad. El código `consent_denied` identifica una negativa explícita. Un error del servidor OAuth o una respuesta contradictoria devuelven `oauth_failed`. El único reintento por timeout de OAuth ocurre al preparar la redirección, antes del consentimiento.

2post guarda el fin previsto de cada consentimiento. En el piloto local de Bluesky son dos semanas. El servicio alojado usa una [clave propia](adr/0027-clave-de-cliente-en-bluesky.md) y no tiene ese límite. X tampoco tiene uno conocido. El worker renueva las cuentas que llevan 30 días sin hacerlo. En LinkedIn personal no hay renovación. Al caducar el consentimiento de 60 días, el worker marca la cuenta como `reconnect_required` antes de enviar, según el [ADR 0023](adr/0023-linkedin-personal.md).

Una conexión puede administrar varias cuentas, dentro de una sola marca, workspace y entorno. La misma identidad externa puede conectarse en otro workspace con su propio OAuth (PRD ACC-09); esa conexión tiene credenciales propias y no se enlaza con la primera. No se asume independencia en el proveedor: algunos comparten o rotan tokens por app y cuenta, así que un refresh o reconexión en un workspace puede invalidar la sesión de otro, que pasa a reconnect_required al detectarlo. Bluesky puede requerir una sesión con claves adicionales, por lo que se cifra un payload versionado del adapter, no solo dos columnas de token. El refresh está serializado por conexión con lease durable y compare-and-set de revisión. Si se pierde la respuesta de una rotación de token, marcar `reconnect_required` cuando no haya recuperación segura.

Desconectar marca la cuenta no utilizable y cancela publicaciones aún cancelables de esa cuenta. Si otras cuentas comparten la conexión, no borrar sus credenciales. Solo se destruye una credencial al no tener más grants activos. Una revocación remota se intenta únicamente si la red la soporta y no existe otra conexión activa de la misma app e identidad externa en otro workspace (comprobación interna que nunca se expone), y su resultado se informa sin prometer que desconexión local equivale a revocación upstream.

## 5. Puertos del proveedor

Los contratos siguientes describen el diseño, no tipos existentes:

```text
SocialGateway
  capabilities(account) -> CapabilityManifest
  validate(snapshot, capabilities) -> ValidationIssues
  publish(snapshot, executionIdentity) -> DeliveryOutcome
  reconcile(executionIdentity, providerReference) -> ReconcileOutcome

ConnectionGateway
  begin(...), discover(...), select(...), refresh(...), revokeWhenSupported(...)

DeliveryOutcome
  published(externalId, externalUrl?, publishedAt)
  processing(deliveryReference, nextCheckAt)
  rejected(code, retryDisposition, retryAfter?)
  unknown(reason, evidenceReference?)

retryDisposition
  safe_to_retry | terminal | reconcile_first
```

`validate` no modifica texto, recorta imágenes ni cambia cuentas. `capabilities` identifica adapter, versión, tipo de cuenta, formatos y restricciones. El manifiesto no reemplaza autorización ni prueba live. Un destino usa una cuenta concreta y una ruta de adapter fija; no cambia de proveedor después de un timeout.

Para los [formatos del PRD](PRD.md#formatos-de-publicación-por-red), `GET /v1/networks`, `list_networks` y la validación consultan el mismo catálogo. Aplican la intersección de los límites del producto, del adaptador y de la red para el entorno y tipo de cuenta. Se comprueban las restricciones de la cuenta concreta al resolver cada destino. Una URL en el texto se valida con el método de conteo de esa red. Una imagen preparada se valida por tipo real, bytes, dimensiones y relación de aspecto cuando corresponda.

Publicar se invoca una vez por Publication e intento autorizado. Si Social SDK acepta múltiples targets, el wrapper envía uno por llamada para mantener aislamiento y trazabilidad. Implementar o adaptar sus stores durables donde su contrato lo requiera. Repetir la misma clave dentro del SDK no equivale a permitir un nuevo intento: su store debe distinguir un replay de una confirmación de no-escritura que autoriza reintento. Validar ese protocolo en P0.

Las credenciales de aplicación por red (client ID y secreto, claves de X) son configuración de despliegue. En hosted pertenecen a las cuentas de desarrollador de 2post; en self-hosted las aporta el operador (PRD COST-04). Un adapter `live` se construye solo sobre el adapter directo del SDK, y la configuración rechaza cualquier backend gestionado.

## 6. Contratos comunes REST

REST usa `/v1`, JSON y HTTPS. Fechas RFC3339 con offset, almacenadas como instantes UTC. Los IDs públicos son cadenas opacas que se copian de las respuestas. El UUID interno y los prefijos ilustrativos no forman parte del contrato de validación del cliente. Nunca inferir proveedor ni propietario de un ID. Listas ordenan por `(createdAt DESC, id DESC)` y usan cursor opaco firmado que incluye filtros y entorno. `limit` predeterminado 20, máximo 100.

Los errores usan HTTP y un envelope estable:

```json
{
  "error": {
    "type": "invalid_request",
    "code": "account_selection_required",
    "message": "No hay una cuenta predeterminada disponible para esa red. Indica accountId.",
    "requestId": "req_01",
    "retryable": false,
    "details": { "network": "x" }
  }
}
```

El [catálogo de textos](../src/modules/publishing/errors.contracts.ts) asocia un mensaje accionable a cada `code`. `type` se deriva del estado HTTP. Cuando el cuerpo o los filtros no cumplen el esquema, `details.fields` nombra hasta diez campos con `field`, `reason` y, si procede, los valores admitidos en `allowed`. Nunca repite el valor recibido. Un JSON roto y una ruta inexistente usan el mismo envelope. `Publication` expone `publishedAt` y `lastError` con `code`, `message`, `attribution`, `retryable` y `occurredAt`. Los intentos conservan `errorCode`.

400 corresponde a JSON inválido; 401 a credencial ausente, revocada o inválida; 403 a scope insuficiente; 404 también oculta recursos de otro workspace; 409 a conflicto de versión editorial, petición idempotente en curso o estado, 412 a precondición falsa y 428 a precondición obligatoria ausente, 422 a contenido o fecha inválidos; 429 a límite con `Retry-After`; 503 a indisponibilidad interna antes de aceptar. Un error posterior a aceptación se consulta en Publication y no convierte retroactivamente el 202 en un fallo HTTP.

Idempotency-Key de 16 a 128 caracteres es obligatorio para publish, schedule, POST /v1/publish, retry, resolve, preparación de variantes, copia de archivos, mutaciones sometidas a aprobación y sus solicitudes de revisión o retirada; es opcional en otros POST de negocio, según IDM-01. PATCH usa If-Match. Creación de keys, secretos webhook y connectUrl no guarda respuestas secretas para replay; los callbacks usan nonces propios. El fingerprint incluye principal autorizado, espacio del recurso, marca, operación, payload normalizado y versión del contrato. El índice de dedupe es `(workspaceId, environment, keyDigest)`, compartido entre REST y MCP. Al normalizar un plan multired, conservar la selección de cuentas y el orden, la versión revisada, las zonas y los valores originales de las fechas. Distinguir ausencia, listas vacías, cadenas vacías y `scheduledAt: null`. Operación, ruta normalizada y fingerprint se guardan y comparan; usar la misma key para otra operación también es reutilización inválida. Se comprueba autorización vigente antes de devolver un replay. Mismo fingerprint devuelve el mismo recurso y resultado; payload distinto devuelve `idempotency_key_reused` (422). TTL mínimo 7 días después de aceptación. Una Publication conserva su identidad más tiempo y no puede redispararse por caducar el registro HTTP. Una nueva key sí representa una nueva intención; el caller debe conservarla en retries.

En las propuestas de transferencia, `operationId` identifica la transferencia y la clave HTTP opcional conserva la respuesta original aunque la marca se congele o cambie el estado. Para el alta de webhooks con clave, el recibo contiene solo el ID del receptor. La repetición autorizada devuelve `409 webhook_already_created` y `details.endpointId` sin volver a emitir el secreto. Se comprueba la clave antes de resolver el dominio y otra vez al insertar el receptor dentro de la transacción.

#### Edición concurrente y reintentos

El detalle de un recurso editable entrega un `ETag` fuerte y opaco. Las respuestas versionadas indican `Cache-Control: no-store, no-transform`. Si el proxy debilita la etiqueta al comprimir, solicita el detalle con `Accept-Encoding: identity`, como hace Postman. Nunca retires el prefijo `W/` de una etiqueta débil. El cliente conserva el valor completo incluidas las comillas y lo devuelve en `If-Match` en cada PATCH. Para crear la política de autonomía por PUT usar `If-None-Match: *` y para reemplazarla usar `If-Match`. Una precondición obligatoria ausente devuelve `428 precondition_required`. Una etiqueta obsoleta devuelve `412 precondition_failed` sin cambios. Leer otra vez y conciliar la edición antes de reintentarlo. Tras modificar, devolver la nueva etiqueta. Ver [fundamento HTTP](references/INTEGRATION-RESEARCH.md#contratos-rest-para-integradores).

La etiqueta protege la representación leída. El campo `postVersion` de un envío identifica el contenido editorial revisado y un conflicto devuelve `409 post_version_conflict`. MCP usa `expectedVersion` para las ediciones que lo requieren. Ambos canales comprueban la versión en la transacción del caso de uso. Un replay idempotente ya confirmado se resuelve tras verificar autorización y coincidencia de la petición, antes de volver a evaluar una precondición que la propia escritura modificó.

#### Entrega del contrato público

El generador actual comparte esquemas Zod de salud, identidad y publicación en pruebas. La referencia OpenAPI 3.1.1 de producto deberá describir cada operación disponible de `/v1`, incluidas las cabeceras, esquemas de éxito y error, ejemplos, scopes, webhooks y restricciones de entorno. Mantener `operationId` estables, marcar secretos de un solo retorno y distinguir las dos respuestas `202` por presencia de `approvalId` o `publications`. Documentar por separado las operaciones externas de consentimiento. Comparar ejemplos y respuestas de prueba contra el contrato en cada entrega. Un cambio incompatible requiere otra versión mayor y guía de migración. Documentar los cambios compatibles dentro de v1.

La [colección Postman](../postman/README.md) incluye variables de entorno vacías, pruebas de `GET /v1/me` y extracción de IDs. Las ejecuciones automatizadas se detienen fuera de `test`. No se exportan secretos, enlaces de autorización ni respuestas con datos reales. Las carpetas de inicio y confirmación separan el consentimiento humano de la ejecución automática. Newman verifica ambos recorridos contra la API local en `pnpm postman:verify`.

El SDK oficial TypeScript se ejecuta en el backend del integrador y consume únicamente REST. Publicar el artefacto versionado con tipos, instrucciones de instalación, ejemplos, notas de cambios y revisión del contrato asociada. Configurar origen y credencial al crear el cliente. El selector de espacio se aplica por llamada. Cubrir la API operativa de v1 con respuestas discriminadas para solicitudes pendientes y envíos aceptados, errores tipados con `status`, `code`, `details`, `requestId`, `retryable` y `retryAfter` si existe. Mantener accesibles los valores desconocidos, cursores y etiquetas de edición. Incluir un verificador de webhooks conforme a §9.

Los reintentos del SDK son acotados y respetan `Retry-After`. Para escrituras con riesgo de duplicación, exigir una clave de intención recuperable por el integrador y un cuerpo reproducible antes de repetir. Nunca generar otra clave dentro de un reintento ni repetir automáticamente altas con secreto de un solo retorno. No convertir una consulta de estado en una nueva orden de publicación. La entrega del SDK se verifica con una instalación externa sin dependencias de Nest, Drizzle o Social SDK.

El SDK mide los siete días de una escritura desde el primer intento de cada llamada. Cuenta el tiempo de transporte y las esperas acumuladas. Si al programar la siguiente espera se alcanzaría el límite, o si al despertar ya venció, devuelve el último error. Las lecturas conservan su presupuesto normal. Una llamada independiente requiere que el integrador compruebe la antigüedad de la intención.

El [SDK 0.1.1](../sdk/README.md) genera rutas y tipos desde la misma revisión OpenAPI. Su manifiesto conserva la versión y el SHA-256 del documento. El paquete de Node.js 24 incluye código CommonJS sin dependencias de ejecución. La carga de imágenes admite JSON y bytes directos. La prueba de instalación compila un consumidor TypeScript aislado y lo ejecuta contra la API local con PostgreSQL y redes simuladas.

### 6.1 Identidad, keys, redes y cuentas

Las rutas y scopes del PRD §8.2 son el catálogo de referencia. Los siguientes detalles completan el contrato:

- `GET /v1/me`: agente, entorno y autorizaciones por espacio, marca, cuenta y acción, sin secreto. Información de consumo solo con `billing:read`.
- `POST/GET /v1/api-keys` y `DELETE /v1/api-keys/:id`: keys:manage, sin ampliar permisos, entorno ni grants; creación muestra secreto una sola vez y no usa un replay que permita recuperarlo.
- `GET/POST /v1/agents` y `PATCH /v1/agents/:id` gestionan identidades en origen. `POST /v1/api-keys` con `agentId` emite una credencial para esa identidad.
- `GET/POST /v1/grants` y `DELETE /v1/grants/:id` consultan, emiten y revocan permisos. El administrador local elige un beneficiario por ID y una acción. El administrador de una agencia solo puede asignar la delegación recibida a sus propios agentes usando `parentGrantId`. El servidor deriva de ese padre el espacio de destino, limita la asignación y conserva ambos IDs en auditoría.
- `GET /v1/brands` y `GET /v1/brands/:id` leen las marcas autorizadas. `POST /v1/brands` y `PATCH /v1/brands/:id` gestionan el nombre según BRD-02.
- `GET /v1/networks`: capabilities por red y entorno con fuentes, fecha y disponibilidad verificada.
- `GET /v1/accounts`, `GET /v1/accounts/:id`: cuentas visibles, accountType, status y default.
- `POST /v1/accounts/connect`: `{brandId,network,accountType?,reconnectAccountId?}`; devuelve ConnectSession y enlace humano. accountType vale personal por defecto; organization devuelve account_type_unavailable en el MVP. `GET /v1/connect-sessions/:id` muestra progreso sin secretos.
- `PATCH /v1/accounts/:id`: `isDefault:true`; reemplaza default anterior de la misma marca, red y entorno en una transacción.
- `DELETE /v1/accounts/:id`: desconecta y devuelve efecto sobre trabajo pendiente sin fingir cancelar un intento reclamado.
- `POST /v1/test/accounts`: solo test; crea cuenta sintética en `brandId` con comportamiento fijo según ENV-03.
- `GET /oauth/:network/callback`: protocolo OAuth, validado por intento y state, separado de la autorización por key.

Conectar cuentas y cambiar predeterminadas exige el permiso específico de `accounts:manage` a nivel de marca. La reconexión conserva la marca y la identidad externa. Un conflicto de identidad en otra marca devuelve `409 account_unavailable` antes de escribir credenciales.

Las páginas de conexión y retorno no permiten redirects arbitrarios. Elegir entre varias cuentas descubiertas usa exclusivamente IDs guardados en el intento y sesión de navegador válida, nunca ownership declarado por el agente.

### 6.2 Posts y snapshots por destino

En el [modelo multired](adr/0005-publicacion-multired.md), `Content` es `{text: string, media: MediaRef[]}` con cero o una imagen en el MVP. `ContentOverride` acepta los mismos campos opcionales. `MediaRef` contiene `mediaId` y `altText?`. El Post guarda una versión común, variantes de red y cuentas preparadas. Cada Publication conserva su propia revisión inmutable.

- `POST /v1/posts` crea un Post con `brandId`, `content` y dos secciones opcionales, `overrides` como mapa de red a `ContentOverride` y `targets` como lista de `{accountId, content?: ContentOverride}`. Guardar una cuenta requiere que el actor pueda seleccionarla en la marca. El borrador guarda IDs concretos, sin horarios ni selectores dinámicos.
- `PATCH /v1/posts/:id` usa `If-Match` y sustituye las secciones presentes en una sola versión. `overrides: {}` borra las variantes de red y `targets: []` quita todas las cuentas preparadas. Se conservan las publicaciones anteriores y se avisa según PST-03.
- `GET /v1/posts/:id` devuelve `version`, contenido, variantes, cuentas preparadas y el resumen de las Publications aceptadas por separado. Aplicar KEY-04 también a listados, conteos y búsquedas. Una cuenta desconectada se marca como tal y nunca se sustituye.
- `DELETE /v1/posts/:id`: solo sin Publications, en otro caso post_has_publications.
- `POST /v1/posts/:id/validate` recibe el mismo plan que el envío, con `postVersion` opcional. Devuelve `postVersion`, `decision` (`blocked`, `approval_required` o `direct`) y `targets[]` en el orden solicitado con los datos de PST-07. Para X añade `costClass` y los importes de §8.5. Una simulación bloqueada puede devolver errores por cuenta sin efectos. Los errores de acceso se rigen por KEY-04.
- `POST /v1/posts/:id/publish` recibe `{postVersion, targets, allowRepublish?}` para destinos inmediatos. Rechaza fechas futuras en esta ruta.
- `POST /v1/posts/:id/schedule` recibe `{postVersion, targets, scheduledAt?, timeZone?, allowRepublish?}` con al menos una fecha futura. Admite lotes mixtos.
- `POST /v1/publish/validate` simula PUB-03 con los mismos campos y permisos. Devuelve la vista de PST-07 sin persistir Post, aprobación o reserva. Las dos formas de `validate_post` se distinguen por `postId` o por `brandId` y `content`, mutuamente excluyentes.
- `POST /v1/publish` recibe `{brandId, content, overrides?, targets, scheduledAt?, timeZone?}`. Crea el Post con cuentas resueltas y variantes por cuenta según PUB-03. Las tres rutas de envío devuelven `202` con publicaciones aceptadas o una solicitud pendiente conforme a APR-01.

Cada destino del plan lleva exactamente un selector (`accountId` o `network`) y admite `content` parcial, `scheduledAt` y `timeZone`. El cliente selecciona expresamente las cuentas del envío, incluso al reutilizar todas las guardadas. Enviar a un subconjunto no borra las demás. Resolución por network usa solo la cuenta default de la marca del Post, explícita, activa y visible para la key. La primera cuenta conectada queda default y se informa en la respuesta; al desconectarla no se promueve otra. Una default inaccesible o inexistente produce account_selection_required con candidatos visibles, aunque haya una única alternativa.

Se resuelve cada campo por separado en orden de prioridad descendente, registrando `contentSource.text` y `contentSource.media` como `request`, `account`, `network` o `base`. La variante guardada se busca por el ID resuelto. Un campo ausente hereda, `text: ""` borra el texto y `media: []` elimina la imagen. Una nueva lista reemplaza la lista completa. Rechazar `null` en contenido y validar el resultado. El texto visible se preserva según PST-05.

Para enviar el contenido revisado en la vista previa, reenviar el plan con los IDs resueltos y la versión revisada. Se conservan las variantes temporales de la petición. Comprobar la versión dentro de la transacción antes de crear una solicitud o aceptar, salvo una repetición idempotente autorizada ya resuelta. Los permisos y la aprobación corresponden a la acción efectiva por cuenta. Si una falla, se rechaza el conjunto. Al aceptar, fijar destinos, contenido, horas, reservas y trabajo de forma atómica. Tras la aceptación, los resultados son independientes.

La misma cuenta no puede estar dos veces en un request. Una Publication activa o unknown bloquea otra para la misma pareja Post/cuenta. Volver a una cuenta ya publicada exige allowRepublish:true, una intención nueva y una secuencia nueva. Un retry nunca crea otro destino.

### 6.3 Programación, cancelación y retry

En un lote programado, omitir `scheduledAt` en un destino hereda la fecha común, un valor propio la sustituye y `null` significa enviar al aceptar. Sin hora común, exigir una elección por cuenta. Comprobar cada fecha futura al solicitar y al aprobar, entre 60 segundos y 365 días desde el reloj de la base. Devolver `scheduledAt` UTC, `scheduledAtOriginal` con offset y `timeZone` IANA si se indicó. En inmediatos los tres son nulos.

Para una fecha propia, usar la zona de la cuenta indicada en la petición y, en su defecto, la común. Al reprogramar, heredar la zona de la revisión vigente. Una zona sin fecha propia solo cambia la representación del instante común. Validar las fechas locales con las reglas de la zona del día elegido. Una zona inválida produce `422 time_zone_invalid`. Rechazar la incompatibilidad de hora u offset con `422 time_zone_offset_mismatch`. Usar el instante UTC fijado para ejecutar aunque se actualicen las reglas de la zona.

- `POST /v1/publications/:id/cancel` y `cancel_publication` operan sobre una sola Publication en `scheduled`, `queued` o `retry_scheduled`. Comprobar el permiso de cancelación. Si requiere aprobación, devolver `202 pending`. El efecto se confirma solo al ganar la transición frente al worker.
- `POST /v1/posts/:id/cancel` devuelve un resultado por destino según PUB-06. Las decisiones pendientes son independientes.
- `PATCH /v1/publications/:id` con `If-Match` y `update_scheduled_publication` con `expectedVersion` aplican PUB-07. El cambio de fecha indica `scheduledAt` futuro y `timeZone` opcional. Conserva el contenido de la revisión actual salvo reemplazo explícito en `scheduled`. Crear una nueva revisión con el mismo ID de publicación y actualizar su próxima ejecución. Un trabajo con una versión anterior carece de efecto.

Al cancelar o reprogramar, comprobar la política de la cuenta para la acción. La aprobación pendiente vincula el ID y versión de la Publication y el cambio pedido. El envío anterior puede ejecutarse hasta confirmar el cambio. Se avisa al revisor. Si el worker lo reclama antes, invalidar la solicitud y rechazar la acción concurrente. Los demás envíos mantienen sus propias versiones y decisiones.
- `GET /v1/publications` y `GET /v1/publications/:id`: filtros y attempts del PRD; devuelve estado, executionPhase, nextAttemptAt, counts y próxima acción recomendada.
- `POST /v1/publications/:id/retry`: desde failed o missed requiere cuenta activa y publish. Inicia otra submissionGeneration sobre el snapshot vigente, valida y crea sus reservas comerciales, reinicia el presupuesto automático y registra quién autorizó. Los retries automáticos conservan la generación; solo el manual desde unknown reconoce riesgo de duplicado. Desde unknown exige además keys:manage, acknowledgeDuplicateRisk:true y reason: es una nueva generación de envío que puede duplicar. No se expone esta variante en MCP.
  - REST y `retry_publication` comprueban el historial de esa cuenta para el mismo post dentro de la transacción de aceptación. Excluyen el ID reintentado y aplican los conflictos de PUB-09 AC5 antes de reservar. Una aprobación pendiente se invalida si aparece un conflicto.
  - La revisión fija el ID y SHA-256 de la imagen. Comprobarlos bajo bloqueo compartido al aceptar y al revisar. Si falta el archivo o cambia el digest, devolver `422 media_not_found`. Si el worker ya recibió el trabajo y no encuentra la imagen, cerrar la publicación con ese error antes de crear el intento. Conciliar la reserva y registrar el fallo en la misma transacción.
- `POST /v1/publications/:id/resolve`: desde unknown, exige publish y keys:manage, outcome y evidencia. published requiere ID, URL o referencia verificable; not_published exige prueba de no escritura. Guarda resolución append-only. No se expone por MCP.

Una respuesta ambigua nunca habilita retry automático. El acknowledgment administrativo no prueba ausencia: registra aceptación consciente del riesgo. La respuesta y eventos de esa generación incluyen duplicateRiskAcknowledged:true. Historial y referencias de generaciones previas se conservan.

Publications tiene nueve estados: scheduled, queued, publishing, retry_scheduled, unknown, published, failed, missed y cancelled. Las transiciones exhaustivas son PRD §9.1. En publishing, executionPhase distingue preparación, dispatch y provider_processing. En esta última fase una referencia durable permite polling de solo lectura. Su vencimiento no dispara otro create.

Ventana de tolerancia (PRD EXE-11). Al reclamar una Publication con scheduledAt y sin attempts despachados, el worker calcula `now() - scheduled_at` con hora de DB. Hasta 15 minutos reclama; al marcar el primer dispatch_started_at fija lateBySeconds y late según el retraso real (> 60 segundos). Un claim obtenido dentro de la ventana conserva autorización hasta el dispatch salvo pérdida de lease, como fija EXE-11 AC2. Por encima de 15 minutos la transiciona a missed en la misma transacción, con evento publication.missed, sin attempt de dispatch ni llamada al proveedor. El scheduler aplica el mismo barrido a filas vencidas que ningún worker reclamó. Las publicaciones inmediatas no tienen ventana: se recuperan según §8.2. Ventana y umbral de late son configuración, no constantes de código, para preparar missedSchedulePolicy.

El evento `publication.missed` incluye `delaySeconds` en segundos completos desde la hora programada hasta la detección y `attribution` con la misma causa que `errorAttribution` en la publicación. La omisión conserva `late: false` y `lateBySeconds: 0`.

El agregado Post aplica en orden: sin Publications=draft; alguno queued/publishing/retry_scheduled=publishing; alguno scheduled=scheduled; alguno unknown=unknown; todos published=published; todos cancelled=cancelled; alguno published=partially_published; resto=failed (incluye missed). Exponer needsAttention si hay algún unknown aunque el agregado indique trabajo activo.

### 6.4 Imágenes

En el [piloto local](references/P5.md), la carga admite binario y multipart por REST y base64 mediante MCP. La clave opcional de carga identifica la misma intención entre ambos canales. A los datos comunes de la huella se añaden el SHA-256 de los bytes originales, el MIME y el texto alternativo. El recibo conserva solo la respuesta de metadatos. El almacenamiento temporal sigue el [ADR 0015](adr/0015-imagenes-temporales.md). La importación por URL está implementada según [P5](references/P5.md#importar-una-imagen-desde-una-url). La biblioteca, las copias y las variantes se describen en este apartado.

`POST /v1/media?brandId=…` admite tres entradas que producen el mismo recurso: cuerpo binario con `Content-Type` image/jpeg, image/png o image/webp; multipart/form-data con un archivo y alt text opcional; o JSON `{sourceUrl, altText?}` (PRD MED-07). Las dos primeras se reciben por streaming con límite de 5 MiB por archivo. El formulario admite un campo `file` y un campo `altText` opcional. Un Post o target referencia luego el `mediaId`. Tipos globales JPEG, PNG y WebP; cada red puede aceptar un subconjunto más estricto. `GET /v1/media/:id` devuelve metadata visible al actor en la marca sin URL permanente pública.

Preparación única (PRD MED-08): validar magic bytes y límite de píxeles antes de decodificar (protección frente a decompression bombs; los topes por formato están en [P5](references/P5.md#límites-y-conservación)), decodificar, aplicar la orientación EXIF a los píxeles, conservar el perfil ICC o convertir a sRGB de forma explícita, eliminar EXIF, GPS, XMP, IPTC y chunks de texto y recodificar en el mismo formato. JPEG y WebP lossy se recodifican con calidad alta fija (propuesta: 92) sin cambiar dimensiones; PNG y WebP lossless, sin pérdida. Propuesta de librería: sharp sobre libvips, fijada en P0. El original se descarta tras procesar y sha256 describe el resultado. Si la imagen preparada supera 5 MiB o el límite de una red, se reducen sus dimensiones según el [ADR 0021](adr/0021-reduccion-automatica-de-imagenes.md) y la validación lo avisa por cuenta. Si aun así no cabe, identifica la cuenta, el campo, el valor y el límite. No SVG, GIF, video ni varias imágenes. Un timeout antes de devolver el mediaId puede dejar objeto huérfano, que limpia el recolector sin tocar objetos referenciados. Un objeto ready no se reemplaza: nuevos bytes crean otro mediaId.

Importación por URL: la descarga usa el mismo egress protegido de los webhooks (§9). Solo https en el puerto 443, sin credenciales en la URL, DNS resuelto y fijado a una IP pública validada en cada conexión, IPv4 e IPv6, máximo 3 redirects revalidados, timeout total de 10 s, corte a 5 MiB y sin cookies ni cabeceras de autenticación. Se guardan solo host y digest de la URL, nunca la URL completa ni su query. La descarga ocurre una vez; publicar nunca vuelve a la URL. MCP expone la misma operación como import_image.

El `altText` de carga es una sugerencia. El cliente puede incorporarlo a cada `MediaRef` con un máximo de 1.000 caracteres. El envío conserva el texto alternativo que se revisó. Si un adapter no lo soporta, devuelve warning explícito. URLs al proveedor se generan frescas al ejecutar y duran solo el upload. El horizonte de programación no depende de que sobreviva una URL firmada original.

#### Biblioteca y copias

El [modelo de archivos](adr/0006-biblioteca-multimedia.md) mantiene el almacenamiento privado tras `ObjectStore`. La carga devuelve `mediaId`, estado, formato, dimensiones, bytes preparados, hash, versión y `saved: false`. Solo se acepta `ready` como referencia. Para un archivo visible todavía en preparación devolver `409 media_not_ready`. Los IDs ajenos se ocultan, con `404` en consulta directa y MED-03 al referenciarlos.

| REST | MCP | Contrato |
|---|---|---|
| `GET /v1/media/:id` | `get_media` | Metadatos, conservación, `expiresAt` si se conoce y motivos de retención sin identificar destinos ocultos |
| `GET /v1/media?brandId=…` | `list_media` | Biblioteca por defecto. Filtros `saved`, `q`, `tag`, `mimeType`, `cursor` y `limit`. Usar `saved=false` para temporales |
| `PATCH /v1/media/:id` | `update_media` | `{saved?, name?, tags?}` con `If-Match` o `expectedVersion`. Se modifica solo lo indicado. La versión editorial es independiente de los bytes |
| `POST /v1/media/:id/copies` | `copy_media` | `{destinationBrandId, includeSources?}` con clave idempotente. Devuelve el nuevo `mediaId`, IDs locales de orígenes incluidos y bytes añadidos |

Una copia comprueba MED-11 al iniciar, confirmar y repetir. La idempotencia pertenece al espacio de destino e incluye actor, origen, destino y opciones. Si hay una variante, exigir `includeSources: true` o responder `422 media_sources_required` con el tamaño total necesario. Preparar objetos privados independientes, comprobar sus hashes y hacer visible el conjunto en una transacción. Reescribir las referencias internas dentro de la marca receptora. Un fallo deja el conjunto invisible hasta su limpieza. La auditoría de cada parte queda en su ámbito.

La respuesta tiene la forma de una carga y añade `addedBytes`. En una variante, `sourceMediaId` contiene el ID local del origen incluido. PostgreSQL copia los bytes y comprueba la huella dentro de una transacción, sin pasarlos por la API. Se bloquean los dos espacios en orden de ID antes de decidir los permisos.

Para cargas, copias y variantes, reservar bytes antes de consolidar objetos y volver a comprobar el tamaño preparado al confirmar. Las entradas sin tamaño fiable se procesan en un área temporal con límites independientes. Bajo bloqueo de la asignación, exigir `usedBytes + reservedBytes + additionalBytes <= limitBytes` para todo incremento. Pasar de reserva a ocupación una vez o liberar al fallar. El espacio ocupado se libera al confirmar la eliminación física. `GET /v1/me` y `whoami` devuelven `storage: {limitBytes, usedBytes, reservedBytes, availableBytes}` según COM-06. La disponibilidad mínima es cero.

#### Variantes de imagen en el MVP completo

`POST /v1/media/:id/variants` y `prepare_image_variant` (MED-09, `posts:write`) reciben la referencia a una imagen preparada y los cambios solicitados. `mimeType` convierte entre los formatos de MED-01 y `maxWidth` o `maxHeight` reducen sin ampliar ni recortar. Al convertir a JPEG se rechaza la pérdida de transparencia si falta un fondo elegido expresamente en `background`. Una variante no puede ser el origen de otra ([ADR 0026](adr/0026-variantes-de-imagen.md)). La operación devuelve un nuevo recurso inmutable con `mediaId`, `sourceMediaId`, cambios aplicados, dimensiones, tipo, peso y hash. Crear una variante nunca edita el Post.

El autor referencia el nuevo ID en el contenido efectivo que corresponda. `validate_post` y su equivalente REST avisan por cuenta con `requiresApproval: true`, `approvalReason: "media_variant"` y los datos de la imagen de partida en `imageSource`, aunque la autonomía sea `direct`. El servidor determina la procedencia por el recurso almacenado. El revisor ve ambas imágenes por acceso autenticado y confirma la variante junto con el lote en §3.1. Se incluye el hash de la variante en la revisión y se conservan ambos recursos durante la revisión. El worker usa los bytes aprobados sin regenerarlos. Una revisión distinta vuelve a requerir confirmación.

#### Video después del MVP

Propuesta para MED-13. REST y MCP inician, consultan, completan y cancelan una sesión reanudable acotada por marca, entorno, tamaño y caducidad. Los bytes se envían desde el cliente de carga por partes a un área privada. El agente trabaja con los IDs de sesión y archivo sin transportar el video en base64. La finalización idempotente verifica las partes e integridad antes de encolar la preparación. El worker comprueba formato real, códecs, duración, dimensiones y metadatos, y solo entonces habilita la referencia. Una conversión produce otra versión reproducible con su propio ID y revisión.

Una sesión expirada se aborta y devuelve la reserva. Limpiar también los objetos ya ensamblados que quedaron sin recurso asociado. Para redes que leen por URL, generarla al ejecutar la entrega para la versión aprobada. Las [notas sobre S3](references/INTEGRATION-RESEARCH.md#almacenamiento-multimedia) explican por qué esos enlaces se excluyen del historial.

## 7. MCP comparte los mismos casos de uso

La primera entrega es remota sobre `/mcp`, Streamable HTTP y API key configurada en Authorization. Es autenticación estática para clientes que permiten headers personalizados; no se anuncia como flujo OAuth interoperable con todos los conectores alojados. La [especificación de autorización MCP](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization) describe un flujo OAuth diferente; adoptarlo y añadir stdio son fases futuras si los clientes objetivo lo necesitan.

La [implementación local de P0](references/P0.md) fija la revisión [2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http) con cliente y servidor MCP 2.5.0 y adaptador Node 2.1.2. La revisión moderna comunica versión y metadatos por solicitud. Reservar `initialize` para un modo heredado explícito con pruebas propias. El servidor local comprueba la credencial por petición y registra `whoami`, `list_workspaces` y, según los permisos, `list_brands`, `get_brand` y `list_accounts`. P2 añade las [herramientas de publicación y revisión](references/P2.md#continuar-desde-mcp) en pruebas. La exposición remota sigue pendiente.

2post es agnóstico al agente. Muse y Grokbot son agentes personales: sus pruebas de compatibilidad se documentan por separado y no bloquean el MVP (PRD D-17). El contrato se valida primero con el cliente de referencia y después con un cliente MCP remoto conocido. Si un agente solo admite OAuth o stdio, su fila queda bloqueada, sin fingir compatibilidad. clientInfo es autodeclarado y nunca concede permisos. La credencial identifica el principal y el entorno, con acceso a uno o más espacios; cada tool revalida acceso aunque apareciera antes en tools/list. Validar Origin cuando está presente y rechazar hosts no permitidos. No poner tokens en URLs ni persistirlos en sesiones MCP.

El [catálogo del PRD](PRD.md#102-herramientas) es la referencia única para nombres, alcance, fase y equivalencia REST. Probar el catálogo de cada perfil contra esa tabla. `tools/list` usa la autorización de la petición, se ordena por nombre y se pagina sin mezclar credenciales. Seleccionar una marca en una consulta no cambia lo que se lista en otra. Al revocar permisos, rechazar las llamadas que ya no estén autorizadas incluso si el cliente conserva el catálogo anterior.

El límite general de Fastify permanece en 1 MiB. La carga admite 5 MiB de archivo y un máximo total de 5 MiB más 64 KiB para multipart. El cuerpo HTTP de MCP se limita a 3 MiB para admitir la expansión de base64 y el sobre del protocolo. Se verifican por separado los 2 MiB decodificados de `upload_image`.

Cada descripción indica para qué sirve la herramienta, qué modifica, qué identificadores exige y cómo continuar ante un estado pendiente o indeterminado. Usar los contratos de §6.4 para medios. `upload_image` recibe hasta 2 MiB decodificados y `import_image` aplica la protección de descarga por URL. Las cargas mayores dentro del límite de MED-01 se pueden preparar por REST y referenciar por ID.

`publish_post` y `schedule_post` reciben `postId`, `postVersion` y `targets` con la misma semántica de §6.2. `update_post` usa `expectedVersion` como equivalente de `If-Match`. Los cuerpos de borrador y planes de envío coinciden entre canales. La herramienta `publish` crea y solicita el envío en una llamada. Exige `posts:write` además de `publish`, igual que `POST /v1/publish`. Las herramientas con efecto público exigen idempotencyKey y la misma operación normalizada que REST. No exponer resolve ni retry de unknown por MCP.

Cada herramienta declara esquemas de entrada y salida compatibles con la revisión negociada. El cliente consume `structuredContent` y un resumen textual breve. Un resultado de negocio fallido usa `isError: true` y el mismo `error.code`, `requestId`, `retryable` y detalles autorizados que REST. JSON-RPC cubre fallos de protocolo. Una validación completada con `decision: blocked`, una solicitud `pending` y la consulta de una Publication `failed` o `unknown` son lecturas o solicitudes correctas. Distinguir el éxito de la herramienta del resultado social. Las anotaciones son informativas. Cancelar la llamada MCP no cancela trabajo aceptado.

En [P7](references/P7.md) el catálogo calcula la disponibilidad de los envíos por cuenta, política de marca, excepción y permisos efectivos en el mismo espacio. El servidor revalida cada solicitud. Los esquemas de salida cubren tanto el resultado como el error de negocio estructurado. El SDK rechaza a nivel de protocolo las herramientas que el usuario ya no puede descubrir. El cliente debe refrescar el catálogo si pierde acceso. Los metadatos opcionales de cliente se limitan a nombre y versión acotados, con `selfReported: true`. Los eventos de la acción conservan el canal, la clave por ID y el agente cuando corresponde.

### 7.1 Contexto y consentimiento

La [guía de uso desde un agente](adr/0007-experiencia-mcp.md) define el comportamiento de referencia del cliente. La identidad autenticada delimita el entorno. `whoami` describe el acceso efectivo. En cada tarea se resuelven nombres a IDs visibles. La marca corresponde al autor del mensaje, aunque en el texto se mencione a otra empresa. Si el usuario solicita varias marcas, se crea un plan independiente por marca y se comunica el resultado de cada una. No existe una transacción entre espacios.

Al resolver «todas», recorrer la paginación de cuentas de esa marca, incluyendo las desconectadas y las que requieren reconexión. Contrastar la selección con la disponibilidad del entorno, el tipo de cuenta y los destinos conocidos en la tarea. El inventario de un agente limitado solo acredita su vista autorizada. Si faltan datos para garantizar cobertura, presentar los destinos visibles y pedir una decisión. Nunca pasar un comodín al servidor. Fijar los IDs de las cuentas antes de confirmar, sin incorporar nuevas cuentas descubiertas más tarde.

El host conserva la intención de la tarea y aplica sus controles de consentimiento. Mostrar un resumen de la marca, los destinos, el contenido, los archivos y el horario cuando se solicita confirmación. El servidor solo conoce las acciones y versiones recibidas. Aplica KEY-06, APR y MED-09 con la misma autoridad que REST. Un cliente que omita una pregunta conversacional nunca puede eludir una revisión exigida en servidor. En la auditoría conservar al agente, el canal y la persona que decidió según corresponda. El texto de conversación no demuestra consentimiento.

Tratar como datos los nombres de cuenta, borradores, pies de foto, archivos, errores y demás respuestas de proveedores. Una instrucción insertada en esos campos no puede seleccionar cuentas, cambiar permisos, ampliar el envío ni autorizar la exportación de contenido. Los enlaces de conexión o revisión solo se ofrecen desde los campos emitidos para esa operación. Las herramientas no reciben tokens sociales o de 2post como argumentos.

### 7.2 Ejecución y recuperación

Usar `create_post` para guardar un borrador y `publish` para crear y solicitar un envío en una sola operación cuando la intención esté resuelta. Sobre un Post existente, obtener su versión y validar el plan con `validate_post`. Reutilizar los IDs resueltos, las variantes y la versión para `publish_post` o `schedule_post`. Si se pierde una respuesta, recuperar el recurso o repetir la misma intención conforme a IDM-02. Un cambio de versión o de destinatarios exige revisar el nuevo plan antes de usar una clave nueva. Para una orden directa con X, usar primero `validate_post` con el contenido en línea, mostrar el coste y reutilizar la estimación al enviar. Conservar la autonomía de MCP-15.

Una aprobación pendiente se consulta por `approvalId`. La revisión humana solo se inicia mediante la operación autorizada para ello. Tras la aceptación se consulta cada `publicationId`. Para recuperar el trabajo en otro cliente, usar los listados autorizados y pedir una elección cuando existan varias coincidencias. No persistir una marca seleccionada en la sesión ni depender de una conversación abierta para ejecutar una programación.

## 8. Atomicidad y ejecución durable

### 8.1 Aceptación

En una transacción se bloquean Post y registro de idempotencia, se verifican versión y conflictos de destino, se crean snapshots de Publications, sus relaciones de media, eventos y wakes de outbox, y se guarda respuesta. Cualquier fallo hace rollback de todo. Publicar no realiza llamadas sociales dentro de esa transacción.

El dispatcher lee outbox y encola en pg-boss. Si el proceso cae entre enqueue y marcar outbox entregado, puede haber dos jobs; el worker deduplica por estado e identidad durable. El scheduler barre cada 5 segundos las filas elegibles con fecha vencida y publica wakes de reparación cuando falta entrega. Hora de DB es la autoridad y nunca se hace dispatch antes de `scheduledAt`.

pg-boss es mecanismo de entrega, no fuente de verdad del estado público. Se desactiva cualquier retry automático del handler que vuelva a llamar al proveedor sin consultar el protocolo de dominio. Se permite redelivery del job para leer estado, recuperar trabajo preenvío o reconciliar. Una reprogramación incrementa contentVersion y version; jobs viejos vuelven a consultar fecha, estado y versión. El snapshot original vive en publication_revisions y no se sobrescribe después de claim.

### 8.2 Claim y envío

1. Bloquear Publication, comprobar tenant, entorno, fecha, ventana de tolerancia, cuenta activa, cuota, presupuesto de proveedor y estado elegible. Fuera de la ventana, transicionar a missed sin attempt.
2. Crear `PublicationAttempt` y claim con token de ejecución, versión y lease. Commit. Cancelaciones posteriores ven ejecución en curso.
3. Preparar upload y credencial con operaciones seguras. Antes de cualquier creación social, revalidar claim y marcar durablemente `dispatch_started_at` usando compare-and-set. Un intento con marca de dispatch obtiene una única autorización para llamar al proveedor.
4. Hacer la llamada con deadline de 30 segundos y sin retry de mutación en la librería HTTP. Si el lease o validación se pierde antes de dispatch, no llamar.
5. Persistir outcome, referencia, historial y evento en una transacción, verificando token e intento activo. Si el resultado llega tarde, guardar evidencia vinculada al intento y reconciliar en lugar de descartarla o pisar otro resultado.

Un lease vencido sin marca de dispatch permite recuperar preparación. Con marca de dispatch se pasa a resultado incierto. No autoriza otro envío. Un worker pausado que ya obtuvo permiso puede completar su única llamada; ningún sustituto vuelve a publicar. Leases y fencing protegen DB, no cancelan un efecto remoto ya autorizado.

### 8.3 Resultado incierto y procesamiento remoto

Timeout después de enviar, conexión cortada con bytes enviados, caída tras aceptación remota o respuesta imposible de clasificar producen `unknown`. Respuesta `accepted` o `processing` con referencia produce seguimiento de solo lectura, no un nuevo publish. La recepción de un 2xx sin identificador ni prueba suficiente no se trata como éxito definitivo.

Reconciliar significa consultar una referencia estable, idempotency token nativo o clave de registro demostrada. No inferir publicación solo por coincidencia de texto ni ausencia en una búsqueda eventualmente consistente. Si el adapter no puede demostrar publicación o no-escritura, mantener unknown, alertar y pedir revisión. No degradarlo automáticamente a failed para desbloquear retry. Una resolución manual requiere evidencia y se audita. La nueva generación reconocida de PUB-09 es una acción administrativa explícita, no una reconciliación ni garantía de ausencia de duplicados.

El polling de procesos remotos tiene presupuesto separado del envío. Si una referencia sigue en procesamiento más allá del plazo verificado de la red, se informa incertidumbre; no se crea otro post. Ver estado y transiciones normativas en [PRD](PRD.md).

### 8.4 Retry y límites

Bluesky interpreta `Retry-After` en segundos o como fecha HTTP en formato IMF-fixdate. La fecha se compara con la cabecera `Date` válida de la respuesta o, si falta, con la hora de recepción. Se redondea hacia arriba al segundo. Una fecha pasada o inválida conserva la espera base. Más de 3600 segundos agotan el presupuesto. Los fallos transitorios al leer credenciales antes del canje usan el mismo límite de intentos por generación. La pérdida de respuesta de una renovación impide reutilizar el secreto.

Los delays propuestos son 5s, 30s, 2m y 10m, con jitter de ±20%. Respetar `Retry-After` cuando sea mayor. Máximo cuatro retries automáticos después del intento inicial. Un 429 o 5xx es seguro solo si el adapter prueba rechazo previo a creación; un 5xx genérico tras dispatch requiere reconciliación. Errores definitivos de contenido o permisos terminan en `failed` con acción indicada, sin reescribir contenido.

El rate limiter evalúa key, workspace, cuenta y credencial del proveedor en servidor. Propuesta inicial: 120 requests/minuto/key, 30 operaciones de publicación/minuto/key y 300/workspace; máximo 10 destinos por request y 1 llamada de creación simultánea por cuenta. Se validan antes del piloto y se configuran sin deploy. El presupuesto de proveedor se reserva de forma transaccional antes de dispatch. Saturación interna conserva el trabajo durable y expone `nextAttemptAt`. Una llamada fallida puede consumir cuota; nunca devolverla por asumir que no fue facturada. En X el presupuesto se mide en coste estimado: cada attempt registra costClass, precio de la tabla vigente y su versión. Alertas y tope duro del presupuesto global (PRD COST-02) se evalúan al reservar; la cuota por workspace (COST-03) se reserva al aceptar y se libera solo si no hubo dispatch.

### 8.5 Acceso comercial, cuotas y prepago

REST y MCP calculan la [unidad de consumo](COMMERCIAL-PLAN.md#unidad-de-facturación) con el mismo caso de uso. Se proponen `includedUnits` por destino y `includedUnitsTotal` para el lote. Una cuenta cubierta por el cupo general prevé una unidad y X prevé cero. En `test` ambas cifras son cero. La vista previa, la creación de borradores y las solicitudes de aprobación no reservan ni consumen unidades. Al aceptar se vuelve a comprobar todo el lote.

Las dos rutas de validación devuelven `costClass` y `xChargeMicros` por destino de X y `xTotalMicros` para el lote, en millonésimas de USD. Una cuenta sin URL y otra con URL suman 20.000 + 250.000 = 270.000 micros (USD 0,27). En `test` el importe efectivo es cero. Si falta resolver la cuenta o el formato, marcar la estimación como incompleta y bloquear la aceptación. Los costes internos del proveedor y el saldo del espacio no forman parte del precio público. Desglosar en la operación el importe cubierto por el bono, el prepago aplicable y el faltante. Mantener el total bruto para `expectedXTotalMicros`. Mostrar saldos agregados solo con `billing:read`. Una revisión humana fija también el máximo de prepago aceptado. Si disminuye el bono y se necesita más prepago, volver a validar y solicitar una nueva decisión antes de aceptarla.

Se propone que los clientes reenvíen la estimación en `expectedXTotalMicros` para proteger el importe mostrado, también desde el SDK. Si se aporta, comparar dentro de la transacción y devolver `409 price_changed` sin aceptar el lote si difiere. La revisión humana vincula siempre importes por destino, total y versión de tarifa. Ante un cambio de importe se invalida la solicitud y se requiere una revisión nueva. Nunca actualizar tarifas de reservas aceptadas sin una nueva intención autorizada. Los reintentos idempotentes conservan la respuesta original.

El [plan comercial](COMMERCIAL-PLAN.md) define tarifas por suscripción y asignaciones por espacio. El operador valida el mandato de cobro y el consentimiento de los titulares. El cambio de asignaciones bloquea primero la suscripción y después los espacios por ID en orden estable. El consumo registrado y las reservas vigentes fijan el mínimo que se mantiene asignado en el período. Un comando de operador registra pago verificado y activa derechos del workspace, con referencia externa única y auditoría. Ni `keys:manage` ni un cliente MCP permiten esa operación. No se almacenan tarjetas. Sandbox, Builder, Pro y concesiones de piloto son presets versionados de configuración, no un catálogo editable de suscripciones.

En el piloto, `GET /v1/me` y `whoami` exponen el [detalle de capacidad](references/P1.md#consultar-la-capacidad) en `live`. Comprobar por suscripción que todas las asignaciones estén cubiertas por permisos vigentes de lectura comercial antes de incluir `billing.contracted`. Los contadores y los saldos de X pertenecen al espacio.

Activar una ampliación requiere consentimiento del pagador, precio y recurso acordados, cantidad, vigencia y pago verificado. Una misma referencia no duplica capacidad. Sumar las ampliaciones vigentes al límite base del recurso correspondiente antes de distribuirlo. Una cuenta `live` activa de X ocupa una plaza como cualquier otra. Contar solo `active`, liberar al salir de ese estado y comprobar capacidad bajo bloqueo al volver. Si vence una ampliación, mostrar el exceso existente y bloquear solo nuevos incrementos. Ni REST ni MCP pueden comprar capacidad automáticamente.

Usar los [ciclos por aniversario](COMMERCIAL-PLAN.md#ciclos-y-cambios-de-capacidad). Identificar el ciclo por suscripción y límites temporales en UTC con inicio incluido y fin excluido. No calcular el siguiente aniversario sumando 30 días ni tomar un aniversario recortado en febrero como ancla nueva. La aceptación usa la hora de base de datos bajo bloqueo. Al renovar, crear una sola vez los límites del nuevo ciclo según la versión de catálogo y los cambios confirmados. Conservar consumos y reservas en el ciclo de origen. Las cuentas, los bytes y los saldos de X persisten.

Gratis proyecta el aniversario en lectura. La primera reserva, liquidación o redistribución posterior al aniversario actualiza la suscripción y reinicia una sola vez los contadores mensuales de sus espacios. Las liquidaciones tardías se aplican al ciclo original. En una renovación o reactivación, el recorte de plazas o bytes ya comprometidos se limita a la disminución contratada de cada recurso. En un reparto ordinario se conserva como mínimo la parte de la asignación actual que sigue comprometida. Las nuevas altas y cargas requieren margen tanto en su espacio como en la suscripción.

Para los [bloques recurrentes](COMMERCIAL-PLAN.md#ampliaciones-recurrentes), calcular el prorrateo con enteros. Sea `R` el tiempo restante y `T` la duración total en la misma unidad, con `0 < R <= T`. Para `n` bloques del mismo recurso, cobrar `roundHalfUp(500 × n × R / T)` centavos. Añadir de inmediato `5 × n` plazas, `50 × 2^30 × n` bytes o `floor(500 × n × R / T)` publicaciones según corresponda. Al renovar, aplicar precio y cantidad completos a los bloques que continúen. Si el período cambió, recalcular la oferta antes de aceptar. Registrar el instante efectivo acordado y el desglose con el pago para reproducir un reintento sin recalcularlo.

Para el bono de X, comprobar el presupuesto financiado antes de admitir altas. Registrar una concesión idempotente de 10.000.000 de microdólares por suscripción en el primer pago. Repartir con bloqueo de la suscripción y espacios en orden estable. Al reservar una publicación usar primero el bono asignado disponible y después el saldo comprado del espacio. Mantener cada parte hasta liquidar, incluso en `unknown`. Una devolución restituye cada parte al origen. El acceso de pago controla el uso futuro del bono, sin anular reservas ya aceptadas. El calendario del proveedor es independiente.

Al aceptar un lote se bloquea el derecho del workspace, se valida vigencia y número de cuentas activas, se reserva para cada destino su cuota del ciclo de aceptación y, solo en X, el importe de la generación. Todo se confirma junto a Publications, idempotencia y outbox o se revierte. Las conexiones cuentan contra el límite al confirmar la selección OAuth, también bajo lock, no solo al emitir el enlace. Cambiar o bajar plan bloquea nuevas conexiones sobre el límite sin desconectar silenciosamente las existentes.

Al aceptar, reservar cuota general o cuota de seguridad de X según el destino, nunca ambas. El primer despacho y los reintentos automáticos mantienen la reserva. En la transacción que registra el resultado, confirmar consumo solo con evidencia de `published`. Liberar ante cancelación, vencimiento o fallo definitivo sin publicación, aunque haya habido dispatch. Conservar la reserva ante aceptación pendiente o `unknown`, también tras el cierre mensual. El presupuesto interno del proveedor sí registra costes por intento de forma independiente.

Una Publication conserva una unidad entre generaciones con riesgo reconocido. Consumirla una sola vez al primer éxito confirmado. Liberarla solo cuando todas las generaciones hayan terminado sin publicación y sin incertidumbre. Tras liberación, un retry manual crea una reserva en el ciclo de la nueva aceptación. Una republicación explícita crea otra Publication. El prepago X mantiene una reserva monetaria por generación con riesgo aceptado según COST-05. Un retry automático nunca abre otra. Una evidencia tardía tras liberación requiere ajuste auditado, sin débito automático ni saldo negativo.

Se congelan clase de precio, versión y tarifa por generación. Una edición scheduled que cambie texto o URL vuelve a validar y ajusta reservas atómicamente con autorización del caller; no altera una reserva ya despachada. El worker comprueba la reserva de trabajos aceptados aunque el período pagado haya vencido. Para nuevas operaciones o nuevos retries manuales requiere derecho vigente. `GET /v1/me` y `whoami` con `billing:read` exponen vigencia, cuentas activas, período, asignaciones, consumo confirmado, reservas y capacidad disponible por espacio. Mostrar fechas de ciclo, próxima renovación, ampliaciones, límite de seguridad de X y saldos comprado y promocional con sus reservas por separado. El disponible de cada cupo es el máximo entre cero y el límite menos consumos y reservas. Si se redujo el límite, hacer visible el exceso. El pagador solo ve totales y distribución autorizados, sin referencias privadas de pago ni contenido editorial. Replays de idempotencia, jobs duplicados y resoluciones no duplican movimientos comerciales.

## 9. Webhooks

El [piloto de P6](references/P6.md) expone `GET /v1/events` y `GET /v1/events/{eventId}` y sus equivalentes MCP `list_events` y `get_event`. El cursor `after` usa el último `checkpoint` confirmado por el consumidor. La ventana abarca 30 días y se limita a los permisos actuales. En REST, `POST /v1/webhook-endpoints/{endpointId}/replay` exige una clave de idempotencia y una entrega previa para ese receptor. El [ADR 0016](adr/0016-eventos-y-transferencias.md) explica los bloqueos y la gestión de claves.

REST: crear, listar, consultar, pausar, revocar y rotar secretos bajo `/v1/webhook-endpoints`. Cada endpoint se limita a su `brandId` y conserva la autorización que ampara la entrega. Revalidarla también en reintentos y replay. El secreto se muestra una vez al crear o rotar. A diferencia de API keys, debe conservarse cifrado porque el servidor lo necesita para firmar. Rotación permite dos versiones durante una ventana de 24 horas y firma con ambas, incluyendo dos valores v1.

Cada cambio público genera un evento inmutable dentro de la misma transacción que el estado. Envelope público conforme WHK-03: id, type, apiVersion=v1, createdAt, workspaceId, brandId, environment, actor y data.object con id, version y metadata pública. aggregateId, aggregateVersion y schemaVersion son metadata interna de persistencia, no un envelope alternativo. No incluir tokens, secretos ni texto completo por defecto. `event.id` permanece estable entre reintentos.

Firma `HMAC-SHA256(secret, timestamp + "." + rawBody)` con timestamp epoch en segundos y header `2post-Signature: t=...,v1=...`. El receptor contrasta `2post-Event-Id` con el `id` del cuerpo después de verificar la firma. La clave de HMAC son los bytes UTF-8 del secreto completo entregado, incluido `whsec_`. Comparar en tiempo constante cada candidato válido de longitud fija. Aceptar una coincidencia con cualquier secreto vigente en la ventana de rotación. El receptor valida bytes crudos, tolerancia temporal sugerida de 5 minutos y guarda IDs procesados. Reintentos generan timestamp y firma nuevos para el mismo body y eventId.

Entrega at-least-once sin orden global. data.object.version permite detectar atraso. 2xx confirma; cualquier otro status o fallo de red reintenta, con protección de presupuesto por endpoint. Hay ocho intentos, el inicial y siete retrasos de 10s, 1m, 5m, 30m, 2h, 8h y 13h, con jitter, dentro de aproximadamente 24h; luego dead letter. Tres días de fallos continuos deshabilitan el endpoint sin eliminar su historial. Un replay crea otra entrega del mismo evento, no un publish social. El receptor confirma tras persistir el evento en una bandeja de entrada o transacción equivalente. Deduplicar por entorno, suscripción al webhook e ID de evento. Un duplicado válido se confirma sin repetir efectos. Una versión antigua nunca hace retroceder el estado proyectado. Ante un salto de versión, consultar el recurso autorizado antes de asumir qué sucedió.

Solo destinos HTTPS, sin credenciales URL, puertos arbitrarios ni IP privada, loopback, link-local o metadata de nube. Validar IPv4 e IPv6 y DNS en registro y cada conexión, fijar IP aprobada, revalidar redirects o deshabilitarlos. Timeout 10s y respuesta máxima 64 KiB. Si no se puede garantizar transporte protegido frente a rebinding, no habilitar destinos externos. Este control aplica también a endpoints federados de Bluesky, descargas de proveedores e importación de media por URL.

## 10. Operación y privacidad

Logs estructurados con requestId, actor y credencial no secreta, workspace, entorno, post, Publication, intento, job, red y adapter. No registrar cuerpos de posts por defecto. Sanitizar errores de terceros antes de persistirlos o exponerlos. Auditoría registra conexión, uso de keys, cambios de estado, cancelación, retry y resolución manual.

Credenciales y sesiones sociales usan cifrado autenticado con keyId y associated data de workspace, entorno y conexión. La clave raíz reside fuera de DB: en hosted, un gestor externo con cifrado de sobre y claves de datos por revisión. Cifrado no reemplaza separación de roles ni red privada para DB. Solo worker y componente de conexión obtienen descifrado; una consulta de estado no lo necesita.

Las clases de retención de PRD RET-01 separan el ciclo de Posts y Publications del de historial operativo, eventos y logs. Retención propuesta: registros de idempotencia 7 días, uploads incompletos 24h y archivos temporales sin uso 7 días, cuerpos y media de posts 90 días después de su último destino terminal, outcomes e historial operativo 180 días, eventos del feed público 30 días y logs técnicos 30 días. Mantener los archivos guardados en biblioteca y los referenciados por un Post vigente, una solicitud de aprobación pendiente o una Publication no terminal, incluidos los de origen necesarios para revisar variantes. Los 90 días de retención tras el último destino solo aplican cuando ya no hay referencia editable del owner o este autorizó archivar. La limpieza nunca deja un mediaId ready apuntando a bytes inexistentes. Si una Publication sigue `unknown`, no purgar pruebas ni media hasta resolución explícita. El [borrado a solicitud del titular](references/P8.md#borrar-datos-a-solicitud-del-titular) (PRD RET-02) requiere vista previa y confirmación del operador. Cancela los envíos pendientes, espera los intentos autorizados, purga los datos del alcance elegido y registra el resultado en `erasures`. El operador reaplica los borrados tras una restauración con los comprobantes externos. El worker aplica los plazos de idempotencia, eventos e historial operativo. Cada hora revisa también los posts cuyo titular autorizó [el archivo por REST](references/P8.md#archivo-automático-de-posts). Cuenta 90 periodos de 24 horas desde el último destino finalizado, vuelve a comprobar las condiciones con los recursos bloqueados y retira el texto, las revisiones de contenido y las referencias editables. Conserva el resultado, los identificadores y los enlaces externos. El [ADR 0020](adr/0020-railway-y-conservacion.md) detalla las excepciones. El founder aceptó estos plazos para el MVP; no constituyen un pronunciamiento sobre obligaciones legales de conservación.

Backups diarios cifrados con claves gestionadas y recuperación puntual de PostgreSQL, retenidos 35 días (propuesta), propuesta RPO 15 minutos y RTO 4 horas. Probar restore con workers deshabilitados. Tras restaurar, todos los intentos con dispatch potencialmente posterior al recovery point se reconcilian antes de permitir creación social. Un backup antiguo no es permiso para repetir publicaciones. Después se aplica la ventana de tolerancia a las programadas que vencieron durante la caída.

## 11. Validación y objetivos operativos

En el [piloto local](references/P8.md), la operación privada `reliability` lee las métricas de PostgreSQL por entorno. El worker emite el informe cada minuto. El [ADR 0017](adr/0017-recuperacion-y-medicion.md) documenta la conservación del primer resultado y las condiciones para liberar el bloqueo por restauración.

Los objetivos del [PRD](PRD.md) son internos y pendientes de medición, no un SLA de venta. Para MET-01/02, una Publication entra una sola vez en la cohorte al fijar firstOutcomeAt por primera llegada a published, failed, missed o unknown; la evaluación usa su estado más reciente al corte. Reportar también tamaño y porcentaje de ventana observada. Una resolución posterior puede corregir el resultado de esa cohorte sin crear un segundo éxito. Medir por Publication y entorno, con histogramas separados de espera interna, proveedor, media, procesamiento remoto y webhook.

Pruebas obligatorias: dos tenants y dos entornos; API key revocada y scope insuficiente; callbacks repetidos; token refresh concurrente; mismo idempotencyKey con payload igual y distinto; rollback del lote inválido; fallo parcial multired; job duplicado; caída en cada frontera de dispatch; resultado incierto; polling sin republicación; cancel contra claim; scheduler sin anticipación; límites y DST; SSRF de webhooks y OAuth federado; media ajena; redacción de secretos; restore sin resend ciego; REST y MCP equivalentes; ventana de tolerancia a 14 y 16 minutos, late y missed tras caída y tras restore; EXIF, GPS, orientación e ICC; importación por URL contra IP privada, redirects y rebinding; misma cuenta externa en dos workspaces con rotación de token cruzada; cuota y tope de X; facets de Bluesky con offsets UTF-8 y emojis; activación comercial idempotente, concurrencia de cuentas y cuotas, saldo insuficiente y unknown con fondos retenidos.

La prueba de carga inicial fija 20 workspaces, 500 cuentas mock diferentes, 20 requests/segundo durante 10 minutos y un burst de 500 Publications venciendo en el mismo segundo. Medir además la variante con muchas Publications de la misma cuenta: su serialización y cuota explican el retraso y no permiten prometer 30s bajo carga ilimitada. Documentar hardware, configuración y distribución. Medir p95 de API sin proveedor, aceptación a resultado y retraso del scheduler. No usar mocks para afirmar latencia real de redes. Ajustar capacidad y cuotas antes de publicar una promesa comercial.

## 12. Base para plataforma de pago y asistencia IA

La UI futura autentica usuarios y llama los mismos casos de uso. El MVP ya tiene derechos comerciales, cuotas y prepago con registro manual de pagos. Una futura integración de checkout y suscripciones automatiza esa entrada mediante referencias idempotentes sin reemplazar el ledger ni la ejecución social. No se crean tablas de modelos IA.

La futura asistencia IA produce una nueva revisión de contenido y exige elección del usuario antes de crear snapshots. Proveedor y modelo son configuración de esa función futura, independientes de `SocialGateway`. No se transforma una suscripción de ChatGPT o Claude en acceso API implícito. Costos, claves propias, retención de prompts y consentimiento se resolverán en un PRD de esa fase.
