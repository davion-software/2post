# 0023. LinkedIn personal sin renovación de credenciales

Decisión del 24 de diciembre de 2026. Amplía el [ADR 0014](0014-bluesky-local.md), que solo contemplaba Bluesky. La [guía P9](../references/P9.md) explica cómo configurarlo.

Cada red en `live` tiene un cliente con las mismas operaciones de autorización, cifrado, identidad y envío. API y worker lo eligen por la red de la cuenta. Las redes se activan por separado y una red sin configurar devuelve `network_unavailable`.

LinkedIn impone tres diferencias:

- **Consentimiento cada 60 días.** LinkedIn reserva los [tokens de renovación](https://learn.microsoft.com/en-us/linkedin/shared/authentication/programmatic-refresh-tokens) a socios aprobados. Al caducar el acceso, el worker marca la cuenta como `reconnect_required`, libera la plaza y falla el envío con `account_reconnect_required` sin llamar a la red. Un envío programado para después de la caducidad fallará si nadie reconecta antes. La validación lo advierte y siete días antes se emite un evento.
- **Sin PKCE.** La [guía de autorización](https://learn.microsoft.com/en-us/linkedin/shared/authentication/authorization-code-flow) no lo documenta para aplicaciones web. El canje se protege con el secreto de la aplicación, el `state` de un solo uso y la cookie que vincula el navegador.
- **Consulta de imagen opcional.** El worker espera a que LinkedIn procese la imagen. Si el permiso de miembro no permite consultarla, continúa y la respuesta de creación decide el resultado.

LinkedIn no ofrece creación idempotente. Una respuesta perdida, un 409 o un error 5xx al crear dejan el envío en `unknown` y nunca se repiten.

Solo se conecta el perfil del miembro. Las páginas de empresa necesitan otros permisos y siguen fuera del MVP (ACC-11).
