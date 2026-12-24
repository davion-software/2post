# Documentación de 2post

Para trabajar en el código, consulta [el entorno local](../README.md), [los límites de arquitectura](ARCHITECTURE.md) y [las decisiones registradas](adr/README.md).

El [modelo de organizaciones, marcas y permisos](adr/0004-organizaciones-y-marcas.md) describe cómo gestionar varios espacios desde una conexión MCP, configurar la autonomía de cada agente y transferir marcas entre una agencia y sus clientes.

El [modelo de publicación multired](adr/0005-publicacion-multired.md) sigue el anuncio de Mamiro desde el borrador hasta el resultado por cuenta en REST y MCP.

La [biblioteca multimedia](adr/0006-biblioteca-multimedia.md) define qué archivos guarda cada marca, cómo copiarlos y cómo contabilizar el almacenamiento.

Los [cambios de la API](API-CHANGELOG.md) indican qué debe adaptar un cliente en cada versión de la referencia.

La [guía de P8](references/P8.md) describe cómo consultar métricas, actuar ante alertas, probar la carga y reconciliar envíos al restaurar PostgreSQL.

La [guía de P7](references/P7.md) reproduce el flujo completo de publicación con el cliente TypeScript y MCP Inspector sobre cuentas simuladas.

La [experiencia de los agentes en MCP](adr/0007-experiencia-mcp.md) muestra cómo seleccionar cuentas, solicitar una aprobación y recuperar resultados en otra conversación.

La [guía ejecutable de P6](references/P6.md) incluye invitaciones, ejemplos cURL y TypeScript, recuperación de eventos y transferencias de marca.

La [guía REST para desarrolladores](adr/0008-integracion-rest.md) sigue una publicación de prueba, la conexión de redes de un cliente y la recepción de webhooks firmados.

La [matriz de P0](references/P0.md) registra las pruebas simuladas de los tres adaptadores. La [guía de P1](references/P1.md) describe identidad, permisos y suscripciones en PostgreSQL. La [guía de P2](references/P2.md) permite probar texto multired y revisión humana. La [guía de P3](references/P3.md) describe la ejecución y la recuperación ante fallos. La [guía de P4](references/P4.md) documenta la primera publicación real de texto en Bluesky, la reconexión y la renovación de la sesión. Ver [arranque y verificación local](../README.md).

1. [PRD](PRD.md): producto, alcance, requisitos con criterios de aceptación, piloto, métricas y roadmap.
2. [TRD](TRD.md): arquitectura, contratos REST y MCP, ejecución, seguridad y operación.
3. [Backend Schema](BACKEND-SCHEMA.md): entidades, relaciones, restricciones, índices y transacciones.
4. [Implementation Plan](IMPLEMENTATION-PLAN.md): fases, dependencias, pruebas y criterios de salida.
5. [Catálogo comercial 1.0](COMMERCIAL-PLAN.md#2-planes-desde-el-lanzamiento), [prorrateos](COMMERCIAL-PLAN.md#ciclos-y-cambios-de-capacidad) y [consumo por destino](adr/0009-consumo-por-destino.md).

El [brief del founder](references/PRODUCT-BRIEF.md) conserva una síntesis del borrador de origen. La [investigación de integraciones](references/INTEGRATION-RESEARCH.md) distingue documentación consultada de soporte comprobado. La [evaluación de Post for Me](references/POST-FOR-ME.md) detalla los límites de X y las pruebas pendientes antes de contratar una integración gestionada.

El PRD fue refinado por un subagente Claude Opus 5.5 con esfuerzo high. La revisión de integración posterior concilió los cuatro documentos y precisó procesamiento asíncrono remoto, evidencia de reconciliación y conservación de intentos terminales.

El founder resolvió las preguntas Q-01 a Q-11 el 2026-10-21 ([PRD §19](PRD.md#19-preguntas-resueltas-y-pendientes)). También aprobó la oferta y el presupuesto inicial de X: USD 50 en créditos, Sandbox con 0 X live y lanzamiento de pago con activación manual. Node.js 24 LTS y carga dinámica del SDK ESM sustituyen la propuesta de convertir todo el proyecto a ESM. La [consolidación previa a P0](adr/0010-consolidacion-tecnica.md) mantiene Fastify tras probar ambos adaptadores con REST, MCP y PostgreSQL. Siguen siendo externos el acceso y los permisos de cada red, la verificación de capacidades de Social SDK, la cuenta de [AWS](references/C2.md) y el dominio de callbacks. Nada de esto impide revisar el diseño, pero sí afirmar soporte live.
