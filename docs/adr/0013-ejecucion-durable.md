# 0013. Ejecución durable en el simulador

Una cola puede entregar el mismo mensaje varias veces. PostgreSQL conserva la revisión, la generación de envío y el único intento activo por cuenta. El mensaje de pg-boss identifica espacio, entorno, publicación y versión. No transporta texto ni credenciales.

El scheduler busca intenciones vencidas según el reloj de PostgreSQL. Al encolar, registra la señal en la misma transacción que el job. Puede reconstruir una salida ausente o volver a señalar trabajo sin reclamar después de diez segundos. Cada consumidor bloquea la publicación y vuelve a comprobar su versión, fecha, cuenta y estado. Una reprogramación vuelve obsoleto al trabajo anterior.

Cuando un lote incluía varios trabajos de la misma cuenta, los consumidores que encontraban un intento activo podían terminar sin enviar. La siguiente oportunidad dependía de la recuperación de señales. Por eso el scheduler usa el ID de cuenta como grupo de pg-boss y el worker pide un trabajo activo por grupo. pg-boss elige primero ocho candidatos y después aplica el límite de grupo. Para evitar que una sola cuenta ocupe los ocho puestos, en cada ciclo del scheduler los primeros trabajos de cada cuenta tienen prioridad cero, los segundos reciben −1 y así sucesivamente. La posición se calcula por fecha de disponibilidad e ID dentro de las cien filas seleccionadas. El bloqueo de la cuenta y el índice único de intentos abiertos siguen protegiendo la ejecución entre procesos y los trabajos anteriores sin grupo. Esta agrupación no garantiza un orden estricto de publicación.

La preparación dura como máximo 120 segundos. Un token privado permite marcar el inicio del envío una sola vez. Esa transacción debe confirmarse antes de llamar al simulador. Recuperar una preparación abandonada es seguro. Pasados tres abandonos consecutivos se detiene el trabajo. Tras la marca, una caída sin prueba de resultado lleva a `unknown`. Una referencia persistida habilita consultas de lectura durante cinco minutos. El plazo de una llamada es de 30 segundos. Solo el rechazo con evidencia de no escritura admite hasta cuatro reintentos automáticos.

Las decisiones y la evidencia tardía se añaden al historial de eventos. Una confirmación tardía puede resolver la generación incierta actual. El resultado original del intento se conserva. La generación siguiente requiere una nueva autorización y queda protegida de respuestas antiguas.

El simulador usa un libro de movimientos separado para ensayar el consumo sin tocar las suscripciones. Cada reserva pertenece a su ciclo original. X registra coste por intento de proveedor y conserva reservas monetarias por generación. Las otras redes comparten una unidad por publicación, incluso al reintentar con riesgo. Esta separación permite inyectar límites y caducidades sin exponer al cliente una forma de alterar su saldo real.

La [guía operativa](../references/P3.md) explica los permisos, las acciones y las restricciones del piloto.
