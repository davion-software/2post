# 0027. Clave propia ante Bluesky

Decisión del 24 de diciembre de 2026. Completa el [ADR 0014](0014-bluesky-local.md) para el servicio alojado.

[AT Protocol](https://atproto.com/specs/oauth) recomienda limitar a dos semanas las sesiones de un cliente sin clave propia, aunque renueve sus tokens. Cada cuenta de Bluesky tendría que reconectarse cada 14 días. Con clave propia, la sesión puede no tener límite y cada token de renovación dura hasta 180 días.

El servicio alojado firma sus peticiones con una clave P-256. `BLUESKY_CLIENT_KEY` contiene la parte privada, con el mismo formato que los demás secretos, y la necesitan la API y el worker. La parte pública se deriva de ella y se publica en `/oauth-client-metadata.json`. Bluesky no se activa sin esta clave, para no conectar cuentas que caduquen a las dos semanas. El piloto local sigue sin ella, porque el protocolo no la admite en `localhost`.

El worker renueva cada cuenta que lleve 30 días sin hacerlo. Una cuenta puede tener un envío programado a un año, y su token de renovación caducaría antes si nadie lo usa. También se aplica a X.

## Consecuencias

- **Perder o cambiar la clave obliga a reconectar todas las cuentas de Bluesky.** La red liga cada sesión a la clave con la que se autorizó. Guárdala como `SOCIAL_CREDENTIAL_KEY`. Si se filtra, cámbiala: quien la tenga aún necesitaría los tokens cifrados.
- Solo se admite una clave a la vez. Rotarla sin reconectar exigiría publicar dos y recordar cuál usa cada sesión.
- Una renovación en curso se espera al cerrar el worker. Interrumpirla dejaría el resultado incierto y la cuenta tendría que reconectarse.
