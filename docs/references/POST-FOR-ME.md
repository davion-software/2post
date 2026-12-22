# Post for Me como proveedor de 2post

Evaluación del 2026-12-15. Se revisaron las condiciones públicas, la API publicada, Social SDK 0.6.0 y la [revisión 0355a5f2 del proveedor](https://github.com/DayMoonDevelopment/post-for-me/tree/0355a5f21a005aded3be776fe6133b2f06908dda). Siguen pendientes las pruebas con una suscripción real, las cuentas autorizadas y la factura. No hay proveedor gestionado habilitado en 2post.

## Recomendación por red

Conservar la ruta directa del MVP. Probar primero Post for Me Quickstart con Instagram profesional y LinkedIn empresa si las aprobaciones propias retrasan la segunda etapa. Evaluar TikTok después de validar video, requisitos de consentimiento y experiencia de publicación. El beneficio potencial es reducir el tiempo de acceso. Para X, la economía depende de la política asignada al equipo. Antes de habilitar una ruta gestionada habría que revisar D-16 y GW-04 del [PRD](../PRD.md).

| Modalidad | Quién solicita acceso | Implicación para 2post |
|---|---|---|
| Directa | Aplicación propia | Control de credenciales y costes por red. Requiere los permisos de cada plataforma. |
| Quickstart | Aplicación de Post for Me visible durante OAuth | El proveedor [declara acceso](https://www.postforme.dev/resources/quickstart-api-access-level) a las seis redes previstas, incluidos perfiles y páginas de LinkedIn, Instagram Business y Creator, páginas de Facebook y video en TikTok. Verificar cada operación y tipo de cuenta. |
| White Label | Aplicaciones propias configuradas en Post for Me | Se conservan las revisiones de las redes y se añade un intermediario. Aclarar quién paga el consumo de X con credenciales propias antes de presupuestarlo. |

La [comparación de proyectos](https://www.postforme.dev/resources/quickstart-vs-white-label-project) describe las diferencias de OAuth. La [guía SaaS](https://www.postforme.dev/resources/multi-user-applications) contempla varias empresas. Pedir confirmación escrita de que el contrato cubre una API de publicación y un servicio MCP de pago para terceros, incluida gestión delegada por agencias. La [oferta estándar](https://www.postforme.dev/terms) no garantiza los tiempos de entrega de 2post. Revisar la [política de privacidad](https://www.postforme.dev/privacy) antes de enviar contenido o credenciales. Post for Me almacena tokens y menciona hasta 30 días para borrar datos de proyecto y trabajos tras eliminar la cuenta. Confirmar por separado retención de media, borrado por cliente, ubicación y condiciones de tratamiento de datos.

## Qué se paga

La [tarifa pública](https://www.postforme.dev/pricing) parte de USD 10 por 1.000 publicaciones exitosas al mes, con cuentas y proyectos ilimitados. La [guía de facturación](https://www.postforme.dev/resources/understanding-the-subscription-upgrade-process) prevé un cambio automático de tramo al ciclo siguiente si se supera el límite general. Las condiciones hablan de envíos. Conciliar éxitos, fallos y reintentos contra el contador real antes de trasladar el coste a clientes.

La [guía de límites de X](https://raw.githubusercontent.com/DayMoonDevelopment/post-for-me/0355a5f21a005aded3be776fe6133b2f06908dda/docs/quickstart-x-limits.md) y el [procedimiento de despliegue](https://raw.githubusercontent.com/DayMoonDevelopment/post-for-me/0355a5f21a005aded3be776fe6133b2f06908dda/docs/team-credit-rollout.md) documentan dos políticas. La versión `v1` conserva la cuota general sin topes específicos de X. La `v2` añade los siguientes topes para Quickstart. Durante la fase inicial se pueden registrar sin aplicarlos. El precio por sí solo no identifica la política activa.

| USD al mes | Total general | Máximo de X en v2 | De ellos con enlace | Máximo de X con 25 % de enlaces | Creación directa de esa mezcla en USD |
|---:|---:|---:|---:|---:|---:|
| 10 | 1.000 | 420 | 20 | 80 | 4,90 |
| 25 | 2.500 | 1.050 | 50 | 200 | 12,25 |
| 50 | 5.000 | 2.100 | 100 | 400 | 24,50 |
| 75 | 10.000 | 3.150 | 150 | 600 | 36,75 |

Los límites se comparten entre todas las cuentas y proyectos Quickstart del equipo. Un envío a tres cuentas de X ocupa tres plazas generales y tres de X. Si los tres textos finales llevan URL también ocupa tres plazas del subconjunto de enlaces. Varios enlaces en un texto usan una sola plaza de enlace. Una imagen por sí misma no la ocupa. Se evalúa la versión final por cuenta, incluidos posibles recortes. Si el texto aprobado pudiera cambiar, rechazar el envío antes de delegarlo.

El período sigue el ciclo del proveedor. La capacidad se reserva cuando empieza la publicación y el éxito consolida el uso. Programar con antelación no asegura capacidad. Agotar un tope específico de X puede impedir ese destino sin subir de plan ni impedir los demás. Los proyectos con credenciales propias están fuera de esos topes específicos y siguen sujetos al cupo general.

### Comprobación económica

La [creación directa en X](https://docs.x.com/x-api/getting-started/pricing) cuesta USD 0,015 sin URL y USD 0,200 con URL. En todos los tramos públicos de la tabla del proveedor, desde USD 10 hasta USD 1.000, el máximo coste directo posible con los topes v2 coincide con el precio del tramo. Por ejemplo, 400 envíos sin enlace y 20 con enlace suman USD 10. Con cualquier combinación que use menos de esa capacidad, la creación directa cuesta menos. Este cálculo excluye metadatos, lecturas, fallos, desarrollo y operación.

Para Davion Software y Personal, 56 envíos de X con 14 enlaces usan el 5,6 % de las 1.000 publicaciones generales y el 70 % del cupo de enlaces de v2. Tres carteras suman 168 envíos, 42 con enlace. En v1 cabrían por USD 10 frente a USD 10,29 de creación directa. En v2 exigirían el tramo de USD 25 si se delegan todos. Si ya se paga el proveedor por otras redes, calcular el coste adicional de subir de tramo incluyendo el volumen y los enlaces de todos los clientes. Véase el [plan comercial](../COMMERCIAL-PLAN.md#coste-de-post-for-me-frente-a-x-directo).

## Frontera de integración

La [API REST publicada](https://api.postforme.dev/docs) y el [adaptador candidato de Social SDK](https://unpkg.com/@opencoredev/social-sdk@0.6.0/dist/cloud/post-for-me.js) permiten diseñar las siguientes pruebas. El servidor MCP de 2post y REST usan los mismos permisos, aprobaciones y casos de uso. El proveedor queda detrás de `SocialGateway`. La aplicación cliente nunca recibe su clave.

1. **Conectar y separar.** La clave administra todo un proyecto. Probar un proyecto por espacio propietario en el piloto. Usar un identificador opaco por intento de conexión, comprobar la identidad en servidor y permitir seleccionar solo cuentas descubiertas. Una autorización puede devolver varias páginas y el proveedor actualiza cuentas repetidas dentro de un proyecto. Ni el filtro `external_id` ni el callback conceden acceso. No reasignar una cuenta por una reconexión ni desconectar una que ya tenga un vínculo válido. En una transferencia exigir reconexión y revisión de pendientes.
2. **Preparar y aceptar.** Mantener el calendario y la aprobación en 2post. Al llegar la hora enviar un único destino por llamada a `POST /v1/social-posts`, con imagen inmutable, texto alternativo y `skip_processing: true` para evitar conversiones del proveedor sin aprobación. Verificar que el adaptador transmite estos campos. Confirmar que no se recorta texto y que la duración del acceso al archivo cubre la descarga asíncrona. Las pruebas de 2post en `test` siguen simuladas.
3. **Seguir el resultado.** El SDK envía la clave por destino como `external_id`. El contrato público permite buscarla, sin prometer idempotencia de creación. Conservar ID del proveedor, cuenta, intento y generación. Una respuesta aceptada o un padre `processed` no bastan para cobrar. Consultar [resultados por cuenta](https://www.postforme.dev/resources/getting-post-results) con `GET /v1/social-post-results` filtrando por `post_id` y `social_account_id`. Verificar éxito y evidencia externa. Ante pérdida de respuesta, consultar por `external_id` y conciliar. Cero resultados inmediatos no prueban que sea seguro reenviar.
4. **Resolver la incertidumbre.** El procedimiento de despliegue del proveedor describe liberación de reservas tras fallos, incluidos timeouts de X, y advierte que las reservas no impiden envíos concurrentes. Una liberación de su contador no prueba ausencia de publicación. Mantener `unknown` y las reservas propias cuando falte certeza. No reintentar a ciegas ni alternar proveedores tras el envío. Comprobar los reintentos internos de Post for Me antes de habilitar cada ruta.
5. **Recibir eventos.** Validar el secreto de los [webhooks entrantes](https://www.postforme.dev/resources/real-time-updates-with-webhooks), registrar el evento de forma durable y responder en menos de un segundo. Deduplicar por proyecto e ID de evento, tolerar desorden, consultar la API para confirmar resultados y conciliar eventos perdidos. Mantener la firma propia de los webhooks salientes de 2post.
6. **Controlar capacidad.** Los [límites por defecto](https://www.postforme.dev/resources/understanding-api-rate-limits) son 5 solicitudes por segundo y 40 por minuto. Con una creación por destino, 500 destinos simultáneos requieren al menos 13 ventanas de 40, antes de consultas y conexiones. Probar el objetivo de puntualidad con ráfagas, respetar `Retry-After` y negociar capacidad o limitar las reservas aceptadas. Mantener una previsión por ciclo del proveedor, incluidos programados y reservas. Evitar cambios de tramo no autorizados. Un cambio en su factura no genera recargas al cliente.

## Criterios para decidir

- Obtener por escrito la política de la suscripción, los topes activos, el coste de credenciales propias, el reparto entre proyectos, los cambios de tramo y las condiciones para operar REST y MCP comerciales.
- En una prueba autorizada, registrar contadores antes y después de un envío a dos cuentas con éxito parcial, un fallo definitivo y un evento duplicado. Comparar dos textos de X con y sin URL y una imagen con texto alternativo. Conciliar la primera factura con esos resultados.
- Aislar dos espacios, repetir una conexión, revocarla y ensayar la salida del proveedor. Demostrar que ninguna credencial, cuenta, aprobación ni reserva cruza de propietario. Comprobar la conservación del contenido aprobado y la recuperación tras respuestas perdidas.
- Habilitar una red solo con evidencia de coste, plazo de entrega, cumplimiento y recuperación. Si una capacidad falla, conservar la ruta directa o dejar esa red pendiente. No convertir una prueba de acceso en una promesa comercial.
