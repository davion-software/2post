# 0012. Aceptación y revisión de publicaciones en pruebas

REST y MCP deben reconocer la misma intención incluso si el proceso pierde la respuesta después de confirmar la transacción. La selección por red puede cambiar y las claves de agente permiten iniciar una revisión. Ninguna de esas claves puede decidir por una persona.

## Decisión

Ambos clientes usan el mismo contrato y servicio de publicación. Se bloquea la intención por espacio y clave de idempotencia. El piloto serializa las escrituras editoriales de cada espacio y vuelve a comprobar identidad y concesiones antes de aceptar. La transacción guarda la respuesta, el Post, los destinos, la revisión de cada publicación y su entrada de salida. Una solicitud pendiente solo guarda la intención revisable y el borrador. Una decisión humana favorable crea el trabajo en la transacción que cierra la solicitud.

Se guardan los campos de contenido editable y las variantes por red como JSON validado para distinguir ausencia y valores vacíos. Las cuentas y los destinos tienen claves foráneas compuestas por espacio, entorno y marca. El Post se borra retirando su contenido y conservando su identidad para el historial de solicitudes. Las instantáneas no se reconstruyen a partir del contenido editable.

El operador vincula cada revisor a una marca. La llave pública se conserva en el registro del revisor. La pantalla local exige WebAuthn con verificación de usuario antes de mostrar contenido y ante cada decisión. El segundo desafío se vincula a la identidad que vio el lote, la decisión, el motivo, la solicitud y el hash de su revisión. No se aceptan decisiones por clave de API.

## Consecuencias

La primera entrega cubre únicamente texto en `test`. La [guía de P2](../references/P2.md) describe el recorrido. El piloto conserva la serialización de escrituras por espacio. Antes de abrir el servicio a terceros se deben limitar el almacenamiento de desafíos caducados y validar el origen HTTPS de [C1](../references/C1.md) en el dominio definitivo de WebAuthn. P3 incorpora la entrega de los trabajos y la recuperación de fallos.

## Actualización de B5

Los seis listados editoriales que paginaban en memoria pasan a PostgreSQL. La fecha se trunca a milisegundos en UTC antes de desempatar por ID porque los cursores existentes reflejan la precisión de JavaScript. Ordenar por los microsegundos almacenados podía saltar o repetir filas al continuar una página anterior. Se conservan las firmas y se valida el ancla con los permisos y filtros vigentes. Los [planes de consulta de B5](../references/B5.md) justifican los índices de expresión.

El worker procesa la caducidad en lotes y omite filas bloqueadas. Listar aprobaciones ya no bloquea el conjunto completo. Cada candidata pendiente sigue sujeta a la revalidación de la intención con las credenciales del solicitante.
