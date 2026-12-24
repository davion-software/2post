# 0025. Sentry recibe solo errores saneados

Decisión del 24 de diciembre de 2026. Cierra la elección pendiente en el [ADR 0010](0010-consolidacion-tecnica.md). La [guía C2.3](../references/C2.3.md#errores-en-sentry) explica cómo activarlo.

La API y el worker envían a Sentry los fallos inesperados y la alerta `early_dispatch`. Los registros de Pino y las métricas no cambian. No se envían trazas, registros ni perfiles: consumirían memoria del worker y podrían incluir SQL, direcciones o texto de clientes.

## Por qué `@sentry/core` y no `@sentry/node`

`@sentry/node` 11.28.0 instala la CLI de Sentry y herramientas de compilación como dependencias de producción, y ocupa el doble de memoria al cargarse. Su versión 11 también recoge por defecto cabeceras, cuerpos y consultas. Con `@sentry/core` usamos el formato, la lectura de pilas y el transporte con límites, sin instrumentación automática.

El evento se construye desde cero con valores permitidos. El error original nunca llega al SDK, así que un campo nuevo en una excepción ajena no puede filtrarse. A cambio, Sentry muestra el tipo, el código y la pila, pero nunca el mensaje.

## Consecuencias

- Solo se activa con `SENTRY_DSN` y `TWOPOST_STAGE`. El desarrollo local y las pruebas nunca envían.
- Un mismo error produce un evento aunque pase por varios registros. Un fallo repetido vuelve a enviarse a los 15 minutos, porque una caída de PostgreSQL falla en cada ciclo y agotaría la cuota. El recuento de Sentry no mide la frecuencia real: usa los registros.
- **Un fallo anterior a la activación no llega a Sentry.** Incluye una configuración inválida, un módulo que no carga o la falta de memoria. Aparece solo en los registros del proceso. El migrador y el operador tampoco envían.
- Con Sentry activo, un error sin gestionar imprime su tipo, código y posición en vez del mensaje original. El proceso termina con código 1 en dos segundos como máximo.
- El cierre espera el envío hasta 1,5 segundos, después de la cola y PostgreSQL. `RuntimeModule` lo hace porque Nest cierra los módulos globales al final.
- Sentry no detecta que un proceso haya dejado de responder. La alerta externa que exige el [ADR 0022](0022-railway-para-el-piloto.md) sigue pendiente.

Los sourcemaps se enlazan por Debug ID, que depende del contenido. La imagen no contiene mapas, CLI ni tokens, y el operador sube los mapas desde su equipo.
