# Entorno de herramientas sobre Docker Compose

El entorno debe proporcionar el mismo runtime y las mismas comprobaciones a desarrolladores y agentes. Añadimos un servicio de herramientas que extiende el Compose existente, comparte PostgreSQL y conserva dependencias y cachés en volúmenes. La preparación respeta `.env` y mantiene el flujo local como alternativa. Docker Compose y una terminal son el flujo principal, con el editor que prefiera cada desarrollador. La configuración de Dev Containers queda como integración opcional para clientes compatibles.

La imagen incluye Gitleaks en su versión fijada. Dentro del contenedor se ejecuta directamente, porque los directorios temporales de ese contenedor no corresponden a rutas del host de Docker. Esto permite ejecutar `pnpm verify` sin montar el socket de Docker ni crear contenedores anidados. El host conserva el escáner en Docker.

La configuración de construcción se separa de la de ejecución. Dev Containers construye primero la imagen desde el Dockerfile del repositorio y después la abre como imagen existente. Así evita trasladar ese Dockerfile a un directorio temporal externo al contexto de construcción. La limpieza del build conserva la raíz de `dist` y elimina sus contenidos, porque esa raíz es un volumen montado en el contenedor. Nest sigue emitiendo el backend con su metadata de decoradores.

Los comandos de desarrollo aceptan el hostname `postgres` únicamente en el modo declarado por Compose. La creación de bases sigue rechazando producción, servidores arbitrarios y el uso de la misma base para aplicación y pruebas. El usuario `node` ejecuta las herramientas; la entrada privilegiada solo prepara los permisos de sus volúmenes y ajusta el UID cuando el checkout lo requiere.
