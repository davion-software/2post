# 0019. Piloto en AWS y PostgreSQL privado

**Sustituido el 23 de diciembre de 2026 por el [ADR 0022](0022-railway-para-el-piloto.md).**

Decisión del 16 de diciembre de 2026. Sustituye el [ADR 0018](0018-produccion-unkey.md) y actualiza D-23. El [diseño de C2](../references/C2.md) sigue pendiente de despliegue.

## Motivo

El TRD exige una ruta privada hasta PostgreSQL. La [red interna de Unkey](https://www.unkey.com/docs/compute/networking/private-app-connections) documenta llamadas entre aplicaciones del proyecto. La [integración con PlanetScale](https://www.unkey.com/docs/compute/integrations/planetscale/environment-variables) documenta credenciales y TLS. No pudimos acreditar la ruta privada entre ambas plataformas. El titular decidió volver a AWS para conservar ese requisito.

## Decisión

Usar una VPC en Virginia del Norte con ECS Fargate, Application Load Balancer (ALB), RDS PostgreSQL privado, S3, KMS y Secrets Manager. Conservar la imagen común, los procesos independientes y la autorización REST y MCP de 2post. RDS mantiene PostgreSQL y el encolado transaccional de pg-boss. Reconsiderar Aurora si la carga medida exige otra política de escalado o recuperación. El worker consulta la cola continuamente, incluso sin peticiones de clientes.

Solo el ALB puede acceder al puerto de la API. El [contrato de C1](../references/C1.md) verifica el host canónico y el protocolo HTTPS. Las [cabeceras que documenta el ALB](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/x-forwarded-headers.html) incluyen el protocolo. La aplicación admite la ausencia de `X-Forwarded-Host` y rechaza una discrepancia. Nunca construye el origen de OAuth o WebAuthn a partir de esa cabecera.

## Consecuencias

- Un cambio de dominio exige registrar de nuevo las llaves WebAuthn y autorizar el cliente de Bluesky para el nuevo origen.
- `NODE_ENV=production` indica cómo ejecutar el binario. La activación de Bluesky alojado también exige `TWOPOST_STAGE=production`. El ámbito de cada credencial sigue siendo `test` o `live`.
- El [presupuesto de C2.1](../references/C2.1.md) incluye la salida a internet y los puntos de fallo de la configuración inicial. No se ha contratado capacidad.
- Los adaptadores de objetos y cifrado se incorporarán fuera del dominio. Probar permisos, rotación, borrado y restauración antes de habilitar cuentas reales.
