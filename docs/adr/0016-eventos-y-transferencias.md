# 0016. Eventos firmados y entrega de una marca

Aceptada para el piloto local el 16 de diciembre de 2026.

## Entrega de eventos

El worker social puede caer justo después de confirmar una publicación y el servidor del cliente puede fallar después de guardar el evento. PostgreSQL guarda la transición, el cuerpo JSON exacto y una fila de entrega por receptor activo en una transacción. Una inserción en bloque evita una segunda cola entre la confirmación y la distribución. El coste de escritura crece con el número de receptores de la marca. Conviene medirlo antes de aumentar ese límite en un servicio alojado.

El worker de webhooks reserva trabajo durante 30 segundos con `SKIP LOCKED` y registra los intentos. Hay cuatro huecos. Cada espacio compite con su entrega más antigua y las que ya tiene en curso le restan turno. Un receptor lento ocupa su hueco sin detener los demás. Ordenar solo por antigüedad dejaba esperando a todos los espacios detrás de uno con muchas entregas atrasadas. Ejecuta la petición fuera de la transacción, con una nueva comprobación del permiso original antes de conectar. El control de versión evita que un intento antiguo sobrescriba el resultado de otro. Repetir tras una caída puede duplicar la notificación. La [bandeja del ejemplo](../../scripts/examples/receiver.mts) deduplica por ámbito e ID y descarta versiones anteriores. Solo la cola social ejecuta publicaciones.

La posición creciente ordena la lectura, pero PostgreSQL puede confirmar las inserciones en otro orden. Los emisores toman un bloqueo asesor compartido por espacio y entorno antes de asignar la posición. La lectura paginada toma el exclusivo en orden estable antes de consultar. De este modo el lector espera las escrituras anteriores sin serializar entre sí a los productores. La ventana pública de 30 días es independiente del historial de intentos.

## Claves y transporte

El piloto deriva una clave de cifrado por receptor, entorno, espacio y marca mediante HMAC sobre un dominio separado de `API_KEY_PEPPER`. Guarda el secreto con AES-256-GCM. El secreto se necesita para volver a firmar los reintentos. La rotación mantiene dos firmas durante 24 horas. Cambiar la raíz sin migrar los cifrados interrumpe las entregas. Para el servicio alojado queda pendiente separar la raíz en un gestor de claves y ensayar su sustitución.

La resolución de un nombre público puede cambiar. El transporte exige HTTPS, comprueba todas las direcciones y conecta a una IP validada preservando el host y la verificación del certificado. Se descartan las redirecciones. El criterio conservador se apoya en la [guía de OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html) y los registros de direcciones especiales de IANA para [IPv4](https://www.iana.org/assignments/iana-ipv4-special-registry/iana-ipv4-special-registry.xhtml) e [IPv6](https://www.iana.org/assignments/iana-ipv6-special-registry/iana-ipv6-special-registry.xhtml).

## Transferencia asistida

Cambiar el espacio en las filas existentes mezclaría la auditoría, las credenciales y el consumo de dos titulares. La propuesta congela la marca, identifica el inventario por un hash y crea una marca inaccesible con el mismo linaje. Ambos titulares intervienen con credenciales administrativas de su entorno. El operador vuelve a comprobar sus autorizaciones, el inventario y la capacidad de destino. La fase de preparación copia los contenidos con nuevos IDs. Se conserva un resumen de integridad de la copia y se compara antes de activarla.

La identidad externa es única por espacio, entorno y red, incluso en cuentas desconectadas. Reutilizar una fila histórica al devolver una marca mezclaría dos historiales. Comprobamos las identidades antes de congelar, al aceptar y al preparar. La restricción de PostgreSQL cubre una colisión durante la inserción. El error solo indica el conflicto y permite abortar la transferencia pendiente.

El piloto reanuda por fases. Una interrupción durante la copia revierte la transacción completa y obliga a repetir esa fase. Se puede abortar antes de activar. El cierre retira permisos y conexiones, cancela pendientes, ajusta reservas y activa una única marca en una transacción. El historial de origen conserva el consumo y los comprobantes. El destino recibe borradores, medios retenidos e historial editorial. Las variantes y programaciones anteriores requieren revisión y nueva selección de cuentas. El [procedimiento de P6](../references/P6.md) incluye recuperación, límites de la copia y comprobaciones.
