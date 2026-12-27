# 2post

2post permitirá a profesionales, empresas y agencias gestionar las publicaciones de varias marcas. La primera entrega se centra en la API REST y el servidor MCP para aplicaciones, automatizaciones y agentes de IA. El panel web llegará después y usará la misma API.

La API NestJS/Fastify y el worker se ejecutan por separado. [P1](docs/references/P1.md) incorpora claves persistentes, permisos por espacio, marca y cuenta, consultas REST y MCP y una suscripción compartida. Los adaptadores de X, Bluesky y LinkedIn personal se prueban con HTTP simulado en [P0](docs/references/P0.md). [P2](docs/references/P2.md) permite guardar, validar y aceptar texto por destino en `test`. [P3](docs/references/P3.md) ejecuta esos envíos con pg-boss y un simulador sin llamadas externas. [P4](docs/references/P4.md) añade el piloto local opcional de texto en Bluesky. Se verificaron en la red el consentimiento OAuth, una publicación de texto, la recuperación tras un fallo y la renovación concurrente de la sesión. [P5](docs/references/P5.md) incorpora carga y consulta de imágenes, revisión humana y entrega desde el worker. Se verificó una publicación real de texto con imagen y texto alternativo en Bluesky. [P9](docs/references/P9.md) añade la conexión y publicación en perfiles personales de LinkedIn. [P10](docs/references/P10.md) añade X con saldo por espacio y un presupuesto global. Ambas están probadas solo con HTTP simulado. Las pruebas automatizadas no publican en redes reales.

En el [piloto comercial](docs/references/P1.md#consultar-la-capacidad), REST y MCP muestran la asignación de cada espacio autorizado. El desglose de la suscripción requiere `billing:read` en todos sus espacios. Al reducir capacidad se conservan las cuentas y los archivos. Los pagos se registran manualmente.

Si se pierde la respuesta de una [carga de imagen](docs/references/P5.md), repite la misma clave de idempotencia en REST o MCP para recuperar el archivo sin duplicar la ocupación. También puedes [importarla desde una URL pública](docs/references/P5.md#importar-una-imagen-desde-una-url) y [guardarla en la biblioteca de la marca](docs/references/P5.md#guardar-una-imagen-en-la-biblioteca) para reutilizarla sin que caduque, o [copiarla a otra marca](docs/references/P5.md#copiar-una-imagen-a-otra-marca). Si una red no admite su formato o quieres otro tamaño, [prepara una variante](docs/references/P5.md#preparar-una-variante). La [transferencia de una marca](docs/references/P6.md#operación-del-piloto) se detiene si el destino ya conserva la misma identidad social, incluso desconectada.

El worker agrupa los trabajos de pg-boss por cuenta y comprueba cada revisión antes de enviarla. Las [pruebas de carga](docs/references/P8.md) miden por separado una ráfaga en una cuenta y otra en 500 cuentas.

Al [reintentar un destino](docs/references/P3.md#reintentar-un-destino), REST y MCP comprueban si ya existe otro envío activo o confirmado para el mismo post y cuenta y si la imagen original sigue disponible.

La [migración 0013](db/migrations/0013_credential_image_permission.sql) permite a REST y MCP comprobar el permiso de imagen sin descifrar sesiones. Después de migrar, reinicia el worker con Bluesky habilitado para recuperar los permisos de conexiones existentes. Consulta [cómo interpretar los errores de credenciales](docs/references/P4.md#interpretar-los-errores-de-credenciales).

La [migración 0014](db/migrations/0014_editorial_cursors.sql) añade cinco índices para la paginación editorial de REST y MCP. [B5](docs/references/B5.md) explica las consultas, las pruebas de escala y la comprobación externa pendiente.

[P6](docs/references/P6.md) incorpora webhooks firmados, recuperación de eventos por REST y MCP y transferencia asistida de marcas. La guía incluye clientes de prueba en cURL y TypeScript, un receptor con SQLite y conexión de cuentas para dos clientes de un SaaS. El transporte se verificó con TLS local. Falta validar una publicación programada con un receptor externo y la guía con un integrador independiente.

[P7](docs/references/P7.md) verifica el piloto por MCP con el cliente oficial de TypeScript y MCP Inspector. El catálogo de envío exige que los permisos coincidan en una cuenta autorizada. Las pruebas de conversación distinguen una orden final, una propuesta de borrador y una aprobación humana. Las redes se simulan en estas pruebas. Con el entorno preparado, `pnpm verify:p7` ejecuta Inspector, guarda las trazas y comprueba la generación y compilación de un cliente desde OpenAPI.

[P8](docs/references/P8.md) está en curso. El operador consulta la fiabilidad por entorno y red. El worker informa cada minuto y bloquea la creación social en un entorno en recuperación. Las pruebas de carga y restauración se ejecutan por separado con `pnpm verify:p8:load` y `pnpm verify:p8:restore`. El piloto sigue cerrado al público.

La migración [0024](db/migrations/0024_erasures.sql) habilita el [borrado a solicitud del titular](docs/references/P8.md#borrar-datos-a-solicitud-del-titular). El operador revisa el alcance y confirma por separado. Conserva los comprobantes fuera de la base para reaplicar los borrados tras una restauración.

La migración [0025](db/migrations/0025_post_retention.sql) permite [autorizar el archivo automático](docs/references/P8.md#archivo-automático-de-posts) de un post por REST. El worker retira el contenido 90 días después de que finalice el último destino. Los posts existentes conservan su contenido hasta que el titular lo autorice.

## Ensayo en Railway

[C2.3](docs/references/C2.3.md) explica cómo desplegar PostgreSQL privado, el migrador, el worker y la API en Railway Hobby con datos sintéticos. La [infraestructura como código](.railway/railway.ts) está aplicada en el entorno `staging`. Para ensayarlo en Docker sin acceder a Railway, ejecuta `bash scripts/check-production.sh --small` desde el host.

## Producción

[C1](docs/references/C1.md) prepara una imagen para API, worker y migraciones. Desde el host, `bash scripts/check-production.sh` la comprueba en una red Docker aislada. El piloto real se alojará en Railway, según el [ADR 0022](docs/adr/0022-railway-para-el-piloto.md). Los fallos inesperados pueden enviarse a Sentry, según el [ADR 0025](docs/adr/0025-errores-en-sentry.md). Faltan las copias externas, la custodia de claves y una alerta externa si el servicio deja de responder. [C2](docs/references/C2.md) y [C2.1](docs/references/C2.1.md) conservan el diseño alternativo en AWS.

## Iniciar con Docker Compose

Necesitas Git y Docker con Compose. Abre el checkout en tu editor habitual y ejecuta estos comandos desde la raíz del repositorio. Node, pnpm y las herramientas se ejecutan dentro del contenedor.

```bash
docker compose -f compose.yaml -f .devcontainer/compose.yaml -f .devcontainer/compose.build.yaml up -d --build --wait
docker compose -f compose.yaml -f .devcontainer/compose.yaml exec --user node dev bash
```

Dentro de esa terminal, prepara el entorno e inicia la API y el worker:

```bash
pnpm dev:setup
pnpm dev:doctor
pnpm dev
```

En las siguientes sesiones, repite los dos comandos de Compose y ejecuta `pnpm dev` dentro del contenedor. Repite `pnpm dev:setup` cuando cambien las dependencias o las migraciones. El setup conserva `.env` y los datos existentes.

Desde otra terminal del host, consulta el puerto publicado:

```bash
docker compose -f compose.yaml -f .devcontainer/compose.yaml port dev 3000
```

Abre `http://127.0.0.1:<puerto>/health/live` con el puerto indicado. Docker elige uno libre; puedes fijarlo con `DEVCONTAINER_API_PORT` en `.env`.

La imagen fija Node y pnpm e incluye Git y Gitleaks. El código se monta desde tu checkout: los cambios que guardas con tu editor activan la recarga de los procesos. `node_modules`, `dist` y la caché de pnpm usan volúmenes separados del host. PostgreSQL conserva los datos del Compose existente. Dentro del contenedor, las conexiones usan el servicio `postgres`; las variables de Compose tienen prioridad sobre `.env`.

Para abrir otra terminal en el mismo entorno, repite el comando `exec --user node dev bash`. Allí puedes ejecutar `pnpm verify`, `pnpm dev:doctor` y los demás comandos de pnpm. Gitleaks se ejecuta directamente, sin socket de Docker ni contenedores anidados. Docker administra los servicios desde el host; `db:up` y `db:down` siguen siendo comandos para ese host.

Ctrl+C detiene la API y el worker. Usa `exit` para salir de la terminal del contenedor. Para detener solo el entorno de herramientas desde el host:

```bash
docker compose -f compose.yaml -f .devcontainer/compose.yaml stop dev
```

La preparación de volúmenes ajusta los permisos del usuario `node` al propietario no root del checkout en Linux. No cambia el propietario del código fuente. Si usas varios checkouts, asigna un `COMPOSE_PROJECT_NAME` y un `POSTGRES_PORT` distintos en cada `.env` antes de iniciarlos.

Si cambias la versión de Node, actualiza `.nvmrc`, `.node-version` y el argumento `NODE_VERSION` del Dockerfile. La construcción comprueba la coherencia de ese argumento. pnpm se instala desde `packageManager` en `package.json`. Repite el comando `up -d --build --wait` para reconstruir la imagen.

### Integración opcional con Dev Containers

`.devcontainer/devcontainer.json` permite que un cliente compatible abra el mismo entorno y ejecute la preparación automáticamente. El flujo de terminal funciona directamente con Docker Compose y cualquier editor.

## Preparar el entorno local sin contenedor

Usa Node `24.24.0`, pnpm `10.34.5` y Docker con Compose en Linux, macOS o WSL. Las versiones están fijadas en `.nvmrc`, `.node-version` y `package.json`. Si usas nvm, activa el runtime con `nvm use`.

```bash
pnpm dev:setup
pnpm dev:doctor
pnpm dev
```

`dev:setup` instala las dependencias con el lockfile, crea `.env` si falta, inicia PostgreSQL local, asegura una base de pruebas separada y aplica las migraciones. Puedes repetirlo: conserva `.env`, los datos y las migraciones ya aplicadas. La preparación acepta PostgreSQL local o el servicio `postgres` cuando la ejecuta el Dev Container. Rechaza servidores arbitrarios y `NODE_ENV=production`.

`dev:doctor` comprueba Node, pnpm, dependencias, configuración, puerto de API y conexión a ambas bases. Comprueba Docker en el host o Gitleaks nativo dentro del Dev Container. Usa `pnpm dev:doctor --json` para obtener resultados estructurados. Si pnpm rechaza un runtime incorrecto antes de ejecutar scripts, usa `node scripts/doctor.mjs --json` y activa la versión indicada.

`dev` compila una vez y supervisa un único compilador TypeScript y los procesos de API y worker con recarga. Cada línea identifica el proceso. Ctrl+C cierra los grupos completos de procesos. PostgreSQL permanece disponible; `pnpm db:down` lo detiene y conserva el volumen.

La API escucha por defecto en `http://127.0.0.1:3000`:

- `GET /health/live` confirma que el proceso responde. En el worker, además, que ningún trabajo del bucle lleva más de cinco minutos bloqueado.
- `GET /health/ready` comprueba PostgreSQL y devuelve `503` si no está disponible. La versión del esquema se verifica por separado.

Para usar otro checkout en paralelo, asigna valores distintos de `COMPOSE_PROJECT_NAME`, `POSTGRES_PORT` y `PORT`, y ajusta ambas URLs de PostgreSQL en su `.env`. Cada proyecto de Compose conserva su propio volumen.

Para arrancar procesos sin recarga, usa `pnpm build`, `pnpm start:api` y `pnpm start:worker`. El worker procesa los envíos vencidos de prueba y recupera intentos interrumpidos. Si activas el [piloto de Bluesky](docs/references/P4.md), también procesa los envíos reales pendientes en otra cola.

## Probar identidad y permisos de P1

Con PostgreSQL preparado, `pnpm verify` prueba el alta, la invitación, la autorización por petición y la suscripción con bases temporales. El rol local de pruebas necesita `CREATEDB`. Puedes ejecutar estas pruebas sin configurar claves personales.

Para usar el piloto local, guarda un secreto estable del servidor en el archivo ignorado `.env`. El siguiente comando añade la variable una sola vez, sin imprimirla. Si conservas `P0_TEST_KEY_SHA256` de la prueba anterior, retírala del entorno antes de arrancar. Cambiar el secreto invalida la verificación de todas las claves existentes.

```bash
node --env-file=.env -e 'if (process.env.API_KEY_PEPPER !== undefined) throw Error("API_KEY_PEPPER ya existe"); require("node:fs").appendFileSync(".env", "\nAPI_KEY_PEPPER=" + require("node:crypto").randomBytes(32).toString("hex") + "\n")'
pnpm build
```

En una terminal privada, crea un espacio con el operador. Este ejemplo reutiliza el rol de la base local de desarrollo. La salida contiene `workspaceId`, `subscriptionId`, `test.secret` y `live.secret`. Guarda las claves en un gestor de secretos en ese momento. Quien reciba una invitación solo necesita su clave operativa de prueba.

```bash
printf '%s\n' '{"operation":"bootstrap","email":"owner@example.test","workspaceName":"Davion Software"}' |
  OPERATOR_DATABASE_URL="$(node --env-file=.env -p 'process.env.DATABASE_URL')" pnpm --silent operator
pnpm dev
```

En otra terminal Bash, introduce la clave de prueba sin guardarla en el historial. Desde el host, si la API corre en Compose, sustituye 3000 por el puerto publicado.

```bash
read -r -s -p 'Clave test: ' TWOPOST_TEST_KEY
printf 'Authorization: Bearer %s\n' "$TWOPOST_TEST_KEY" | curl -fsS --header @- http://127.0.0.1:3000/v1/me
unset TWOPOST_TEST_KEY
```

MCP usa la misma cabecera en `http://127.0.0.1:3000/mcp` mediante Streamable HTTP, revisión `2026-07-28`. Invoca `whoami` para comparar el resultado. Sin `API_KEY_PEPPER` en desarrollo se mantienen las rutas de salud y se omiten las de identidad. Consulta la [guía de P1](docs/references/P1.md) para añadir Personal, invitar a un desarrollador y delegar el acceso.

## Probar publicaciones de P2

Con una invitación de prueba, sigue el [primer envío con cURL](docs/references/P2.md#primer-envío-con-curl) o usa [MCP](docs/references/P2.md#continuar-desde-mcp). La API conserva la revisión por cuenta y admite lotes mixtos con [aprobación humana](docs/references/P2.md#revisar-un-lote-con-una-llave-de-acceso). Consulta la [guía de P3](docs/references/P3.md) para seguir el resultado, cancelar, reprogramar y decidir ante un envío incierto.

## Usar Vite+

`vite.config.ts` reúne la configuración de Oxlint, Oxfmt y Vitest. `vite-plus` está fijado mediante el catálogo de `pnpm-workspace.yaml`; ese archivo administra herramientas de un único paquete. No requiere instalar `vp` globalmente.

```bash
pnpm lint
pnpm format
pnpm test
pnpm test:integration
```

Oxlint comprueba también tipos y activa `typescript/no-floating-promises` y `typescript/no-misused-promises`. No admite ignorar una promesa con `void` sin gestionar su rechazo. Oxfmt conserva las convenciones de formato anteriores y excluye artefactos generados y documentos de producto existentes.

`pnpm build` limpia el contenido de `dist` y compila con `nest build`, para conservar la metadata de decoradores. Mantiene la raíz de `dist` porque puede ser un volumen montado. Las pruebas cargan el código compilado mediante el loader nativo de Node, usando `test/helpers/compiled.ts`. Los proyectos Vitest se llaman `unit` e `integration`; `unit` incluye también las pruebas de contrato HTTP.

`pnpm openapi:generate` compila y genera `dist/openapi.json` con las dos rutas de salud y 68 operaciones REST de identidad, administración, publicación, medios, eventos, webhooks y transferencias, además del contrato del receptor. Cada build limpia ese archivo. Con las bases locales preparadas, `pnpm stack:benchmark` compara Fastify y el adaptador Node mediante REST y MCP en puertos efímeros. La prueba usa PostgreSQL y una clave temporal, sin contactar redes sociales.

`pnpm sdk:build` genera el [SDK TypeScript de servidor](sdk/README.md) en `dist/2post-sdk-0.1.1.tgz`. Cada compilación del backend limpia el artefacto anterior. Con PostgreSQL preparado, `pnpm sdk:verify` instala el archivo en un consumidor temporal fuera del repositorio y comprueba los recorridos de publicación y conexión SaaS en `test`. El [consumidor de ejemplo](sdk/test/consumer.mts) usa credenciales efímeras y consentimiento simulado. El paquete se distribuye localmente y sigue pendiente la publicación en un registro.

Con `pnpm sdk:retries`, la [verificación de reintentos](.agents/skills/verify-sdk-retries/SKILL.md) recorre el cliente compilado y comprueba el límite de siete días de las escrituras. `pnpm sdk:verify` contrasta las 68 operaciones de v1 con OpenAPI y comprueba en PostgreSQL la recuperación de escrituras, las transferencias y las altas simultáneas de webhooks. `pnpm sdk:audit` añade las suites de listados, webhooks, publicación y ejecución.

La [colección de Postman](postman/README.md) incluye un entorno vacío y tres carpetas para probar publicaciones y conexiones SaaS en `test`. Con PostgreSQL preparado, `pnpm postman:verify` ejecuta las solicitudes con Newman y contrasta las respuestas con OpenAPI.

`pnpm exec vp check` ejecuta las comprobaciones estáticas de Vite+. Para el flujo completo del repositorio usa `pnpm check` o `pnpm verify`. El servidor de desarrollo del backend se inicia con `pnpm dev` o `pnpm exec vp run dev`.

Los comandos de Vite+ funcionan desde la terminal del contenedor o desde el entorno local. La integración con el editor es opcional.

## Verificar cambios

```bash
pnpm check
pnpm verify
```

`check` compila, ejecuta Oxfmt y Oxlint tipado, comprueba tipos de herramientas y scripts, verifica arquitectura y ejecuta las pruebas unitarias y de contrato.

`verify` añade pruebas de los propios verificadores, integración con PostgreSQL, coherencia de migraciones y escaneo de secretos. Requiere el entorno preparado. CI ejecuta `dev:setup` y `verify` tanto en el host como dentro del contenedor.

También puedes ejecutar cada comprobación:

- `pnpm architecture:check`: límites entre capas y módulos, cobertura de las zonas y ciclos de imports.
- `pnpm architecture:report`: informe completo de Fallow sobre código sin uso, duplicación y complejidad. Conserva las severidades predeterminadas y distingue informes de limpieza de los bloqueos de arquitectura.
- `pnpm tooling:check`: introduce fallos en directorios temporales y comprueba que Oxlint y Fallow los rechazan. Comprueba también una migración ausente, un contrato permitido y una relación entre schemas permitida.
- `pnpm db:check`: compara el esquema con una copia temporal de las migraciones. No escribe en `db/migrations` ni conecta a una base.
- `pnpm secrets:check`: Gitleaks con versión fijada, nativo en el Dev Container o mediante Docker en el host, sobre archivos nuevos y versionados del árbol actual. Respeta `.gitignore`, rechaza archivos `.env` versionados y oculta los valores detectados. `pnpm verify` prueba además la detección con una credencial ficticia en un directorio temporal.

Las pruebas de integración usan `TEST_DATABASE_URL`. `dev:setup` crea esa base incluso si el volumen de Compose ya existía. Las pruebas de datos revierten sus transacciones. Las credenciales de `.env.example` y Compose son exclusivas del desarrollo local.

## Mantener los límites de los módulos

Cada funcionalidad conserva sus casos de uso, contratos y controladores dentro de `src/modules/<nombre>/`. Por ejemplo, `operations` contiene `application/check-readiness.ts`, `interfaces/health.controller.ts` y `operations.module.ts`. La infraestructura PostgreSQL y el puerto común `DatabaseProbe` permanecen compartidos.

Lee [la guía de arquitectura](docs/ARCHITECTURE.md) antes de añadir módulos. Fallow usa dos configuraciones complementarias:

- `.fallowrc.json` comprueba la dirección de dependencias entre capas. Un controlador no puede importar persistencia; dominio y aplicación no pueden importar adapters.
- `.fallow-modules.json` descubre los módulos y prohíbe acceder a sus archivos internos desde otro módulo. Admite contratos `*.contracts.ts` y relaciones entre archivos `*.schema.ts`.

Los mensajes sobre zonas de dominio o contratos vacías indican responsabilidades aún no implementadas. No requieren crear archivos vacíos. Una carpeta nueva de código fuente debe pertenecer a una zona; la comprobación falla si queda fuera.

## Cambiar el esquema

Edita los archivos `*.schema.ts`, ejecuta `pnpm db:generate`, revisa SQL y metadata, y aplica `pnpm db:migrate`. Crea migraciones nuevas para esquemas ya aplicados. La API y el worker no ejecutan migraciones durante el arranque.

La migración inicial crea `users` y `workspaces`. Las migraciones de [P1](docs/references/P1.md) añaden identidad, marcas, cuentas de demostración, auditoría y suscripciones. [0003](db/migrations/0003_text_publishing.sql) incorpora los recursos editoriales de P2. [0004](db/migrations/0004_demo_invitation_policy.sql) conserva las invitaciones existentes y [0005](db/migrations/0005_durable_delivery.sql) añade intentos, eventos, límites y movimientos simulados. [0006](db/migrations/0006_bluesky_pilot.sql) incorpora conexiones, credenciales cifradas y reservas de publicaciones reales. Las escrituras deben actualizar `updated_at` y la versión.

## Trabajar con agentes

[AGENTS.md](AGENTS.md) indica las fuentes y comprobaciones por tarea. Las skills de Fallow están disponibles en `.agents/skills/`; necesitan las dependencias instaladas. `.codex/config.toml` registra el servidor MCP de Fallow para proyectos de confianza en Codex. El uso por CLI funciona sin activar ese servidor. La CI aplica las verificaciones con independencia del agente o editor.

El [mapa de arquitectura](docs/ARCHITECTURE.md) describe ownership y contratos. Las [decisiones](docs/adr/README.md) explican la composición del backend y la conservación del compilador de Nest junto a Vite+.

## Documentación del producto

- [Prioridad de redes y tipos de cuenta](docs/PRD.md#prioridad-de-las-integraciones)
- [Formatos de publicación por red](docs/PRD.md#formatos-de-publicación-por-red)
- [Modelo de publicación multired y ejemplo de Mamiro](docs/adr/0005-publicacion-multired.md)
- [Biblioteca multimedia por marca](docs/adr/0006-biblioteca-multimedia.md)
- [Experiencia de los agentes en MCP](docs/adr/0007-experiencia-mcp.md)
- [Integración REST para desarrolladores](docs/adr/0008-integracion-rest.md)
- [Organizaciones, marcas, cuentas y permisos](docs/adr/0004-organizaciones-y-marcas.md)
- [PRD](docs/PRD.md)
- [TRD](docs/TRD.md)
- [Backend Schema](docs/BACKEND-SCHEMA.md)
- [Implementation Plan](docs/IMPLEMENTATION-PLAN.md)
- [Catálogo comercial 1.0](docs/COMMERCIAL-PLAN.md#2-planes-desde-el-lanzamiento) y [primer cambio de código](docs/IMPLEMENTATION-PLAN.md#primer-cambio-de-código)
- [Unidad de facturación por destino](docs/COMMERCIAL-PLAN.md#unidad-de-facturación) y [evaluación de Post for Me](docs/references/POST-FOR-ME.md)
- [Índice y fuentes](docs/README.md)

El lanzamiento previsto usa cobro externo y activación manual. La producción prevista se aloja en Railway.
