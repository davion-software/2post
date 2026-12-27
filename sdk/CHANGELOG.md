# Historial de cambios

## 0.1.1

El cliente comprueba el tiempo acumulado antes y después de cada espera para evitar repetir escrituras cuando caducan los recibos. Se actualizó el contrato a OpenAPI 0.3.1. La guía explica cómo recuperar el identificador de un webhook si se pierde el secreto inicial.

## 0.1.0

Primera entrega local del cliente de servidor para REST v1. Incluye las 68 operaciones de OpenAPI 0.3.0, respuestas de envío y aprobación, errores tipados, reintentos con la misma intención y verificación de webhooks. El campo `contract` del manifiesto registra la versión y la huella SHA-256 del documento que generó los tipos y las rutas. Esta versión inicial no requiere migración.
