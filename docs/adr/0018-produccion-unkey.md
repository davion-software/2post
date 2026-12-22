# 0018. Origen público de 2post y despliegue en Unkey

**Sustituido el 16 de diciembre de 2026 por el [ADR 0019](0019-piloto-aws.md).** El contrato vigente está en [C1](../references/C1.md).

## Decisión original

Alojar la API y el worker como dos aplicaciones de Unkey Compute en un proyecto, inicialmente en Virginia del Norte. Mantener una URL HTTPS canónica para REST, MCP, OAuth y WebAuthn. Esta decisión actualiza D-23 y amplía el [cliente local de Bluesky](0014-bluesky-local.md). [C2](../references/C2.md) describe las dependencias que faltan antes del primer despliegue.

El gateway termina TLS. La API exige la coincidencia de `Host`, `X-Forwarded-Host` y `X-Forwarded-Proto` con la configuración de origen y rechaza un `Origin` diferente. La excepción de salud admite sondas internas. La aplicación obtiene los enlaces, la identidad OAuth y el dominio de las llaves de acceso de la configuración. Solo el gateway debe poder alcanzar el puerto de la aplicación. Las cabeceras por sí mismas no autentican al proxy.

Conservamos la autenticación de 2post y el ámbito de cada clave en PostgreSQL. Sustituirlos por una política de claves del gateway exigiría resolver la revocación, las delegaciones entre espacios y la paridad REST y MCP en dos sistemas. Los metadatos OAuth, el callback y la revisión humana necesitan mecanismos diferentes de la clave de API.

## Consecuencias

- Las credenciales WebAuthn de localhost no son válidas para el dominio público. El operador registra llaves nuevas. Bluesky necesita una autorización nueva para su identidad HTTPS.
- El [registro del gateway](https://www.unkey.com/docs/compute/observe/requests) incluye la ruta. El enlace alojado usa el fragmento de la URL. La página lo elimina del historial y manda el token en el cuerpo de una petición al mismo origen. Deshabilitar la captura de cuerpos, cabeceras y consultas es parte del despliegue.
- El worker requiere una instancia continua. Publicar una versión de la API y arrancar un worker con acceso a datos reales son operaciones diferentes. Una copia de prueba o una versión anterior con procesos vivos nunca debe ejecutar trabajo real sin control.
- La persistencia, los respaldos y la custodia de las claves necesitan servicios y pruebas propios. No se introduce un proveedor de infraestructura en el dominio.
