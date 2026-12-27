# 2post: esquema del backend

Versión: 0.12. Fecha: 2026-12-16. Estado: diseño objetivo para PostgreSQL. A la base de usuarios y espacios se suma [0001](../db/migrations/0001_access_and_entitlements.sql) con marcas, cuentas de demostración, agentes, claves, permisos, invitaciones, auditoría, suscripciones, repartos, movimientos y bono de X. La migración [0002](../db/migrations/0002_social_account_type.sql) identifica el tipo de cuenta. Consulta la [guía de P1](references/P1.md) para distinguir el alcance ejecutable de las tablas futuras.

La migración [0007](../db/migrations/0007_temporary_images.sql) implementa el [piloto de imágenes](references/P5.md). `media_assets` integra reserva, metadatos y bytes preparados privados con estados `reserved`, `ready` y `deleted`. La migración [0016](../db/migrations/0016_reduced_images.sql) añade las dimensiones originales y la [copia reducida](adr/0021-reduccion-automatica-de-imagenes.md). `media_uses` conserva referencias por marca, espacio y entorno hacia Post, aprobación o publicación. `subscription_allocations.reserved_bytes` separa las reservas de la ocupación. El [ADR 0015](adr/0015-imagenes-temporales.md) explica la diferencia con las tablas y el almacén de objetos del diseño completo.

En [P6](references/P6.md) las migraciones [0008](../db/migrations/0008_signed_events_and_brand_transfer.sql) y [0009](../db/migrations/0009_transfer_integrity.sql) añaden `public_events` con posición y cuerpo exacto en texto, `webhook_endpoints` con la autorización original y secretos cifrados, `webhook_deliveries` como cola durable y `webhook_delivery_attempts` como evidencia. Cada repetición tiene un número propio para el par evento y receptor. La API excluye los eventos de más de 30 días sin borrar el historial técnico. `brand_transfers` registra las dos autorizaciones, el inventario y la huella de la copia. `brand_history` contiene el archivo editorial del destino. El [ADR 0016](adr/0016-eventos-y-transferencias.md) documenta el diseño ejecutable y sus límites.

Derivado del [PRD](PRD.md) y los contratos del [TRD](TRD.md). El [plan](IMPLEMENTATION-PLAN.md) ordena sus migraciones. Los nombres SQL son normativos para el diseño inicial; el ORM y la versión exacta se fijan al implementar.

La migración [0003](../db/migrations/0003_text_publishing.sql) añade la aceptación en `test`. La [0004](../db/migrations/0004_demo_invitation_policy.sql) inicializa y audita la política de las invitaciones de P1 con permiso directo de marca vigente. El [ADR 0012](adr/0012-aceptacion-y-revision.md) detalla el uso de JSON para variantes y revisiones, las cuentas con FK compuestas y la llave vinculada al revisor. La salida transaccional de P2 identifica la publicación, el evento y su disponibilidad. La migración [0005](../db/migrations/0005_durable_delivery.sql) añade el [despacho simulado](references/P3.md), intentos, historial de ejecución, cuotas y límites. El piloto guarda las resoluciones en `publication_events`, las generaciones en la publicación y sus intentos y los movimientos de prueba en `simulation_ledger`. Los nombres y restricciones propuestos en las secciones siguientes describen el destino de producción.

La [migración 0013](../db/migrations/0013_credential_image_permission.sql) añade `social_credentials.can_upload_images`. El valor nulo identifica una sesión anterior a la migración. Solo `true` habilita imágenes. OAuth y la rotación escriben el permiso efectivo junto con la sesión cifrada. El worker completa los valores pendientes al arrancar si siguen vigentes el identificador y la versión y no hay una renovación en curso.

La migración [0006](../db/migrations/0006_bluesky_pilot.sql) incorpora `connect_sessions`, `social_credentials` y `publication_usage`. El identificador externo es único por espacio, entorno y red. Cada cuenta tiene a lo sumo una credencial local cifrada. Un índice parcial limita la publicación a una unidad reservada o consumida. El [ADR 0014](adr/0014-bluesky-local.md) explica la renovación y la separación de entornos.

La [migración 0019](../db/migrations/0019_image_source.sql) añade a `media_assets` el dominio y la huella SHA-256 de la URL de una imagen importada. Son nulos en las cargas directas y no modifica filas.

La [migración 0017](../db/migrations/0017_linkedin_accounts.sql) amplía a LinkedIn las restricciones que limitaban a Bluesky las cuentas y conexiones de `live`. No modifica filas.

La [migración 0018](../db/migrations/0018_x_charges.sql) habilita cuentas `live` de X. Añade `provider_budgets`, una fila por red con el saldo, el gasto y la reserva de 2post, y `publication_x_charges`, un cargo por generación con sus partes de bono y saldo comprado. `subscription_allocations` incorpora lo gastado y reservado de cada saldo y la cuota de X del ciclo. Los apartados 8.6 a 8.9 conservan el diseño objetivo. El [ADR 0024](adr/0024-prepago-y-presupuesto-de-x.md) describe el tratamiento implementado.

[0010](../db/migrations/0010_pilot_reliability.sql) guarda la primera fecha de resultado y la atribución del fallo en `publications`, y el horario vigente por intento en `publication_attempts.scheduled_for`. Para datos anteriores reconstruye el primer resultado desde `publication_events` y el horario de primera generación desde el snapshot editorial. La migración [0011](../db/migrations/0011_restore_sessions.sql) admite una única sesión de recuperación abierta por entorno y conserva la referencia de revisión al liberar el bloqueo.

[0012](../db/migrations/0012_incident_monitoring.sql) indexa los intentos recientes y los incidentes de P8. En `audit_events` los acuses de operador son únicos por entorno, acción y recurso. El recurso es el intento para `ack_early_dispatch` y el evento de omisión para `ack_missed`. La [guía de P8](references/P8.md) explica cómo revisar incidentes sin modificar publicaciones.

## 1. Convenciones y aislamiento

- PK `id uuid` generada antes de aceptar una operación. La API puede representar el UUID con prefijo tipado opaco, como post_, según PRD §8.1; los prefijos no son una parte del modelo relacional.
- Instantes `timestamptz` y reloj de PostgreSQL. `time_zone text` conserva zona IANA para presentación, no sustituye al instante.
- `environment text CHECK (environment IN ('test','live'))` en toda fila del workspace cuyo acceso depende de una key o un job.
- Cada recurso editorial lleva `workspace_id uuid NOT NULL`; no se infiere el tenant solamente siguiendo un postId.
- Cada padre de recursos de un workspace tiene `UNIQUE (workspace_id, environment, id)`. Sus hijos lo referencian con FK compuesta. Un UUID válido de otro workspace debe fallar incluso si la capa de aplicación omite una validación de pertenencia.
- `created_at NOT NULL DEFAULT now()` y, en filas mutables, `updated_at NOT NULL DEFAULT now()` actualizado por repositorio. `version bigint NOT NULL DEFAULT 1 CHECK(version > 0)` en agregados mutables.
- `?` en las listas de campos significa nullable; el resto es obligatorio. `jsonb` contiene payloads versionados validados, nunca reemplaza una FK crítica.
- Estados como `text + CHECK` permiten migraciones aditivas controladas. No existe columna de estado editable en `posts`: su estado se deriva de Publications.
- Borrado físico `RESTRICT` para históricos. Se permite borrar borradores sin Publications tras invalidar las aprobaciones pendientes y retirar los destinos preparados. Archivar cuentas y endpoints conserva referencias. Las excepciones a retención son procesos explícitos auditados.

El aislamiento inicial combina ActorContext verificado, repositorios que exigen workspace y entorno, FK compuestas y pruebas con dos tenants. RLS puede añadirse como defensa adicional; no se presume habilitada. Roles de DB separados para migraciones, API y worker. Las claves de cifrado no se almacenan en estas tablas.

Un workspace es global para identidad y propiedad. Sus recursos test y live son distintos, incluidas cuentas y media. Backups y secretos de staging y producción se separan también físicamente.

## 2. Relaciones principales

Un usuario puede ser dueño de varios espacios. Cada espacio representa una organización o un ámbito personal y contiene claves y marcas por entorno. Cada marca agrupa conexiones, cuentas, contenido y endpoints de webhook. Una conexión puede autorizar varias cuentas de la misma marca. Cada Publication vincula un Post con una de esas cuentas y conserva sus intentos. Ver [organizaciones y marcas](adr/0004-organizaciones-y-marcas.md).

La relación entre Post y media es editable con control de versión. La relación entre Publication y media queda fijada por revisión. Solo una edición autorizada por PUB-07 antes del primer claim crea otra revisión; nunca modifica bytes o referencias de un intento empezado. Un evento corresponde a una transición y puede tener varias entregas webhook. La cola de jobs nunca es la fuente de verdad de esas relaciones.

## 3. Identidad, workspace y acceso

### 3.1 `users`

Campos: id, email text, status text, created_at y updated_at. Email normalizado y único; estados active|disabled. El bootstrap del operador crea la identidad del owner, no existe registro público ni login humano en el MVP. No almacenar passwords o inventar tokens de login. En la futura plataforma self-serve podrá añadirse una identidad externa verificada sin cambiar los IDs de dominio.

### 3.2 `workspaces`

Campos: `id`, `name text`, `owner_user_id uuid`, `status text`, `created_at`, `updated_at`, `version`.

FK owner a `users(id) ON DELETE RESTRICT`. Estado `active|suspended|archived`. Un owner por workspace. Los planes son presets versionados y sus derechos se guardan en workspace_entitlements. La suscripción y sus asignaciones se describen en §8.9. Los equipos y roles personalizables quedan para después del piloto. Un futuro cambio de owner es transaccional y auditado.

#### Preparación de una invitación de prueba

Para [API-01](PRD.md#85-experiencia-del-desarrollador), `test_provisioning` registra una referencia de invitación única, workspace, entorno restringido a `test`, marca, agente, identificador de la clave emitida, estado, timestamps y versión. Vincular las cuentas sintéticas creadas por red con referencias a la misma marca y entorno. La preparación del conjunto se confirma una vez bajo bloqueo de la referencia. Una repetición devuelve el estado y los identificadores permitidos, sin recuperar el secreto ni recrear permisos revocados. La activación comercial de `live` es independiente. Las relaciones entre usuarios finales del SaaS y recursos de 2post se conservan en el sistema del integrador.

### 3.3 `connect_browser_sessions`

Campos: id, workspace_id, environment, connection_attempt_id uuid, session_digest bytea, csrf_digest bytea, expires_at timestamptz, consumed_at timestamptz?, created_at.

FK compuesta a connection_attempts, UNIQUE(session_digest). Tabla de sesión corta para terminar la conexión iniciada por un connectUrl, no login de usuario ni acceso administrativo. Se crea al consumir el enlace por confirmación POST, se liga al intento, expira a los 15 minutos y se guarda solo el digest del identificador. Cookie Secure, HttpOnly y SameSite compatible con callbacks, con CSRF para elegir o confirmar cuenta. Se crea después de connection_attempts en el orden de migración.

### 3.4 `agents` y `api_keys`

`agents(id, home_workspace_id, environment, name, status, created_at, updated_at, version)`. La identidad pertenece a un espacio de origen y un entorno. `status` admite `active|disabled`. El origen administra las credenciales. Para acceder a recursos, incluso locales, se requiere autorización del espacio correspondiente.

`api_keys(id, workspace_id, environment, agent_id?, created_by_user_id, issued_by_api_key_id?, name, lookup_prefix, last_four, key_digest, pepper_key_id, expires_at?, revoked_at?, last_used_at?, created_at, updated_at, version)`. Workspace indica origen. FK a agente por origen, entorno e ID. La clave administrativa tiene `agent_id IS NULL` y acceso exclusivo al origen. La operativa autentica al agente. La emisora es administrativa del mismo origen y entorno. `UNIQUE(key_digest)` y control transaccional de la última administradora vigente por espacio y entorno. Claves y agentes tienen también unicidad por `(environment,id)` para referencias históricas de otro espacio del mismo entorno.

En los recursos gestionados por un agente externo, las referencias a credencial o agente usan `(environment,id)`. La relación de autorización se verifica contra el espacio del recurso en la transacción. Las FK de datos siguen incluyendo su workspace. Auditoría registra el agente, credencial, canal, espacio destino, marca, acción y permisos utilizados. Se conservan las referencias históricas tras revocar.

### 3.5 `access_grants`

Cada fila concede una acción sobre un recurso. Campos: `id`, `workspace_id` del recurso, `environment`, `agent_id?`, `agency_workspace_id?`, `parent_grant_id?`, `brand_id?`, `social_account_id?`, `action`, `autonomy`, `expires_at?`, `revoked_at?`, `created_by_credential_id`, `created_at`, `updated_at`, `version`.

- Exactamente un beneficiario, agente o agencia. FK a agente por entorno e ID. Las delegaciones a agencias solo se asignan a marcas concretas. Una asignación derivada referencia al permiso padre del mismo espacio de recurso y entorno y a un agente cuyo origen es la agencia beneficiaria. Profundidad máxima de una asignación. Validar padre vigente, acción idéntica, alcance, autonomía y caducidad al guardar y al utilizar el permiso.
- Una cuenta requiere marca y FK compuesta a esa marca y cuenta. Solo marca significa alcance de marca. Ambas referencias nulas representan el ámbito completo del workspace para esa acción, solicitado explícitamente. Las listas de selección se expanden en filas concretas. Una selección vacía crea cero permisos.
- Índices por agente, entorno y workspace y por padre para revocación. Conservar la fila revocada y auditar al emisor. Bloquear permisos relevantes en orden estable al autorizar una mutación. Los cambios de permisos invalidan cursores anteriores. La baja de un agente invalida todas sus claves.

### 3.6 `brands`

Campos: `id`, `workspace_id`, `environment`, `name text`, `created_at`, `updated_at`, `version`. FK a workspace, `CHECK(length(btrim(name)) > 0)`, unicidad de `(workspace_id, environment, id)`. El nombre es editable y puede repetirse. Cada marca se crea en un solo entorno. La migración inicial se conserva. El espacio propietario y el entorno son inmutables para esta instancia. Un identificador de linaje interno vincula las instancias históricas de una misma marca.

**Regla de referencias por marca.** Las tablas de marca de §§4–6 y sus relaciones llevan `brand_id uuid NOT NULL` con FK a `brands` por workspace, entorno e ID. Cada padre referenciado por ID añade `UNIQUE(workspace_id, environment, brand_id, id)`. Las FK entre recursos de marca incluyen las tres columnas de ámbito además de la clave del padre, también en claves naturales como la pareja publicación y versión de revisión. Esta regla se aplica aunque una lista de campos abrevie las columnas comunes. La sesión de navegador se vincula al intento específico. Las FK hacia permisos, claves o agentes siguen sus reglas propias de §3.4 y §3.5. La marca es inmutable en los recursos y su historial.

### 3.7 Autonomía y revisión humana

- `agent_brand_policies(workspace_id, environment, brand_id, agent_id, default_autonomy, version, updated_at)` tiene una fila por marca y agente. `agent_account_overrides` añade `social_account_id` y el valor de excepción, con FK compuesta a política y cuenta de esa marca. Los valores permitidos son `draft_only|approval_required|direct`. El campo `autonomy` de un permiso es el máximo delegable para esa acción. Un cambio de excepciones incrementa también la versión de marca y agente.
- `brand_reviewers` vincula usuarios verificados con las marcas que pueden revisar, su vigencia y revocación. `reviewer_credentials` guarda ID de credencial y clave pública del revisor. `review_challenges` asocia el digest único del desafío con revisor, solicitud, decisión, hash de contenido, caducidad y consumo único.
- `approval_requests` guarda ámbito de marca, ID, agente, acción, Post y versión, publicación y versión si aplica, instantánea por destino, hash de la intención, versiones de reglas, estado, vencimiento, marcas de tiempo y versión. `approval_targets` referencia las cuentas de la misma marca, una fila por solicitud y cuenta con acción, instante UTC, fecha original y zona, nulos para la hora de un destino inmediato. El hash cubre cuentas, contenido efectivo, versiones, horarios, versión de tarifa e importes de X por cuenta y por lote. Una cancelación o reprogramación individual vincula solo la Publication afectada y su versión. Las referencias a medios se conservan hasta resolución. Índice parcial por vencimiento para pendientes.
- `approval_decisions` admite una sola resolución por solicitud, con revisor humano para aprobar o rechazar, resultado, instante, motivo y hash revisado. Registrar transiciones en `audit_events` con canal, agente, revisor y referencia de solicitud. La aceptación asocia la decisión a los IDs de publicaciones y revisiones resultantes. Una aprobación no modifica revisiones existentes. Ver [flujo transaccional](TRD.md#31-autonomía-efectiva-y-decisión-humana).

### 3.8 Titularidad y transferencia

`brands` incluye `lineage_id` y `status` entre `active|frozen|staging|transferred`. Un índice único parcial por linaje y entorno para los estados activo o congelado asegura un único titular. Cada espacio usa sus propios IDs. `brand_transfers` registra ambas instancias y espacios, entorno común, versión de origen, titulares que consintieron, estado, manifiesto, hash e ID de operación único. Esta relación de control entre espacios está reservada al operador. Solo se permite una transferencia abierta por marca.

La preparación genera copias locales con IDs nuevos y referencias internas reasignadas. `brand_history` conserva el historial editorial importado en destino con procedencia, comprobantes y revisiones inmutables. La unicidad por transferencia y referencia de origen permite reanudar la copia. Las referencias importadas nunca se consumen como trabajos ejecutables. Los repositorios excluyen instancias en preparación o transferidas incluso con permisos globales. Ver [procedimiento de transferencia](TRD.md#32-entrega-de-una-marca-entre-espacios).

## 4. Conexiones y cuentas sociales

### 4.1 `social_connections`

Campos: `id`, `workspace_id`, `environment`, `brand_id`, `network text`, `adapter_key text`, `adapter_version text`, `provider_connection_id text?`, `status text`, `credential_ciphertext bytea?`, `credential_key_id text?`, `credential_revision bigint`, `credential_expires_at timestamptz?`, `granted_scopes text[]`, `refresh_claim_token uuid?`, `refresh_claim_expires_at timestamptz?`, `connected_by_api_key_id uuid`, `disconnected_at timestamptz?`, `created_at`, `updated_at`, `version`.

Estados `active|reconnect_required|disconnected|revoked`. `CHECK(credential_revision >= 0)`. Cifrado autenticado de payload con access/refresh tokens, sesión y claves propias del protocolo. Associated data incluye workspace, entorno, conexión y revisión. No hay columna de token en texto plano.

Una conexión active de live debe tener ciphertext y keyId. Una conexión mock de test no contiene credenciales reales ni necesita ciphertext; su adapter está fijado a SimulatedGateway. Rotación compara `credential_revision` y tiene exclusión compartida antes de usar un token rotatorio. Revocar no borra otras conexiones del mismo usuario ni otras cuentas seleccionadas de una conexión todavía en uso. Conexiones de la misma identidad externa en workspaces distintos son filas y ciphertexts distintos; nunca se copia ni referencia una credencial de otro workspace. Antes de una revocación upstream, una consulta interna de sistema puede comprobar si existe otra conexión activa de la misma app e identidad, sin exponer el resultado.

### 4.2 `connection_attempts`

Campos: `id`, `workspace_id`, `environment`, `brand_id`, `initiated_by_api_key_id uuid`, `connect_token_digest bytea`, `connect_token_consumed_at timestamptz?`, `network text`, `adapter_key text`, `state_digest bytea`, `private_state_ciphertext bytea`, `private_state_key_id text`, `callback_uri text`, `return_uri text`, `status text`, `expires_at timestamptz`, `exchange_claimed_at timestamptz?`, `discovery_completed_at timestamptz?`, `consumed_at timestamptz?`, `error_code text?`, `created_at`, `updated_at`.

Estados `pending|exchanging|discovered|consumed|expired|failed|reconnect_required`. `UNIQUE(state_digest)`, UNIQUE(connect_token_digest) e índice sobre expiración para limpieza. State de un solo uso, principal, destino y PKCE o DPoP cifrados. Una marca de intercambio no caduca para autorizar repetición de un código OAuth; una caída sin credenciales guardadas requiere nueva conexión.

### 4.3 `discovered_accounts`

Campos: `id`, `workspace_id`, `environment`, `brand_id`, `connection_attempt_id uuid`, `external_account_id text`, `account_type text`, `username text?`, `display_name text?`, `provider_reference jsonb`, `provisional_credentials_ciphertext bytea?`, `credential_key_id text?`, `selected_at timestamptz?`, `created_at`.

FK compuesta a intento; `UNIQUE(connection_attempt_id,external_account_id)`. Son resultados de descubrimiento verificado, no cuentas de negocio usables. La selección consume intento y crea conexión, grants y cuentas de forma atómica. Los secretos provisionales expiran con el intento y no salen al navegador.

### 4.4 `social_accounts`

Campos: `id`, `workspace_id`, `environment`, `brand_id`, `connection_id uuid`, `network text`, `external_account_id text`, `account_type text`, `username text?`, `display_name text?`, `provider_account_id text?`, `status text`, `is_default boolean DEFAULT false`, `capability_manifest jsonb`, `capability_checked_at timestamptz?`, `disconnected_at timestamptz?`, `created_at`, `updated_at`, `version`.

FK compuesta a conexión y `UNIQUE(workspace_id,environment,network,external_account_id)`. Estados `active|reconnect_required|disconnected`. Un evento de revocación upstream produce reconnect_required hasta desconexión explícita. Reconectar la misma identidad externa conserva ID. El índice parcial `UNIQUE(workspace_id,environment,brand_id,network) WHERE is_default` limita la predeterminada a una por marca y red. Si la identidad ya pertenece a otra marca, se rechaza la operación incluso si está desconectada. La primera cuenta conectada se marca default bajo lock, las siguientes no la reemplazan; desconexión la borra sin promover otra. Username es mutable y nunca se usa para demostrar ownership. `account_type` lleva `CHECK (account_type IN ('personal','organization'))` desde la primera migración; el MVP solo crea personal, y organization se habilita con PRD ACC-11. La misma identidad externa puede repetirse en otro workspace: la unicidad es por workspace, entorno, red e identidad externa, y ninguna consulta de negocio busca la cuenta fuera de su tenant.

Para evitar inconsistencias red/conexión, declarar también `UNIQUE(workspace_id,environment,brand_id,id,network)` en conexiones y referenciar `(workspace_id,environment,brand_id,connection_id,network)`. Test solo puede tener conexiones mock. La regla se valida al escribir y al resolver el adapter; el DB role de test no lee credenciales de producción.

## 5. Media y contenido

### 5.1 `media_assets`

El [modelo de biblioteca](adr/0006-biblioteca-multimedia.md) usa una fila por archivo de marca y bytes inmutables por ID. Incluir `saved_at timestamptz?`, `name text?`, `tags text[]`, `suggested_alt_text text?`, `unreferenced_since timestamptz?`, `retain_until timestamptz?` y `version`. Índice por espacio, entorno, marca, fecha de creación e ID para el listado e índice de limpieza por `purge_after`. Guardar asigna `saved_at` y retirar lo limpia. Cada vez que desaparece la última referencia editorial y el archivo deja de estar guardado, iniciar el periodo de inactividad de 7 días. Una nueva referencia o conservación explícita reinicia el cómputo. Las consultas y los barridos no amplían el plazo. La última fecha terminal fija el mínimo adicional de 90 días.

La [migración 0020](../db/migrations/0020_image_library.sql) implementa `saved_at`, `name`, `tags` y el índice del listado. El piloto conserva `expires_at` como fecha de limpieza. Al retirar una imagen se fija a 7 días. La [migración 0021](../db/migrations/0021_image_variants.sql) añade `source_media_id` y `transform`, el equivalente de `transform_spec`. No existe la columna `source`: una variante es la fila que tiene `source_media_id`.

Campos: `id`, `workspace_id`, `environment`, `brand_id`, `created_by_credential_id uuid?`, `source text`, `source_host text?`, `source_url_digest bytea?`, `object_key text`, `object_version text?`, `status text`, `type text`, `declared_mime_type text`, `verified_mime_type text?`, `declared_size_bytes bigint`, `verified_size_bytes bigint?`, `sha256 bytea?`, `width integer?`, `height integer?`, `metadata_stripped_at timestamptz?`, `color_profile text?`, `upload_expires_at timestamptz?`, `ready_at timestamptz?`, `purge_after timestamptz?`, `error_code text?`, `created_at`, `updated_at`.

Estados `uploading|validating|ready|rejected|deleting|deleted`. MVP `type='image'`. Tamaños positivos y máximos según contrato. `UNIQUE(object_key,object_version)` cuando hay versión. `ready` exige MIME validado JPEG, PNG o WebP, hash de 32 bytes, tamaño, dimensiones, versión inmutable de objeto y metadata_stripped_at no nulo. `source` admite `upload`, `url`, `copy` y `variant`. Para url se guardan solo host y digest, nunca la URL completa. sha256 describe los bytes preparados; el original no se almacena. No almacenar signed URLs expirables como ubicación canónica. La API acepta binario, multipart y, en el MVP completo, importación por URL: uploading y validating describen la descarga y preparación interna durante esa petición, no endpoints de signed upload. Recuperación limpia objetos huérfanos después de fallos.

En el MVP completo, `source='variant'` requiere `source_media_id` y `transform_spec` con los parámetros aplicados (MED-09). Para otras fuentes ambos son nulos. Una FK compuesta limita el origen a la misma marca, espacio y entorno. Se crea una fila nueva a partir de un recurso `ready` y se preserva su procedencia inmutable. Conservar los bytes de origen mientras pueda revisarse una variante referenciada o pendiente. La revisión vincula el ID y el hash del resultado al destino. La aceptación y el worker referencian ese resultado en `publication_media`.

Una copia simple tiene `source='copy'`. La copia de una variante conserva `source='variant'` y apunta a un origen copiado en destino. Registrar la operación auditada por separado. La autorización posterior, el listado y la conservación se resuelven sin consultar la otra marca.

El recolector bloquea el archivo y comprueba biblioteca, referencias editables, revisiones pendientes o activas, orígenes de variantes, copias en curso y fechas de retención. Una nueva referencia exige el mismo bloqueo y estado `ready`. Una vez elegible, pasar a `deleting` e insertar trabajo en outbox. Eliminar la versión de objeto fuera de la transacción. Confirmar `deleted` y descontar bytes una sola vez, incluso si hay que repetir tras una caída. Las referencias históricas conservan el ID y señalan la indisponibilidad del contenido.

### 5.2 `posts`

Campos: `id`, `workspace_id`, `environment`, `brand_id`, `created_by_credential_id uuid?`, `created_by_user_id uuid?`, `content_text text`, `submitted_at timestamptz?`, `archived_at timestamptz?`, `created_at`, `updated_at`, `version`.

Contenido vacío es válido solo si existe media válida. La comprobación de texto o media cruza tablas: se valida dentro de la transacción de draft y de aceptación, con trigger diferido si se requiere invariancia contra escrituras directas. No declarar que un CHECK de una sola fila protege relaciones externas.

Ausencia de Publications define status draft. Post es editable con control de versión en cualquier momento; submitted_at registra solo la primera aceptación. Ninguna edición cambia snapshots de Publications ya creadas. Mantener historial de revisión por destino permite auditar cuál se ejecutó.

La [migración 0025](../db/migrations/0025_post_retention.sql) añade `archive_after_90_days` con valor inicial falso y un índice parcial para los posts autorizados con `deleted_at` nulo. El worker marca `deleted_at` al retirar el cuerpo y conserva la fila para las referencias de las publicaciones. La fecha terminal original se guarda en `snapshot.terminalAt` al limpiar la publicación para que el cambio de `updated_at` no amplíe la conservación del historial ni de las imágenes.

### 5.3 `post_media`

Campos: `workspace_id`, `environment`, `brand_id`, `post_id uuid`, `media_id uuid`, `position smallint`, `alt_text text?`.

PK `(post_id,position)`, `UNIQUE(post_id,media_id)`, FK compuestas a Post y media. `CHECK(position >= 0)`. MVP admite como máximo una imagen por contenido efectivo, pero el orden evita una migración de forma al ampliar el límite. Las filas cambian con PATCH del Post en transacción y control de versión; no cambian publication_media.

### 5.4 `post_overrides` y `post_override_media`

`post_overrides` guarda ámbito de marca, `post_id`, `network`, `content_text` nullable, `media_mode` y versión. PK `(post_id, network)` y FK compuesta al Post. `post_override_media` guarda el mismo ámbito, referencia a la variante, `media_id`, posición y texto alternativo. PK `(post_id, network, position)` y FK compuestas a variante y archivo.

### 5.5 `post_targets` y `post_target_media`

`post_targets` conserva la selección editable con `workspace_id`, `environment`, `brand_id`, `post_id`, `social_account_id`, `position`, `content_text` nullable y `media_mode`. PK `(post_id, social_account_id)`, posición única y no negativa por Post y FK compuestas a Post y cuenta de la misma marca y entorno. `post_target_media` usa la identidad del destino y posición como PK, con FK compuestas al destino y al archivo y texto alternativo por elemento. Conservar estos archivos bajo las mismas reglas de retención del Post.

En las variantes de red y cuenta, texto nulo hereda y cadena vacía elimina el texto. `media_mode` distingue `inherit` sin filas de `replace` con cero o una imagen. Cero filas en `replace` representa `media: []`. Validar el modo y las filas en la misma transacción que incrementa la versión del Post. Las variantes temporales de envío sobre un Post existente solo forman parte de la intención y la revisión resultante.

Los destinos preparados no afectan al estado agregado, ni generan reservas o trabajos. Desconectar una cuenta conserva la referencia para su revisión. La transferencia exige volver a vincular las variantes a cuentas del nuevo propietario. Quitar una cuenta del borrador nunca elimina una Publication ni su historial.

## 6. Publications e intentos

### 6.1 `publications`

Campos de identidad y snapshot:

- `id`, `workspace_id`, `environment`, `brand_id`, `post_id uuid`, `social_account_id uuid`, `network text`, `destination_sequence integer`, `submission_generation integer DEFAULT 1`.
- `adapter_key text`, `adapter_version text`, `account_external_id_snapshot text`.
- `effective_text text`, `content_hash bytea`, `post_version bigint`, `content_version integer`, `snapshot_version smallint`.
- `accepted_at timestamptz`, `scheduled_at timestamptz?`, `scheduled_at_original text?`, `time_zone text?`. Guardar el instante UTC y el valor original con offset juntos. La zona IANA es opcional. En un envío inmediato los tres valores de horario son nulos.

Campos de ejecución:

- `status text`, `execution_phase text?`, `duplicate_risk_acknowledged boolean DEFAULT false`, `available_at timestamptz`, `active_attempt_id uuid?`, `attempt_count integer DEFAULT 0`, `automatic_retry_count integer DEFAULT 0`.
- `execution_token uuid?`, `execution_lease_expires_at timestamptz?`, `dispatch_started_at timestamptz?`, `next_reconcile_at timestamptz?`.
- `external_id text?`, `external_url text?`, `confirmation_evidence jsonb?`, `provider_delivery_reference jsonb?`, `published_at timestamptz?`.
- `last_error_code text?`, `last_error_message text?`, `last_error_attribution text?`, `last_error_retryable boolean?`, `retry_disposition text?`, `late boolean DEFAULT false`, `late_by_seconds integer?`, `missed_at timestamptz?`, `cancelled_at timestamptz?`, `first_outcome_at timestamptz?`, `resolved_at timestamptz?`, `created_at`, `updated_at`, `version`.

FK compuestas a Post y cuenta. UNIQUE(post_id,social_account_id,destination_sequence) distingue intenciones explícitas. Índice UNIQUE(post_id,social_account_id) WHERE status IN (scheduled,queued,publishing,retry_scheduled,unknown) impide destinos activos duplicados. La secuencia se reserva bajo lock del Post; si ya hay published, solo allowRepublish:true crea otra. No deducir secuencia usando MAX sin bloqueo. `content_hash` es SHA-256 del snapshot canónico, incluidas referencias inmutables y alt text. No deduplicar publicaciones por hash entre Posts distintos: contenido idéntico puede ser intención legítima.

Estados: scheduled|queued|publishing|retry_scheduled|unknown|published|failed|missed|cancelled. El agregado se gobierna en PRD §9.3. La DB impide published sin published_at y sin al menos external_id, external_url o confirmation_evidence verificable; cancelled exige cancelled_at; missed exige missed_at y dispatch_started_at nulo. late_by_seconds se fija con el primer dispatch de una Publication programada y no cambia en retries. En publishing, execution_phase es preparing|dispatching|provider_processing. Una referencia de processing permite polling, nunca otro create. `scheduled_at` puede ser null para envío inmediato; `available_at` siempre existe. No comparar `now()` dentro de un CHECK para decidir si el scheduler puede ejecutar: esa condición cambia con el tiempo y se comprueba al reclamar.

FK de cuenta incluye network con un índice único equivalente en `social_accounts`. `active_attempt_id` requiere FK diferida `(workspace_id,environment,brand_id,id,active_attempt_id)` hacia la pareja `(workspace_id,environment,brand_id,publication_id,id)` de intentos, evitando apuntar al intento de otra Publication. Se añade después de crear ambas tablas, con UNIQUE(workspace_id,environment,publication_id,id) explícito en publication_attempts como destino de esa FK.

Índices operativos:

- `(workspace_id,environment,created_at DESC,id DESC)` para listados.
- `(workspace_id,environment,status,created_at DESC,id DESC)` para filtros.
- `(available_at,id)` parcial sobre estados que aceptan claim.
- `(next_reconcile_at,id)` parcial sobre resultados que requieren polling o reconciliación.
- `(execution_lease_expires_at,id)` parcial para recuperación de claims.
- `UNIQUE(workspace_id,environment,social_account_id,external_id) WHERE external_id IS NOT NULL` para detectar evidencia duplicada sin confundir dos cuentas.

### 6.2 `publication_media`

Campos: `workspace_id`, `environment`, `brand_id`, `publication_id uuid`, `content_version integer`, `media_id uuid`, `position smallint`, `object_version_snapshot text`, `sha256_snapshot bytea`, `alt_text_snapshot text?`.

PK (publication_id,content_version,position), FK compuesta a publication_revisions y a media. No referenciar solo la versión actual de Publication. Se insertan una sola vez por content_version; son inmutables. Fijan la versión exacta de bytes que se publicará y mantienen el objeto retenido. Un override con `media: []` no crea filas y no hereda después otra imagen por accidente.

### 6.3 `publication_revisions`

Campos: workspace_id, environment, brand_id, publication_id uuid, content_version integer, content_text text, content_hash bytea, text_source text, media_source text, scheduled_at timestamptz?, scheduled_at_original text?, time_zone text?, post_version bigint, changed_by_credential_id uuid, created_at.

PK(publication_id,content_version), FK compuesta a Publication. Snapshot inicial en versión 1. Solo PUB-07 crea otra revisión e incrementa content_version y Publication.version de forma atómica. Los intentos apuntan a una revisión concreta. Un trigger prohíbe editar o borrar una revisión utilizada por un intento o por un evento retenido. Se conserva la procedencia por campo según el TRD §6.2. Una reprogramación sin cambio de contenido copia esos valores y referencias de la revisión anterior. Un reemplazo explícito usa `request`.

### 6.4 `publication_attempts`

Campos: `id`, `workspace_id`, `environment`, `brand_id`, `publication_id uuid`, `social_account_id uuid`, `content_version integer`, `submission_generation integer`, `attempt_number integer`, `kind text`, `execution_token uuid`, `payload_hash bytea`, `provider_idempotency_key text?`, `claim_created_at timestamptz`, `lease_expires_at timestamptz`, `dispatch_started_at timestamptz?`, `response_received_at timestamptz?`, `finished_at timestamptz?`, `phase text`, `outcome text?`, `provider_request_id text?`, `provider_reference jsonb?`, `http_status integer?`, `error_code text?`, `error_message text?`, `error_attribution text?`, `error_retryable boolean?`, `provider_error_code text?`, `retry_disposition text?`, `evidence jsonb?`, `cost_class text?`, `estimated_cost_micros bigint?`, `price_table_version text?`, `created_at`, `updated_at`.

FK compuesta a Publication. `UNIQUE(publication_id,attempt_number)`, `UNIQUE(execution_token)`, `CHECK(attempt_number > 0)`. Tipos `initial|automatic_retry|manual_retry`. Phase preparing|dispatching|provider_processing|completed. Outcome null mientras corre; terminal succeeded|failed|unknown|abandoned. Un intento terminal es inmutable. La reconciliación añade publication_resolutions y cambia Publication, conservando el outcome histórico unknown. FK a publication_revisions fija bytes y contenido de ese intento.

Índice único parcial por publication_id WHERE outcome IS NULL impide dos intentos activos, incluido provider_processing. Desde unknown no se habilita retry automático. PUB-09 permite una nueva submission_generation solo con acknowledgeDuplicateRisk:true, publish, keys:manage y razón auditada. La resolución publicada o no publicada también requiere evidencia. Añadir también UNIQUE(social_account_id) WHERE outcome IS NULL para garantizar un solo intento en curso por cuenta, y FK compuesta que obliga a que publication_id y social_account_id correspondan al mismo destino, respaldada por UNIQUE(workspace_id,environment,brand_id,id,social_account_id) en publications. El índice no reemplaza las reglas de transición ni autoriza retry externo.

`dispatch_started_at` se escribe antes de la llamada remota. No se cambia de null a valor más de una vez por intento. Si se pierde el proceso después, no se interpreta su lease vencido como no-escritura. Un resultado tardío conserva token e intento para reconciliar.

### 6.5 `publication_resolutions`

Campos: id, workspace_id, environment, brand_id, publication_id uuid, attempt_id uuid, source text, outcome text, evidence jsonb, resolved_by_credential_id uuid?, reason text, created_at.

FK compuestas a Publication y a su intento. Source reconciliation|manual; outcome published|not_published. Append-only. Evidencia incluye ID o URL remota estable, referencia de correlación o prueba de no escritura verificada. Una coincidencia de texto solo es candidato. El caso de uso actualiza Publication junto con esta fila y el evento; no modifica el intento terminal. Un riesgo reconocido antes de otro envío se guarda en auditoría con submission_generation nueva.

### 6.6 `sdk_idempotency_claims`

Campos: `id`, `workspace_id`, `environment`, `brand_id`, `publication_id uuid`, `intent_key text`, `payload_hash bytea`, `status text`, `claimed_at timestamptz`, `saved_outcome jsonb?`, `saved_at timestamptz?`, `version`.

`UNIQUE(workspace_id,environment,intent_key)`. Esta tabla solo se crea si `@opencoredev/social-sdk` exige su store durable con adapters directos. No es el registro HTTP de idempotencia ni una segunda autoridad de Publication. El adapter mapea explícitamente claims, outcome y autorización de retry al contrato probado de esa versión. Estado tentativo `claimed|resolved|unknown`; si el contrato real difiere, corregir el diseño en P0 antes de migrar.

## 7. Idempotencia y eventos

### 7.1 `idempotency_records`

Desde la [migración 0022](../db/migrations/0022_admin_receipts.sql), `brand_id` es nulo en las altas de marcas, agentes y permisos.

Campos: `id`, `workspace_id`, `environment`, `operation text`, `key_digest bytea`, `request_fingerprint bytea`, `principal_reference text`, `status text`, `http_status smallint?`, `resource_id uuid?`, `response_json jsonb?`, `expires_at timestamptz`, `created_at`, `updated_at`.

`UNIQUE(workspace_id,environment,key_digest)`. La operación forma parte del fingerprint comparado, por lo que la misma key en otro endpoint devuelve idempotency_key_reused. Estados `in_progress|completed`. El registro se crea y completa con la transacción de negocio. No hay una fila `in_progress` comprometida de forma independiente que pueda bloquear para siempre una operación sin recurso. Competidores esperan el lock un plazo acotado y obtienen replay o idempotency_request_in_progress.

No almacenar API key ni el header original; hash del idempotency key es suficiente. El replay se filtra de nuevo por autorización vigente. Las respuestas que muestran secretos una sola vez quedan fuera del registro. En el alta de webhook con clave, `response_json` conserva exclusivamente `{ "id": "<id del receptor>" }`. Las propuestas de transferencia con clave conservan la respuesta original en el espacio de origen y mantienen su propio `operationId`. Expirar la fila no borra el Post ni permite redisparar una Publication.

### 7.2 `domain_events`

Campos: `id`, `workspace_id`, `environment`, `brand_id`, `aggregate_type text`, `aggregate_id uuid`, `aggregate_version bigint`, `event_type text`, `schema_version smallint`, `actor jsonb`, `payload jsonb`, `body_bytes bytea`, `occurred_at timestamptz`.

`UNIQUE(workspace_id,environment,aggregate_type,aggregate_id,aggregate_version,event_type)` y `CHECK(aggregate_version > 0)`. Payload público mínimo versionado; no secretos ni cuerpo de contenido por defecto. actor conserva apiKeyId, canal rest|mcp y clientInfo selfReported cuando aplica, o referencia a connect_session, system u operator. body_bytes conserva la serialización exacta del envelope WHK-03 para firma estable. Append-only. Evento y transición se guardan juntos. Eventos test no se mezclan con métricas ni webhooks live.

### 7.3 `outbox_messages`

Campos: `id`, `workspace_id`, `environment`, `kind text`, `dedupe_key text`, `reference_id uuid`, `payload jsonb`, `available_at timestamptz`, `claimed_by uuid?`, `claim_expires_at timestamptz?`, `dispatched_at timestamptz?`, `dispatch_attempt_count integer DEFAULT 0`, `last_error_code text?`, `created_at`, `updated_at`.

`UNIQUE(workspace_id,environment,dedupe_key)`. Tipos `publication_wakeup|webhook_fanout|reconciliation_wakeup`. Índice parcial `(available_at,id) WHERE dispatched_at IS NULL`. Payload solo IDs, tenant y versión, no bytes ni tokens. `reference_id` es polimórfico por tipo; cada writer valida su FK lógica y un test detecta referencias huérfanas. Si se necesita FK física, separar los tipos en columnas exclusivas con CHECK en la primera migración.

Un crash después de enqueue puede duplicar entrega, nunca la identidad de negocio. Jobs pg-boss viven en el schema administrado por la librería; no crear ni editar manualmente sus tablas internas. No envolver una llamada de red en una transacción de outbox.

## 8. Webhooks y auditoría

### 8.1 `webhook_endpoints`

Campos: `id`, `workspace_id`, `environment`, `brand_id`, `authorization_reference`, `url text`, `status text`, `event_types text[]`, `secret_ciphertext bytea`, `secret_key_id text`, `secret_version integer`, `previous_secret_ciphertext bytea?`, `previous_secret_version integer?`, `previous_valid_until timestamptz?`, `consecutive_failures integer DEFAULT 0`, `created_at`, `updated_at`, `version`.

Estados `active|paused|disabled`. Ciphertext, no hash, porque firma. URL validada contra SSRF por transporte además de esquema. Restricciones de URL en CHECK no prueban que DNS sea público. Rotación puede conservar una versión anterior durante 24h. Guardar URL estable por entrega para que un cambio de endpoint no redirija eventos antiguos inadvertidamente.

### 8.2 `webhook_deliveries`

Campos: `id`, `workspace_id`, `environment`, `brand_id`, `event_id uuid`, `endpoint_id uuid`, `endpoint_version bigint`, `url_snapshot text`, `replay_number integer DEFAULT 0`, `status text`, `attempt_count integer DEFAULT 0`, `next_attempt_at timestamptz`, `delivered_at timestamptz?`, `last_http_status smallint?`, `last_error_code text?`, `created_at`, `updated_at`.

FK compuestas a evento y endpoint con la misma marca. Ambos padres declaran `UNIQUE(workspace_id,environment,brand_id,id)` y FK a marca. La suscripción es de una sola marca, incluso con el filtro `*`. `UNIQUE(event_id,endpoint_id,replay_number)`; estados `pending|delivering|retry_wait|delivered|failed|cancelled`. El replay conserva eventId y aumenta replayNumber. El worker comprueba que el endpoint sigue autorizado, y cancela pendientes al revocarlo. Entrega de webhook no actualiza el estado social de Publication.

Índice parcial `(next_attempt_at,id)` para pendientes y retry. La firma usa bytes del evento inmutable, no la serialización aleatoria de un objeto reconstruido. Se fija serialización canónica o se guarda `body_bytes bytea` en el evento desde su creación para todas las entregas.

### 8.3 `webhook_delivery_attempts`

Campos: `id`, `workspace_id`, `environment`, `delivery_id uuid`, `attempt_number integer`, `started_at timestamptz`, `finished_at timestamptz?`, `signing_secret_version integer`, `http_status smallint?`, `error_code text?`, `response_excerpt text?`.

FK compuesta a entrega; `UNIQUE(delivery_id,attempt_number)`. Excerpt sanitizado y truncado a 1 KiB, nunca headers de autenticación. Una pérdida de respuesta puede entregar otra vez el mismo evento: el receptor deduplica eventId.

### 8.4 `audit_events`

Campos: `id`, `workspace_id`, `environment`, `actor_type text`, `actor_reference text`, `action text`, `resource_type text`, `resource_id uuid?`, `request_id text`, `reason_code text?`, `evidence jsonb?`, `occurred_at timestamptz`.

Append-only con índices `(workspace_id,environment,occurred_at DESC,id DESC)` y por recurso. Referencia de actor histórica permanece aunque se revoque la key. Evidencia de resolución incierta identifica intento, operador y prueba verificable, sin tokens ni payload upstream sin sanitizar. Acceso reservado al owner y operación autorizada.

### 8.5 `rate_limit_buckets`

Campos: `bucket_key text`, `window_start timestamptz`, `limit_count integer`, `used_count integer`, `expires_at timestamptz`.

PK `(bucket_key,window_start)`, `CHECK(used_count >= 0 AND limit_count > 0)`. Clave codifica tipo de límite y contexto autorizado; no contiene secretos. Se reserva capacidad con update condicional atómico. Un límite global de credencial upstream puede cubrir varios workspaces, pero su consulta nunca revela sus identidades al consumidor. Esta tabla es estado técnico compartido, no recurso consultable por API.

### 8.6 `provider_budgets`

Campos: `id`, `provider_app_key text`, `network text`, `period_start date`, `period_end date`, `budget_micros bigint`, `funded_balance_micros bigint`, `balance_verified_at timestamptz`, `reserved_micros bigint`, `consumed_micros bigint`, `alert_thresholds smallint[]`, `hard_cap boolean`, `price_table_version text`, `updated_at`, `version`.

Estado técnico de la app de proveedor, no recurso de workspace. `UNIQUE(provider_app_key,period_start)` y CHECK de valores no negativos. La reserva se hace con update condicional antes de dispatch contra el menor de presupuesto restante y saldo financiado, descontando reservas; el consumo estimado se confirma con el outcome. funded_balance_micros es una proyección conservadora del saldo de consola conciliado y se reduce por consumo confirmado; una conciliación no vuelve a descontar lo ya registrado. Una llamada fallida no libera lo reservado si pudo facturarse. En self-hosted la app es del operador.

### 8.7 `workspace_network_quotas`

Campos: `workspace_id`, `environment`, `network`, `subscription_cycle_id uuid`, `limit_count integer`, `reserved_count integer`, `consumed_count integer`, `updated_at`, `version`.

PK `(workspace_id,environment,network,subscription_cycle_id)`. FK al workspace y referencia al ciclo de la suscripción que financia la asignación, conservada para liquidaciones tardías. En live se usa network=x para el límite de seguridad de X y network=non_x para la cuota compartida de LinkedIn y Bluesky. non_x es una categoría de cuota, nunca un valor permitido en social_accounts.network o publications.network. Reservar al aceptar en la transacción de creación de Publications. El envío al proveedor no incrementa `consumed_count`. En el período original, mover una unidad de `reserved_count` a `consumed_count` al confirmar `published`. Restar solo de `reserved_count` ante cancelación, vencimiento o fallo definitivo de todas las generaciones sin publicación. Conservar la reserva mientras el resultado sea incierto. Los contadores son no negativos y una reducción de límite no borra compromisos.

### 8.8 `erasures`

La [migración 0024](../db/migrations/0024_erasures.sql) registra `id`, `workspace_id`, `scope`, `resource_id`, `reference`, `status`, `summary`, `created_at`, `updated_at`, `version` y `completed_at`. La pareja `(scope, resource_id)` es única. El comprobante no depende de una FK al espacio.

Los estados son `waiting_outcome` y `completed`. Solo el segundo tiene fecha de finalización. El resumen contiene cantidades, versión del recurso, rol del operador y aceptación de pérdida de evidencia. La referencia identifica el expediente externo. Los errores revierten la transacción. El [ADR 0028](adr/0028-borrado-a-solicitud.md) explica el tratamiento de las referencias históricas y la restauración.

### 8.9 Suscripción y asignaciones

`billing_accounts` registra el pagador y sus administradores. `subscriptions` registra cuenta de facturación, plan, versión, período, estado y límites totales contratados. `subscription_allocations` vincula suscripción y workspace, consentimiento de las partes, vigencia, límites asignados y versión. Un espacio tiene una sola asignación base vigente. Las filas de control comercial son independientes de los permisos editoriales.

La suscripción conserva el día y hora UTC del aniversario original. `subscription_cycles` identifica la suscripción, inicio y fin `timestamptz`, versión de catálogo y límites del ciclo. Exigir fin posterior al inicio, unicidad por suscripción e inicio y ausencia de intervalos solapados. Un mes corto ajusta un solo aniversario. La renovación crea los cupos sin arrastrar sobrantes. La lectura de reservas de ciclos anteriores sigue disponible.

`subscription_addons` registra suscripción, recurso (`active_accounts`, `included_publications` o `storage_bytes`), número de bloques, ciclo y hora del alta, cantidad prorrateada o completa concedida al alta, importe inicial y precio recurrente en microdólares, fecha de reducción o baja, referencia de consentimiento, vigencia, estado, operación de activación, fechas y versión. Una operación hija de pago solo activa una ampliación una vez. Bloquear la suscripción al aplicar o vencer una ampliación y calcular cada total desde la base y las ampliaciones vigentes. Las asignaciones entre espacios comparten ese total. Conservar las reservas y el consumo histórico al bajar el límite. No materializar un cupo por marca.

Para el bono de X, `subscription_x_grants` tiene una concesión de bienvenida única por suscripción con referencia al primer pago verificado y valor de 10.000.000 de microdólares. Conservar el importe aún sin asignar y los movimientos de reparto por espacio. `subscription_x_grant_allocations` vincula el bono a cada asignación comercial con saldo y reserva propios. Los contadores promocionales del espacio reflejan solo la asignación vigente. Un resultado tardío liquida la asignación de origen. Verificar bajo bloqueo que lo pendiente de asignar, lo asignado disponible, lo reservado y lo consumido sumen el importe concedido. Una reactivación conserva la misma concesión. La pausa impide nuevas reservas promocionales.

Una transacción con bloqueo de suscripción verifica que las asignaciones vigentes respetan los límites contratados y el consumo comprometido. Asignar o retirar capacidad conserva el saldo, las reservas y el histórico por espacio. Cada período pagado se identifica una sola vez y su activación se distribuye mediante operaciones hijas idempotentes por espacio. Las reservas conservan la referencia a la asignación original.

#### `workspace_entitlements`

Campos: `workspace_id`, `environment`, `plan_key text`, `plan_version text`, `status text`, `valid_from timestamptz`, `valid_until timestamptz?`, `active_account_limit integer`, `storage_limit_bytes bigint`, `storage_used_bytes bigint`, `storage_reserved_bytes bigint`, `non_x_monthly_limit integer`, `x_enabled boolean`, `x_monthly_limit integer`, `x_balance_micros bigint`, `x_reserved_micros bigint`, `x_promo_balance_micros bigint`, `x_promo_reserved_micros bigint`, `updated_at`, `version`.

PK `(workspace_id,environment)`, FK al workspace. Solo live tiene cargos; test conserva límites técnicos sin saldo comercial. Estados active|expired|suspended. Dinero en microdólares USD, nunca float. CHECK de límites y saldos no negativos, reserved <= balance y valid_until > valid_from cuando existe. Saldo disponible = balance - reserved; un cargo reduce balance y reserved en la misma transacción. Se bloquea esta fila para cuotas, activaciones, saldo y límite de cuentas concurrentes. Al confirmar una conexión se cuentan solo las cuentas activas del tenant y entorno, bajo el mismo lock. Las concesiones del piloto tienen fecha final explícita. Mantener las mismas restricciones para el bono y el prepago por separado. El bono conserva la referencia a su suscripción de origen sin transferirse al cambiar de pagador. Los ciclos no reinician ninguno de los dos saldos.

#### Capacidad multimedia

`subscriptions` y `subscription_allocations` guardan el límite total y la asignación por espacio en bytes. Los tres contadores de almacenamiento de `workspace_entitlements` son no negativos. Una reducción de plan puede dejar un exceso preexistente. En ese caso se rechaza todo incremento sin borrar datos.

`media_storage_reservations` guarda ID de operación, ámbito de destino, tipo de operación, bytes reservados, vencimiento, estado, marcas de tiempo y versión. Una reserva por operación, incluida la copia de varias dependencias. Bloquear la asignación del espacio al reservar, ajustar, confirmar o liberar. La confirmación crea el conjunto `ready` y suma los tamaños verificados en una transacción. Conciliar contra las reservas abiertas y los objetos `ready` o `deleting`. Los archivos temporales incompletos tienen un límite técnico y limpieza independiente.

### 8.10 `publication_usage_reservations`

Campos: `id`, `workspace_id`, `environment`, `allocation_id`, `publication_id uuid`, `submission_generation integer`, `subscription_cycle_id uuid`, `quota_bucket text`, `quota_state text`, `quota_source_id uuid?`, `cost_class text?`, `tariff_version text?`, `customer_price_micros bigint`, `promo_micros bigint`, `prepaid_micros bigint`, `grant_id uuid?`, `money_state text`, `created_at`, `updated_at`, `version`.

FK compuesta a Publication; `UNIQUE(publication_id,submission_generation)`. Buckets x|non_x, cuota reserved|consumed|released|reused, dinero not_applicable|reserved|captured|released. CHECK generation > 0 y precio >= 0. USD 0,02 son 20.000 micros; USD 0,25 son 250.000. La cuota se reserva en el ciclo de aceptación. La FK al ciclo y a la asignación impide cargar un destino a otro pagador o período. En X con tarifa comercial, `promo_micros + prepaid_micros = customer_price_micros`, ambos no negativos. Exigir la referencia a la concesión de la misma suscripción si se usa promoción. Fuera de X ambos importes son cero. Un índice único parcial en `publication_id` para `quota_state IN ('reserved','consumed')` impide dos unidades simultáneas del mismo destino. Toda fila `reused` apunta mediante `quota_source_id` y FK compuesta a la reserva original de la misma Publication, espacio, entorno, período y categoría. No encadenar reutilizaciones ni duplicar el contador.

Bloquear la reserva original para liquidar cualquier generación. El primer éxito la convierte en `consumed` una sola vez. Mientras no haya éxito, conservarla en `reserved` si queda alguna generación activa o incierta. Cuando todas terminan sin publicación, convertirla en `released`. Una resolución duplicada o el fallo de otra generación nunca revierte un consumo. Si la reserva quedó liberada, un reintento manual crea otra en el ciclo de su nueva aceptación. Los automáticos usan la misma generación. Las filas históricas `reused` conservan su referencia después de la liquidación.

Cada retry manual incrementa `submission_generation`. Las reservas monetarias de X congelan categoría y tarifa por generación, con aceptación explícita del riesgo en caso de `unknown`. Una edición previa al dispatch ajusta la reserva atómicamente. Una fila cuyo dinero esté capturado o liberado no se reabre. Los ajustes generan movimientos nuevos auditados.

Al aceptar se incrementan reservas de cuota y saldo junto a esta fila, Publication y outbox. Una resolución o un job duplicado compara estado/version antes de capturar o liberar. `unknown` conserva la cuota pendiente y el dinero reservado. Ninguna liberación por error se interpreta como prueba de no publicación. Una evidencia tardía tras liberación requiere ajuste operativo, no un débito ciego.

### 8.11 `commercial_ledger`

Campos: `id`, `workspace_id`, `environment`, `operation_key text`, `entry_type text`, `external_payment_reference text?`, `reservation_id uuid?`, `amount_micros bigint`, `plan_snapshot jsonb?`, `actor_reference text`, `reason text`, `created_at`.

Append-only. Tipos payment_credit|access_activation|addon_activation|pilot_grant|welcome_grant|grant_allocation|reserve|capture|release|adjustment. `UNIQUE(workspace_id,environment,operation_key)` hace idempotente cada movimiento. Índice único parcial global en external_payment_reference para el ingreso de cada pago externo: una referencia canónica con prefijo del procesador solo se registra una vez aunque incluya plan y saldo, en una entrada de pago que conserva el desglose; sus efectos hijos usan operation_keys derivadas sin repetir esa referencia. FK compuesta a reserva cuando exista. Solo el operador registra pagos, activaciones y ajustes. La API y worker registran reservas y outcomes a través del caso de uso transaccional. No guardar tarjetas, secretos ni payloads completos del procesador.

Cuotas consumidas, reservas y saldo son proyecciones verificables del ledger y de las reservas por destino. Una reconciliación compara esas fuentes antes de habilitar escrituras tras restore; jamás acredita de nuevo un pago por recuperar un backup antiguo. La retención comercial se define y publica antes del primer cobro, separada de logs y contenido. Conservar solo identificadores, importes y referencias mínimos para esa retención; el borrado de contenido no borra ni duplica movimientos comerciales. No copiar texto ni media al ledger.

## 9. Restricciones críticas como SQL de referencia

Los fragmentos ilustran obligaciones de las migraciones. No son un archivo ejecutable completo ni declaran tablas ya creadas:

```sql
ALTER TABLE posts
  ADD CONSTRAINT posts_brand_id_unique
  UNIQUE (workspace_id, environment, brand_id, id);

ALTER TABLE social_accounts
  ADD CONSTRAINT social_accounts_tenant_network_unique
  UNIQUE (workspace_id, environment, brand_id, id, network);

ALTER TABLE publications
  ADD CONSTRAINT publications_post_same_tenant
  FOREIGN KEY (workspace_id, environment, brand_id, post_id)
  REFERENCES posts (workspace_id, environment, brand_id, id)
  ON DELETE RESTRICT;

ALTER TABLE publications
  ADD CONSTRAINT publications_account_same_tenant_network
  FOREIGN KEY (workspace_id, environment, brand_id, social_account_id, network)
  REFERENCES social_accounts (workspace_id, environment, brand_id, id, network)
  ON DELETE RESTRICT;

CREATE UNIQUE INDEX publications_one_active_destination
  ON publications (post_id, social_account_id)
  WHERE status IN ('scheduled', 'queued', 'publishing', 'retry_scheduled', 'unknown');

ALTER TABLE publications
  ADD CONSTRAINT published_has_receipt
  CHECK (status <> 'published'
    OR (published_at IS NOT NULL AND
      (external_id IS NOT NULL OR external_url IS NOT NULL
       OR confirmation_evidence IS NOT NULL)));

ALTER TABLE publications
  ADD CONSTRAINT missed_never_dispatched
  CHECK (status <> 'missed'
    OR (missed_at IS NOT NULL AND dispatch_started_at IS NULL));

CREATE UNIQUE INDEX publication_one_active_attempt
  ON publication_attempts (publication_id)
  WHERE outcome IS NULL;
```

Un trigger impide cambiar cuenta y red tras insertar Publication. Solo una edición de PUB-07 anterior al primer claim cambia el contenido o el horario, y exige crear publication_revisions y actualizar content_version en esa misma transacción. Otro valida transiciones y la coherencia de estado de dispatch. No permitir `UPDATE status='pending'` arbitrario desde las herramientas de operación. El modo de repair usa un caso de uso auditado.

## 10. Transacciones de dominio

**Aceptar un Post.** Bloquear derechos comerciales, cuota y Post en ese orden consistente, validar vigencia, saldo, límites, versión, conflictos activos e intención de republish; obtener cuentas y media de la misma marca autorizada; insertar Publications, media efectivas, reservas de uso y movimientos comerciales; fijar submittedAt si aún no existe; insertar eventos y outbox; completar idempotencia; commit. Un destino inválido revierte el lote entero.

**Claim frente a cancel.** Ambos actualizan Publication bloqueada. Cancel requiere estado cancelable y ausencia de claim activo. Claim requiere fecha vencida y CAS sobre versión. Solo uno gana. No mantener el lock durante HTTP. Reprogramar aplica la misma exclusión y exige cero intentos. Al confirmar el cambio se actualizan estado, horario, revisión, versión, `available_at` y outbox en la misma transacción. Invalidar decisiones pendientes que apuntaban a la versión anterior, sin tocar otras cuentas.

**Resultado.** Comparar executionToken e intento; persistir outcome e historial, cambiar estado y versión, liquidar cuota y saldo, registrar movimientos, evento y outbox en la misma transacción siguiendo el orden de bloqueo comercial de aceptación. Respuesta tardía va a evidencia y reconciliación si ya no es el intento activo. first_outcome_at se fija solo al primer published, failed, missed o unknown de esa Publication y nunca se reinicia en retries; permite cohortes de métricas sin doble conteo. error_attribution se limita a platform|provider|account|content.

**Conexión social.** Consumir intento, seleccionar solo cuentas descubiertas, escribir conexiones y cuentas y emitir evento juntos. Persistencia de credencial queda cifrada desde el primer almacenamiento durable.

**Desconexión.** Bloquear cuenta, marcar desconectada, cancelar destinos elegibles y generar eventos. Intentos ya autorizados se siguen hasta un outcome real. No declarar cancelado un envío con resultado desconocido.

## 11. Consultas y estado agregado

GET Post usa una consulta consistente de sus Publications y calcula estado mediante la precedencia exhaustiva del PRD. Devuelve además conteos por estado y flag de atención. No se mantiene un `posts.status` como segunda autoridad. Filtrar por estado de Post usa el mismo predicado; una futura proyección debe conservar esa equivalencia y tolerancia de atraso explícita.

Aplicar workspace, entorno, marcas y cuentas autorizadas antes de paginar o agregar. Los cursores vinculan el ámbito efectivo y los filtros en su firma. Para los listados de una marca, indexar `(workspace_id,environment,brand_id,created_at DESC,id DESC)` en posts y publicaciones. La [migración 0014](../db/migrations/0014_editorial_cursors.sql) añade índices de recorrido por marca y, en entregas de webhook, por receptor. La fecha se trunca al milisegundo en UTC para conservar el orden del cursor. [B5](references/B5.md) documenta los planes medidos.

## 12. Migraciones y datos futuros

Orden previsto:

1. Users y workspaces con bootstrap de operador.
2. Marcas, agentes, claves, permisos de espacio y marca, suscripción, asignaciones, derechos comerciales, auditoría y registro de pagos. Para los espacios ya existentes, crear marcas por entorno de forma explícita antes de dar acceso a los agentes.
3. Conexiones, intentos OAuth, sesiones cortas de conexión, cuentas, permisos de cuenta y excepciones de autonomía. Las FK diferidas o circulares se añaden después de crear ambos extremos.
4. Media con origen y sanitización, Posts y relaciones draft.
5. Publications, revisiones, snapshots de media, cuotas, reservas de uso, intentos, resoluciones, FK diferida e índices de dispatch.
6. Revisores, solicitudes y decisiones de aprobación, idempotencia, eventos, outbox y store del SDK si el spike lo exige.
7. Webhooks, transferencias e historial, rate limits, presupuestos de proveedor y solicitudes de borrado. Instalar schema de jobs por su mecanismo oficial.

Cada cambio tiene migración versionada, prueba de DB vacía y upgrade desde la versión anterior con datos. No editar una migración aplicada. Expandir estados antes de desplegar código que los escribe; contraer solo cuando todos los lectores y workers sean compatibles. Workers deben detenerse durante cambios incompatibles y durante restores.

Una futura plataforma self-serve puede añadir checkout, renovaciones automáticas y membresías sin mover ownership ni reemplazar el registro comercial del MVP. La asistencia IA puede añadir revisiones y sesiones de edición separadas; no reutilizar PublicationAttempt para una llamada a un LLM. Los proveedores y modelos futuros no pertenecen a las tablas de conexiones sociales.
