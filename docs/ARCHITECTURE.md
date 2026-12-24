# Mantener los límites del backend

2post tiene un paquete TypeScript con procesos de API y worker y un [comando privado de operador](references/P1.md). REST y MCP usan la misma identidad y consultan los permisos efectivos en cada petición.

## Ubicar una funcionalidad

Coloca cada funcionalidad en `src/modules/<nombre>/`. Incorpora únicamente las capas que tengan código:

- `domain/` contiene reglas y estados de negocio independientes de infraestructura.
- `application/` contiene casos de uso y los puertos que necesitan.
- `interfaces/` convierte solicitudes REST o MCP en llamadas a casos de uso.
- `adapters/` implementa los puertos específicos de esa funcionalidad.
- `<nombre>.contracts.ts` publica los tipos y puertos que pueden consumir otros módulos.
- `<nombre>.module.ts` compone providers de Nest con los casos de uso del módulo.

`operations` es el ejemplo existente: su controlador y `CheckReadiness` están dentro del módulo. Sus esquemas Zod de respuesta viven en la interfaz y se reutilizan al generar OpenAPI. La instrumentación de HTTP y PostgreSQL permanece en el bootstrap y el adaptador. Los casos de uso, el dominio y los contratos mantienen fuera las dependencias de MCP, OpenTelemetry y pg-boss. El módulo de identidad registra el controlador local al configurar `API_KEY_PEPPER`. El [ADR 0011](adr/0011-identidad-y-suscripciones.md) explica los límites entre operación privada, credenciales y suscripción. La carga asíncrona del SDK directo en `src/adapters/social-sdk/` conserva el import nativo de ESM en API y worker. Los clientes de red solo se construyen dentro de pruebas con transporte simulado. Crea sus contratos cuando exista un consumidor real.

La [aceptación de P2](adr/0012-aceptacion-y-revision.md) utiliza contratos compartidos de publicación. El dominio calcula contenido, horarios, costes simulados y estados. El adaptador de PostgreSQL coordina la transacción y las credenciales. La pantalla de revisión usa un controlador separado de REST y MCP.

El [ADR 0013](adr/0013-ejecucion-durable.md) detalla la entrega mediante pg-boss. El worker compone el simulador y el adaptador de persistencia. La API escribe en el outbox dentro de la transacción editorial. El [ADR 0014](adr/0014-bluesky-local.md) describe la cola independiente del piloto de Bluesky y la gestión de credenciales entre API y worker. El [ADR 0023](adr/0023-linkedin-personal.md) generaliza ese cliente para cada red e incorpora LinkedIn personal. El [ADR 0024](adr/0024-prepago-y-presupuesto-de-x.md) añade X y sus límites de gasto.

## Compartir infraestructura

El pool PostgreSQL, migraciones y futuros jobs o almacenamiento común viven en `src/adapters/`. Configuración y logs viven en `src/config/` y `src/observability/`. Solo `src/observability/sentry.ts` usa el SDK de Sentry, según el [ADR 0025](adr/0025-errores-en-sentry.md). `src/application/ports/database-probe.ts` contiene el puerto compartido de disponibilidad.

`src/bootstrap/`, `src/entrypoints/` y los módulos raíz hacen la composición entre funcionalidades e infraestructura. Los contratos de negocio no publican tipos del ORM, Nest ni SDKs externos.

Una relación FK entre archivos `*.schema.ts` puede referenciar el schema de otro módulo. Esa excepción no permite que un caso de uso o controlador acceda al schema directamente. El código de negocio de un módulo consume contratos de otros módulos; la composición raíz conecta las implementaciones.

## Comprobar la dirección de dependencias

Ejecuta `pnpm architecture:check`. El comando aplica dos análisis de Fallow sobre el mismo código:

1. `.fallowrc.json` define las capas y sus dependencias permitidas. Prohíbe imports desde controladores a persistencia y desde aplicación o dominio a adapters. Exige clasificar los archivos fuente y detecta ciclos.
2. `.fallow-modules.json` descubre los hijos de `src/modules/` como zonas separadas. Prohíbe imports entre sus archivos internos. Distingue contratos, schemas e infraestructura compartida.

Ambos análisis aíslan la [configuración de Railway](../.railway/railway.ts) en la zona `deployment`. La infraestructura y el backend intercambian configuración por variables de entorno, sin importar código entre ambos.

Las restricciones sobre paquetes externos, como Nest y Drizzle dentro de aplicación, se comprueban también con Oxlint. Incluye las futuras carpetas de dominio y los contratos al ampliar la configuración.

Para inspeccionar la asignación real de zonas, ejecuta:

```bash
pnpm exec fallow list --boundaries
pnpm exec fallow --config .fallow-modules.json list --boundaries
```

`pnpm tooling:check` prueba violaciones de capas, imports internos entre módulos, ciclos y archivos sin clasificar. También verifica que los contratos y las relaciones entre schemas sigan permitidos. Las pruebas trabajan en directorios temporales.

Fallow conserva sus severidades predeterminadas. El análisis semántico adicional de Fallow permanece desactivado; Oxlint tipado y TypeScript ya comprueban tipos. Los informes de duplicación y complejidad se consultan con `pnpm architecture:report`. Revisa cada hallazgo antes de eliminar código que Nest pueda utilizar por reflexión.
