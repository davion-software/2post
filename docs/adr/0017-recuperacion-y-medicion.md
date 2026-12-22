# 0017. Medición y recuperación del piloto

Decisión del 16 de diciembre de 2026 para [P8](../references/P8.md).

## Conservar la cohorte

Un reintento manual aumenta la generación y puede borrar el horario vigente. Una respuesta tardía puede convertir un resultado incierto en éxito. Guardamos la fecha del primer resultado en la publicación y la hora programada en cada intento. La consulta de operación lee una instantánea consistente de PostgreSQL. Si contásemos las transiciones de OpenTelemetry como publicaciones, una misma intención podría aparecer dos veces.

El operador y el worker comparten la consulta. Los resultados agregados salen por una operación privada y por logs. Una credencial de cliente carece de acceso a las métricas de otros espacios.

## Separar alertas y estadísticas

Una omisión puede pertenecer a la cohorte de 28 días aunque ya se haya investigado. Un adelanto sin revisar requiere atención aunque ya no aparezca en los percentiles de siete días. Se conserva el hecho en el historial y se registra su acuse en auditoría. La identidad del intento o del evento permite detectar incidentes posteriores de la misma publicación. La consulta periódica solo agrega los intentos de los destinos que afectan a la ventana o siguen inciertos. Para esos destinos necesita también los intentos antiguos, porque el primer envío puede preceder a la ventana.

## Restaurar con la creación social detenida

Después de recuperar una copia, el servidor puede encontrar una publicación pendiente que el proveedor ya recibió. La idempotencia de REST y MCP solo cubre las intenciones que sobrevivieron a la restauración. Una clave perdida en la ventana del incidente podría crear una intención nueva.

Con los procesos detenidos, el operador abre una sesión por entorno. Una transacción aísla las publicaciones que pudieron salir, cierra los intentos abiertos como inciertos, invalida aprobaciones de cambios y conserva reservas. Mientras la sesión siga abierta, el worker no puede reclamar, enviar ni recuperar esas publicaciones. REST permite resolver con evidencia. La reanudación exige cero resultados inciertos y una referencia de revisión externa. Una solicitud repetida con el mismo identificador y datos devuelve la sesión existente.

El sistema no puede reconstruir escrituras ausentes. Antes de liberar la sesión hay que comparar con los comprobantes externos, revisar programaciones futuras, claves, permisos y callbacks y reconstruir los movimientos perdidos. El bloqueo de creación social no detiene toda la API ni la entrega de webhooks. Por eso el aislamiento de red y la parada de procesos son condiciones previas del procedimiento.
