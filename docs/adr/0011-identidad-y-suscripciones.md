# 0011. Identidad persistente y suscripciones del piloto

El piloto necesita que una sola conexión MCP vea varios espacios y pierda acceso a uno de ellos al retirar un permiso. Una clave asociada directamente a una lista fija de marcas obligaría a redistribuir credenciales con cada cambio.

## Decisión

Un agente pertenece a un espacio de origen y a un entorno. Su administrador rota las claves. Cada propietario decide qué permisos otorga al agente por ID. Las delegaciones de agencia conservan el vínculo al permiso de origen. En cada petición REST y MCP se verifica la clave y se consulta la vigencia de la cadena de permisos en PostgreSQL. La sesión del cliente carece de autoridad propia.

El servidor conserva un HMAC con un secreto fuera de PostgreSQL. Solo devuelve la clave completa al emitirla. La versión inicial usa un único secreto de servidor identificado por `v1`. Para rotarlo sin interrumpir el acceso hará falta admitir dos versiones durante la transición.

El [operador](../references/P1.md) usa un proceso puntual y acceso a PostgreSQL para crear titulares y registrar movimientos. El piloto local reutiliza el rol de desarrollo. Antes de desplegar hay que separar los permisos de base de datos para migraciones, operación y ejecución de la API. El nombre de una variable de entorno por sí solo no garantiza ese aislamiento.

Para este piloto cada titular tiene una suscripción compartida. La clave de administración de un espacio sigue limitada a ese espacio. El primer espacio recibe la capacidad inicial, los siguientes empiezan sin asignación y el operador puede repartirla. Las claves foráneas exigen que cada espacio y su suscripción compartan propietario. Una delegación de agencia conserva la asignación del propietario.

Los movimientos manuales serializan la comprobación de referencias y del fondo común dentro de una transacción. Esta decisión simplifica los reintentos y evita comprometer dos veces el mismo presupuesto con el volumen de altas del piloto. La reserva por destino y el reparto comparten el bloqueo de la suscripción y el cálculo del aniversario. Así, una liquidación tardía actualiza la reserva original sin modificar el cupo recién abierto.

## Capacidad compartida tras una reducción

Reducir el límite puede dejar cuentas activas o bytes comprometidos por encima de la nueva asignación. Comprobar únicamente el margen local permitiría gastar de nuevo esa capacidad desde otro espacio. La API bloquea la suscripción antes de comprobar el margen común y reservar una plaza o más bytes. Una reducción de plazas no autoriza retirar bytes comprometidos, ni a la inversa.

Los totales contratados también revelan decisiones de compra. Solo se incluyen cuando los permisos de lectura comercial cubren todos los espacios de la suscripción. La comprobación se repite por petición, incluso en una conexión MCP abierta. Una nueva asignación sin capacidad también cuenta para esta comprobación.
