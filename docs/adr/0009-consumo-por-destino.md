# 0009. Consumo por destino confirmado

Decisión de diseño del 2026-12-15. Pendiente de implementación.

## Qué determina el consumo

Un [Post multired](0005-publicacion-multired.md) puede llegar a una cuenta, fallar en otra y quedar pendiente en una tercera. Cobrar por Post ocultaría esa diferencia. Contar intentos haría que la factura dependiera de cuántas veces se recupera el worker o de qué proveedor se eligió para una cuenta.

La unidad del [plan comercial](../COMMERCIAL-PLAN.md#unidad-de-facturación) se identifica con la `Publication` del destino. Una confirmación consume su reserva, aunque llegue al ciclo siguiente. El entorno, el espacio propietario, la asignación y el período se fijan al aceptar el envío. El canal de entrada, el agente y el pagador no cambian la imputación.

## Tres cantidades que se deben poder explicar

1. **Capacidad comercial.** Las cuentas activas ocupan plazas. Cada destino aceptado reserva una unidad en el cupo general o en el límite de seguridad de X. Ambos son excluyentes. Los permisos de una agencia no duplican plazas ni capacidad.
2. **Saldo de X.** Cada publicación confirmada en X consume el importe mostrado y aceptado. Un reintento automático reutiliza la misma reserva. Si una persona autoriza expresamente otro envío con riesgo de duplicado desde `unknown`, se conserva el posible cargo anterior y se muestra el nuevo antes de aceptar. Ambas generaciones podrían confirmarse. La cuota de seguridad sigue contando una sola Publication.
3. **Coste de operación.** Cada proveedor puede cobrar intentos, operaciones auxiliares o un mínimo por período. Se concilian aparte. El [análisis de Post for Me](../references/POST-FOR-ME.md) muestra por qué una liberación del proveedor, por ejemplo tras un timeout, no acredita que el destino siga sin publicar.

## Caso de control al cambiar de ciclo

Una suscripción se activa el 15 de diciembre a las 14:00 UTC. Su primer ciclo termina el 15 de enero a las 14:00 UTC. Personal recibe cinco publicaciones y consume tres. El 31 de diciembre se aprueba un lote para el 16 de enero que incluye Bluesky, LinkedIn y X con enlace. El 1 de enero no se reinicia ninguna cuota.

| Momento                                                             | Confirmadas del primer ciclo | Reservadas del primer ciclo | Disponibles del primer ciclo | Saldo de X asociado al lote |
| ------------------------------------------------------------------- | ---------------------------: | --------------------------: | ---------------------------: | --------------------------- |
| Antes de aprobar                                                    |                            3 |                           0 |                            2 | Sin reserva                 |
| Tras aprobar                                                        |                            3 |                           2 |                            0 | USD 0,25 reservados         |
| El 16 de enero, LinkedIn confirma, Bluesky falla y X queda incierto |                            4 |                           0 |                            1 | USD 0,25 reservados         |
| X confirma y se repite el mismo evento                              |                            4 |                           0 |                            1 | USD 0,25 consumidos una vez |

La unidad devuelta queda en el período cerrado. Si el cliente reintenta Bluesky manualmente en enero, se comprueba el derecho vigente y se reserva en el segundo ciclo. El saldo comprado de X se conserva entre ciclos y el bono de bienvenida se concede una sola vez. El resto del lote permanece intacto.

Los criterios E2E-38 y E2E-39 del [PRD](../PRD.md) deben comprobar la paridad de REST y MCP y las carreras al reservar la última unidad. La [persistencia](../BACKEND-SCHEMA.md#810-publication_usage_reservations) conserva la reserva de origen cuando varias generaciones pueden resolver el mismo destino.
