# 0026. Variantes de imagen de una sola generación

Decisión del 24 de diciembre de 2026. Completa el [ADR 0006](0006-biblioteca-multimedia.md) y el requisito [MED-09](../PRD.md#76-media-med). La [guía de P5](../references/P5.md#preparar-una-variante) explica el uso.

Una variante es otra fila de `media_assets` con `source_media_id` y los cambios pedidos en `transform`. El servidor reconoce una variante por esa fila. El cliente no puede declararla ni ocultarla.

## Decisiones

- **Una variante no puede ser el origen de otra.** La persona que revisa compara siempre con la imagen que se cargó. Además, encadenar variantes acumularía pérdidas de compresión y complicaría la conservación y las copias. El error indica el ID de la imagen original.
- **Solo se hace lo pedido.** Una carga demasiado pesada [se reduce sola](0021-reduccion-automatica-de-imagenes.md). Una variante falla con `413 media_too_large`, porque su autor eligió las dimensiones. Si supera el límite de una red, sí se prepara la copia automática, con su aviso.
- **La transparencia no se pierde sin permiso.** Convertir a JPEG exige `background` si algún píxel es transparente. Un canal alfa opaco, habitual en capturas de pantalla, no cuenta.
- **PNG a WebP usa compresión con pérdida, con calidad 92.** Quien convierte busca un archivo más ligero. Un WebP sin pérdida conserva ese modo al reducirse.

## Revisión

Cada destino guarda la huella del resultado y la de la imagen de partida. Un envío nuevo, un reintento o una reprogramación con una variante exige aprobación, aunque el agente tenga autonomía `direct`. Si un lote contiene una variante, se revisa completo. Hay dos excepciones:

- Cancelar no la exige, porque no envía nada.
- Resolver un resultado `unknown` con una clave administrativa tampoco. Esa acción ya requiere que una persona acepte el riesgo de duplicado, y los bytes se aprobaron antes.

## Consecuencias

La imagen de partida se conserva mientras exista una variante suya, con el motivo `variant`. Ambas descuentan almacenamiento. Copiar una variante a otra marca incluye su origen o se rechaza. La transferencia de una marca lleva las dos.

Una persona puede descargar una variante y cargarla como imagen nueva. En ese caso 2post no conoce su origen y no exige revisión.
