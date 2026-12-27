# 2post: plan de implementación

Versión: 0.17. Fecha: 2026-12-16. Estado: base ejecutable inicial incorporada el 2026-10-22; consolidación técnica previa a P0 completada. P0 tiene evidencia local y simulada. P1 tiene una implementación local con PostgreSQL y dos entornos. P2 acepta texto en pruebas y P3 lo ejecuta con el simulador. P4 está completada para el piloto local de texto en Bluesky. El [piloto de P5](references/P5.md) completó la verificación de imágenes en Bluesky. [P6](references/P6.md) está implementada en local. Falta la validación externa del piloto. [P7](references/P7.md) verifica el piloto MCP en local. [P8](references/P8.md) incorpora la medición y el ensayo de restauración en local. [P9](references/P9.md) implementa LinkedIn personal con pruebas simuladas y deja G-02 pendiente de una publicación real. [P10](references/P10.md) implementa X con su control de gasto y deja G-01 pendiente en los mismos términos. Para abrir el piloto hay que cerrar la validación externa de P6 y las condiciones operativas de P8.

Este plan implementa el [PRD](PRD.md) mediante los contratos del [TRD](TRD.md) y el [Backend Schema](BACKEND-SCHEMA.md). Partió de un repositorio con README y documentación. La inicialización posterior aporta API, worker, configuración, PostgreSQL local y migración inicial; las comprobaciones de proveedores reales quedan sujetas a las puertas del piloto. Incluye acceso de pago con cobro externo, activación manual, cuotas y prepago de X. La facturación automatizada, UI editorial y asistencia IA quedan para después.

## 1. Resultado y etiquetas de entrega

El piloto permite a un consumidor invitado conectar al menos una cuenta real, publicar texto e imagen, programar, cancelar lo pendiente, consultar resultados y recibir webhooks, tanto por REST como desde un cliente MCP de referencia. Todas las redes objetivo se ejercitan además en test con efectos simulados.

El MVP completo exige las tres redes X, LinkedIn y Bluesky verificadas en live, los escenarios E2E del PRD y un cliente MCP remoto conocido. La compatibilidad de Muse, Grokbot u otros agentes personales se prueba por separado y no bloquea el MVP. Una aprobación pendiente de LinkedIn, falta de presupuesto de X o cliente incompatible no se convierte en un test aprobado. Se etiqueta piloto parcial y se registra el gate pendiente.

Cada fase termina con una entrega comprobable. No se asignan fechas de calendario antes de medir el primer flujo y conocer aprobaciones externas. No se mide progreso por cantidad de tablas o endpoints creados.

### Entrega conjunta de REST y MCP

Cada fase entrega las operaciones REST y las herramientas correspondientes del [catálogo MCP](PRD.md#102-herramientas) sobre el mismo caso de uso. El panel editorial se construirá después. Las pantallas de autorización humana de cada red forman parte del flujo de conexión.

| Fase | Comprobación desde ambos clientes |
|---|---|
| P0 | Invocar una operación protegida desde REST y un cliente MCP de referencia. Probar también el rechazo de una credencial inválida. |
| P1 | Comparar `GET /v1/me` con `whoami` y listar espacios y marcas. Una conexión MCP accede a Davion y Personal y pierde solo Davion cuando se revoca esa concesión. |
| P2 | Probar las tres autonomías y la aprobación de texto inmediato y programado. Solicitar por REST e iniciar la revisión por MCP y viceversa. |
| P3 | Reprogramar y cancelar desde un cliente lo creado desde el otro. Comprobar el estado final y el número de envíos al simulador. |
| P4 | Iniciar la conexión, completar la autorización humana y consultar el resultado de la primera publicación real. |
| P5 | Publicar con una imagen y consultar el resultado. Validar la carga e importación por MCP según el alcance de cada entrega del PRD. |
| P7 | Verificar el recorrido completo, los permisos y la compatibilidad de los clientes con el catálogo integrado. |

La primera prueba usa dos marcas con sus propias cuentas predeterminadas de X. Un agente de Mamiro autorizado para envío directo solo ve su marca. Enviar a Kaseis falla antes de reservar cuota. Programar para Mamiro por REST y repetir por MCP con la misma identidad, operación, contenido, destino, fecha y clave de idempotencia devuelve los mismos IDs. Un segundo agente con acceso a varios espacios comprueba el [caso de Davion](adr/0004-organizaciones-y-marcas.md) con cuentas simuladas.

## 2. Decisiones tomadas y pendientes antes de live

El founder resolvió Q-01 a Q-11 el 2026-10-21 (PRD §18 y §19). Consecuencias para el plan:

- Social SDK es `@opencoredev/social-sdk`, solo con adapters directos. La aplicación usa Node.js 24 LTS y CommonJS con resolución nodenext; el SDK ESM se carga con import() nativo en su adapter.
- Muse y Grokbot no bloquean el MVP. El contrato MCP se valida con el cliente de referencia y un cliente remoto conocido.
- Programadas: ventana de 15 minutos, `late` como atributo y `missed` como estado terminal.
- Imágenes: sanitización de metadatos por defecto; entrada binaria, multipart, URL y `mediaId`.
- LinkedIn solo con perfiles personales, con `accountType` desde la primera migración.
- La misma cuenta en varios workspaces, con autorización independiente.
- Producción en Railway ([ADR 0022](adr/0022-railway-para-el-piloto.md)); retención del TRD con borrado a solicitud.
- Bluesky con facets de enlace y offsets UTF-8.

Pendientes que bloquean habilitar live, pero no documentar ni construir en test:

- Comprar los USD 50 iniciales de créditos de X aprobados y configurar topes USD 90 interno y USD 100 en consola, sin recarga automática. Sandbox tiene 0 X live; Builder y Pro usan prepago X separado. Son tareas de lanzamiento, no compras realizadas.
- Verificar acceso real a endpoints, cuotas y condiciones comerciales de X antes del lanzamiento.
- Aprobación de la app de LinkedIn para publicar en perfiles de miembro.
- Dominio HTTPS y callbacks registrados en cada red (G-06), política de privacidad y términos (G-07).

Las puertas G-01 a G-07 del PRD corresponden al piloto y al MVP. G-08 a G-11 se verifican en las [ampliaciones](#ampliaciones-después-del-mvp).

### Consolidación técnica previa a P0

La [decisión 0010](adr/0010-consolidacion-tecnica.md) reúne las versiones fijadas, pruebas de ambos adaptadores HTTP, MCP de referencia, atomicidad de pg-boss con Drizzle, métricas y contrato de salud. Incluye la evaluación de componentes adicionales. Repetir `pnpm verify` tras cambiar las dependencias. La comparación de latencias se ejecuta por separado con `pnpm stack:benchmark`.

## 3. P0: resolver los riesgos antes del scaffold completo

### Primer cambio de código

El [prototipo de P0](references/P0.md) verificó autorización por petición, origen, tamaño, revisión de protocolo y aislamiento de entorno. [P1](../README.md#probar-identidad-y-permisos-de-p1) sustituyó la identidad sintética por credenciales persistentes.

Las pruebas de P1 comprueban que al retirar el acceso a Davion Software se conserva Personal y que solo las identidades de producción con `billing:read` reciben las cifras del [catálogo comercial](COMMERCIAL-PLAN.md#2-planes-desde-el-lanzamiento).

Las credenciales sociales, el presupuesto de X, un contrato con Post for Me, el checkout y la interfaz web no son dependencias de esta primera prueba. Las condiciones de acceso a cada red se verifican antes de habilitarla en producción.

### Evidencia de P0

El [registro de P0](references/P0.md) recoge las pruebas locales del SDK directo, la respuesta ante timeouts, la matriz por red y cliente, la fotografía con metadatos de prueba y las condiciones G-01 a G-07. Se cumple el criterio técnico para avanzar en `test`. El acceso a redes reales y la conciliación en la consola de X siguen abiertos. Conservar estas pruebas en el flujo de verificación.

### Pruebas para cerrar P0

Requisitos: GW-01 a GW-04, NET-01/02, MCP-01/02/04/13 y G-01 a G-07. No tiene dependencias internas.

Trabajo:

1. Ejecutar un spike de `@opencoredev/social-sdk` con adapters directos y versión fijada, desde una aplicación NestJS CommonJS sobre Node.js 24 LTS y TypeScript nodenext, con mocks deterministas. Registrar contratos de preparación, publicación, credenciales y resultados. Verificar import() nativo del SDK ESM en el JS emitido, nest build y node dist/entrypoints/api.js; repetir para worker. Comprobar Drizzle, pg-boss, SDK MCP y metadata de decoradores con el test runner.
2. Demostrar que timeout tras dispatch se puede mapear a unknown sin retry oculto del SDK o cliente HTTP. Si el paquete deduplica, comprobar su store durable y cómo autoriza un retry tras no-escritura confirmada.
3. Conservar Fastify según TRD §1.1. Extender la prueba MCP 2026-07-28 a la ruta protegida de contexto. Verificar metadatos por petición, origen, límites, `tools/list`, `tools/call`, errores, autorización y aislamiento entre entornos. Si se admite una revisión heredada, probar `initialize` en ese modo por separado.
4. Mantener en verde la [prueba transaccional](../test/integration/queue.test.ts) con la base de pruebas separada. El outbox y la recuperación de entregas repetidas se implementan en P3.
5. Crear la matriz de red/adapter/formato/tipo de cuenta/permisos/reconexión/reconciliación, y la matriz de clientes MCP. Registrar no verificado donde corresponda. En X conciliar los costes de creación con y sin URL, imagen con texto alternativo, lecturas y reintentos. Registrar las operaciones auxiliares antes de extrapolar el margen.
6. Elegir y fijar la librería de imagen (propuesta: sharp) y demostrar con una foto real que la recodificación elimina EXIF y GPS, aplica la orientación y conserva el perfil de color.

Como investigación opcional, contrastar los [límites y criterios de Post for Me](references/POST-FOR-ME.md) con una oferta de servicio real antes de revisar D-16. Esta evaluación no condiciona P0 ni habilita una ruta gestionada en producción.

Entregables: decisiones técnicas con versiones fijadas, pruebas del spike, registro de gates y matriz de compatibilidad. El spike puede eliminarse después de incorporar sus pruebas útiles.

Criterio de salida: existe una ruta de implementación para texto e imagen sin ocultar efectos inciertos, un cliente MCP de referencia puede invocar una tool protegida y el mecanismo de jobs confirma atomicidad local. Si falta acceso a redes, se continúa en test y esa red permanece unavailable en live.

## 4. P1: arrancar el servicio con ownership y permisos

Estado local y [guía de P1](references/P1.md). Las pruebas cubren el alta privada, la lectura de cuentas autorizadas, la revocación multiespacio y el registro comercial. E2E-02 comprueba la visibilidad y los permisos de la cuenta. La ejecución del envío y las excepciones de autonomía de KEY-06 corresponden a P2. Las reservas por publicación de E2E-41 requieren P3.

Requisitos: IDN, BRD-01/02, KEY, ENV, SEC-01 a SEC-04, EXT-01. Depende de P0.

Trabajo: partir de los procesos API y worker existentes y mantener las pruebas de compilación, migraciones, logs redactados, readiness y cierre ordenado al añadir identidad y permisos.

Implementar el alta por operador de un dueño y sus espacios, con claves administrativas de test y live. Crear marcas, agentes y permisos por acción y recurso. Exponer los listados de espacios y marcas por ambos canales. Probar asignaciones de agencia y acceso a dos espacios desde una identidad. En test usar únicamente el simulador. Incluir la invitación de API-01 y los permisos de la clave operativa de prueba. En P2 completar las cuentas simuladas y ejecutar el [primer envío por cURL](adr/0008-integracion-rest.md#primera-publicación-simulada).

Implementar la suscripción compartida, el reparto de límites y los derechos comerciales por workspace, presets de [planes](COMMERCIAL-PLAN.md), límite de cuentas y registro manual de pagos con referencia idempotente. La operación pertenece al operador autenticado, sin endpoint público ni scope de API key que permita autoacreditar saldo. GET /v1/me expone vigencia, cuotas y saldo con permiso comercial. Probar E2E-39 con marcas ilimitadas, dos espacios y ampliaciones independientes de cuentas, publicaciones y almacenamiento. Verificar que aplicar dos veces el mismo pago, cambiar de plan o perder capacidad al vencer una ampliación no agrega compras ni altera el historial. Completar la verificación en MCP en P7.

En P1, cubrir E2E-40 y el alta de E2E-41. Versionar el [catálogo 1.0](COMMERCIAL-PLAN.md#2-planes-desde-el-lanzamiento), calcular aniversarios con reloj controlado, probar prorrateos, reducciones y renovación de bloques. Verificar una sola concesión de bienvenida, el bloqueo por financiación insuficiente antes del cobro, la distribución, la pausa y la reactivación. Completar E2E-41 al introducir las reservas en P3.

Verificación: dos workspaces y dos entornos, key revocada, expirada y scope insuficiente, hija que intenta ampliar grants, última admin y secretos sembrados en logs. E2E-01, E2E-02 y E2E-12 deben tener resultados concretos, no handlers vacíos.

Criterio de salida: el consumidor recibe una key restringida que no puede ver ni modificar datos del otro tenant o entorno; no hay ruta pública de bootstrap. Nuevas migraciones funcionan en DB vacía y actualización desde la fase anterior.

## 5. P2: completar un flujo de texto en test

Estado local del 2026-12-16. La [guía de P2](references/P2.md) cubre borradores, vistas previas, autorización, revisión humana y aceptación transaccional. El verificador WebAuthn se prueba con un autenticador efímero. Quedan pendientes la comprobación con un dispositivo físico y el envío real.

Requisitos: ENV-03, KEY-06, APR, TGT, PST, PUB-01 a PUB-04, IDM, ERR, STA y NET-01. Depende de P1.

Trabajo:

- Implementar SimulatedGateway con success, fail_permanent, fail_retryable_then_success, rate_limited, timeout_unknown y reconnect_required.
- Crear cuentas test con predeterminada por marca y red. Resolver destinos y autonomía por acción, agente, marca y cuenta. Validar aislamiento antes de reservar cuota.
- Entregar revisión humana para envíos inmediatos y programados. Comprobar rechazo, caducidad, permisos revocados y decisiones concurrentes. Solo el lote aprobado genera trabajo ejecutable. En P3, aplicar la misma política a reprogramaciones y reintentos. En P5, incluir los medios exactos en la revisión.
- Implementar el [modelo multired](adr/0005-publicacion-multired.md). Guardar cuentas y variantes por campo. Diferenciar herencia, texto vacío y lista de medios vacía. Verificar la versión del Post, mostrar contenido, horario y decisión por cuenta sin efectos y aceptar el conjunto de forma transaccional. Probar E2E-27 y E2E-28 primero con texto, luego con imágenes en P5.
- Implementar endpoints de publicación, programación, listados y cursores. Compartir DTOs contractuales, validación y errores sin importar tipos de providers al dominio.
- Implementar idempotencia durable de 7 días y su replay tras commit aunque se pierda la respuesta HTTP.
- Calcular estado agregado mediante la tabla exhaustiva del PRD. Exponer publicationCounts y needsAttention para no ocultar unknown mientras otro destino sigue activo.

Verificación: una red inválida revierte todo el lote; una key restringida no usa otra cuenta; mismo request REST repetido tiene mismos IDs; key reutilizada con otro endpoint o body falla; Post editado no cambia snapshots; combinaciones de estados siempre tienen agregado. Cubrir E2E-07/08/09 y el núcleo de E2E-03 sin media aún.

Criterio de salida: se acepta una intención una vez, se consulta su destino y snapshot exacto y ninguna llamada sale a internet. La fase no se considera publicación real.

## 6. P3: ejecutar, recuperar y cancelar sin retry ciego

Estado local del 2026-12-16. La [guía de P3](references/P3.md) cubre ejecución con pg-boss, recuperación, consulta y cambios por REST y MCP. Las [pruebas de ejecución](../test/integration/execution.test.ts) ejercitan concesiones vencidas, despacho único, procesamiento remoto, resultados inciertos, límites y consumo simulado. Los ciclos de las pruebas son explícitos. Faltan la conexión a proveedores reales, la conciliación comercial y las alertas externas.

Requisitos: EXE, PUB-05 a PUB-10, STA, RL y OBS. Depende de P2.

Trabajo: añadir jobs pg-boss, outbox, scheduler y barrido reparador. Claim atómico con token, lease inicial de 120s y límite por cuenta. Persistir dispatchStartedAt antes de create, con deadline HTTP de 30s y retry de mutación deshabilitado. Separar retry de entrega del job y autorización de un nuevo envío social.

Implementar retry_scheduled solo ante no-escritura demostrada, calendario 5s/30s/2m/10m, Retry-After, presupuesto y abandono previo a dispatch. Guardar outcomes terminales inmutables, resoluciones append-only y metadata de generaciones con riesgo reconocido. Resolver y reconocer unknown solo por REST con permisos administrativos; no convertir una búsqueda vacía en prueba.

Implementar cancelación contra claim y PATCH de scheduled con revisión nueva, conservación de anterior y revalidación de jobs atrasados. Un job previo no puede ejecutar una versión antigua ni ignorar una fecha nueva. Cubrir E2E-29 con las políticas por acción. Comprobar el cambio de una cuenta antes del primer claim, la pérdida de la carrera, los horarios locales y que el resto continúa sin cambios.

Implementar la ventana de tolerancia de 15 minutos en el claim y en el barrido del scheduler: `late` como atributo con `lateBySeconds`, `missed` como estado terminal sin attempt de dispatch, evento `publication.missed` y retry manual desde `missed`. Ventana y umbral son configuración. Añadir la cuota de X por workspace y el presupuesto por app de proveedor (COST-02/03), cuotas compartidas no-X, reservas de prepago por generación y ledger idempotente según COM y TRD §8.5. Verificar carreras, ediciones, expiración, unknown y retry reconocido, con E2E-19.

Verificar E2E-37 con importes simulados y los límites de cada espacio. Comprobar que validar un envío directo desde REST o MCP deja intactos saldo, cuotas, borradores y outbox. Usar el [caso de Davion](COMMERCIAL-PLAN.md#caso-de-davion-software-y-personal) como escenario de referencia.

Cubrir E2E-38 con un proveedor simulado y derechos comerciales de prueba aislados. Verificar [consumo por destino](COMMERCIAL-PLAN.md#unidad-de-facturación) al confirmar, liberación tras fallo definitivo aun con dispatch, resultado pendiente y `unknown` al cambiar de ciclo, última unidad concurrente, eventos repetidos y generaciones resueltas en distinto orden. Comprobar que un resultado de X nunca altera el cupo general. Mantener `test` libre de consumo comercial real. Completar la paridad de contadores de E2E-38 a E2E-41 en P7. Probar consumo mixto de bono y prepago, generación incierta, aviso duplicado y liberación tras pausa. Comprobar que una reserva de ciclo anterior no aumenta el cupo actual al liberarse.

Verificación mediante inyección de fallos:

1. Caída antes de commit de aceptación: no hay intención parcialmente aceptada.
2. Caída tras commit antes de enqueue: el reparador encuentra el trabajo.
3. Enqueue duplicado: no duplica envío.
4. Lease vencido antes de dispatch: otro worker recupera; el anterior no obtiene permiso tardío.
5. Caída tras marca de dispatch o después de éxito remoto antes de persistir: unknown, sin segundo create.
6. Proveedor devuelve accepted/processing: polling de lectura, sin crear de nuevo.
7. Timeout y resultado tardío: evidencia atribuida al intento original, sin sobrescribir otra generación.
8. Cancel y reprogramación concurrentes con claim: un ganador y respuesta coherente.
9. Dos jobs de la misma cuenta y cientos de cuentas distintas: límites correctos y ningún dispatch anticipado.
10. Caída simulada de 10 y 20 minutos con programadas vencidas: `late` y `missed` respectivamente; una inmediata encolada se reconcilia antes de decidir.
11. Cuota de workspace agotada y tope global de presupuesto: rechazo sin Publications parciales.

Criterio de salida: E2E-04/05/06/13/17, tests de crash y estado agregado pasan, incluido reporte explícito del riesgo en retry manual de unknown. Medir cantidad real de llamadas create en el proveedor simulado, además de filas en DB.

## 7. P4: conectar y publicar en la primera red real

La [guía de P4](references/P4.md) describe el piloto local de texto y la [prueba de integración](../test/integration/connect.test.ts). El 2026-12-16 se comprobaron OAuth, publicación por REST, resultado por MCP y enlace público con una cuenta controlada. La reconexión con el mismo ID, la renovación concurrente y la recuperación de errores de OAuth completaron la fase para texto en el piloto local. La verificación de imágenes en P5 sigue siendo necesaria para cerrar G-03. El cliente alojado y la compatibilidad con servidores independientes quedan pendientes.

Seguir el [orden de integración](PRD.md#prioridad-de-las-integraciones). Preparar en P0 el acceso a las tres redes del MVP en paralelo. Empezar P4 y P5 con Bluesky para verificar OAuth, publicación y resultados por REST y MCP. Continuar con X y después LinkedIn personal. Si una red está bloqueada por acceso o presupuesto, avanzar con la siguiente que tenga autorización y registrar la evidencia pendiente. El piloto admite una red completa. El MVP requiere las tres.

Requisitos: ACC, GW, NET, SEC y E2E-10. Depende de P3 y de la puerta de la red elegida.

Trabajo: implementar connectUrl de un solo uso, pantalla mínima con workspace/marca/entorno/red, confirmación POST, cookie corta, state, PKCE cuando aplique y callback durable. Un scanner que abre el enlace no lo consume. Descubrir y seleccionar cuentas verificadas; almacenar secretos cifrados desde el primer write.

Implementar SocialGateway real por red como wrapper del adapter directo de Social SDK, con credenciales de app configurables: las de 2post en hosted o las del operador en self-hosted. Conexión, token refresh, cuentas y clasificador de outcomes comparten contratos con test. No hacer fallback automático a otro adapter o cuenta tras un envío ambiguo.

Verificación: callback repetido, state caducado, cuenta diferente durante reconexión, misma cuenta externa en dos workspaces (E2E-16), dos refresh simultáneos y pérdida de respuesta durante rotación. Confirmar publicación real de texto en una cuenta controlada, ID y enlace. Borrar el post de prueba solo mediante una operación explícita del humano; no incluir remote delete de producto por conveniencia del test.

Criterio de salida: una red verificada para texto, reconexión y errores, con evidencia sin secretos. Todavía no declarar esa red disponible para el MVP completo hasta verificar imagen en P5.

## 8. P5: incorporar imágenes y cerrar capacidades de la red

**Estado del piloto.** El 16 de diciembre de 2026 se comprobó la reconexión con permiso para subir imágenes y una publicación pública con foto y texto alternativo en Bluesky. La [guía de P5](references/P5.md) recoge las pruebas de retención, aprobación y consumo. La importación por URL se añadió el 24 de diciembre de 2026. La biblioteca, con nombres, etiquetas y búsqueda, se añadió el mismo día. También se añadieron las copias entre marcas y las [variantes](adr/0026-variantes-de-imagen.md).

Requisitos: MED de imágenes, COM-06, RET-01, PST-05/06, NET-02 y E2E-03/10. Depende de P2 y P4 para verificación live.

Trabajo: carga binaria y multipart por streaming, preparación única que elimina EXIF y GPS conservando orientación y color, almacenamiento privado y validación real de bytes y metadata. Para el MVP completo, importación por URL con el egress protegido de webhooks. Limitar a una imagen JPEG/PNG/WebP hasta 5 MiB globales y al subconjunto real de cada adapter. Persistir MediaRef y altText por revisión, fijar versión inmutable y mantener retención para scheduled/unknown.

El worker prepara upload específico cerca de la ejecución. No guardar una signed URL de corta vida como si fuera un asset válido por 365 días. El procesamiento de carga se limita a la sanitización de MED-08 y se expone como `metadataStripped`.

En el piloto, preparar archivos temporales, consultar por ID y reservar almacenamiento según COM-06. Probar E2E-30 con reloj controlado y limpieza interrumpida. Al completar el MVP, entregar la [biblioteca de marca](adr/0006-biblioteca-multimedia.md), variantes y copia explícita con permisos separados. Verificar E2E-31, incluida una copia de variante que no cabe con sus orígenes y un cambio de permisos antes de confirmar.

Verificación: MIME falso, archivo corrupto, imagen demasiado grande, media ajena, hueco entre upload y persistencia, URL expirada, imagen eliminada o retenida, variante de texto que hereda la imagen y `media: []` que la elimina, foto con GPS, orientación rotada e ICC (E2E-14), y URL hacia IP privada, redirect o rebinding (E2E-15). Publicar texto+imagen real y abrir el resultado; registrar capacidad y versión del adapter.

Criterio de salida: primera red available para el conjunto comprometido, incluidas imagen y reconexión. Se completan las variantes con media de los escenarios test.

## 9. P6: entregar webhooks y recuperar eventos

**Estado local.** La [guía de P6](references/P6.md) cubre la invitación con dos agentes, las rutas REST, la lectura de eventos por MCP y la transferencia asistida. E2E-03 pasó con tres redes simuladas y firmas verificadas. Se probaron la interrupción y reversión de la copia, la capacidad de destino y el consumo de origen con un proveedor simulado. E2E-34/35 tienen cobertura automatizada con cURL y TypeScript desde un directorio vacío, un receptor TLS local y dos clientes de prueba. Quedan pendientes la ejecución por un integrador independiente y el tramo de E2E-10 con programación real y receptor externo. La evidencia de P4 y P5 solo cubre los envíos ya verificados. [B5](references/B5.md) documenta el ensayo local de programación y recepción firmada y las condiciones para realizar la prueba externa.

Incluir BRD-03. Probar una transferencia asistida de agencia a cliente con historial editorial, cuentas que requieren reconexión y pendientes en revisión. Interrumpir la copia y reanudarla. Verificar un solo titular activo, ausencia de envíos duplicados y conservación del consumo de origen. Validar que un webhook revocado nunca recibe eventos del nuevo titular.

Requisitos: WHK, SEC-05, OBS y E2E-03/10. Depende de P3; puede desarrollarse mientras se resuelven permisos externos de P4.

Trabajo: endpoints, secretos cifrados de un solo retorno, eventos de transición en la misma transacción, fanout durable, delivery history y rotación con dos firmas durante 24h. Añadir feed GET /v1/events y evento individual con retención de 30 días; el histórico técnico puede tener retención distinta sin exponerlo por esa API.

El receptor recibe metadata pública mínima y versión, firma sobre bytes estables y eventId conservado en retries. Implementar HTTPS sin redirects, resolución y pinning de IP pública IPv4/IPv6 por conexión, límites de tiempo y respuesta. Deshabilitar endpoints tras la política de fallos, sin borrar evidencia.

Verificación: firma alterada, timestamp viejo, reordenamiento y duplicados, crash tras transición, endpoint privado o rebinding, endpoint revocado con entregas pendientes, rotación y replay del mismo evento. Contar la firma y el resultado del receptor, no solo el enqueue.

Criterio de salida: consumidor procesa una vez un evento entregado varias veces y recupera desde feed el que perdió. Un fallo de webhook nunca cambia el resultado social ni publica otra vez.

Completar API-01 a API-03 y E2E-34/35 con un integrador que solo tenga acceso a la documentación y su invitación. Comprobar los ejemplos de cURL y TypeScript en un entorno limpio, dos clientes SaaS con conexiones independientes y verificación de firmas con rotación. La integración de prueba debe disponer de sus propios permisos para conectar y registrar webhooks, separados de la clave de publicación.

## 10. P7: verificar el flujo completo con clientes MCP

**Estado del piloto.** E2E-07, 08, 11, 12, 32 y 33 se comprobaron en la [suite de P7](../test/integration/mcp-pilot.test.ts) con el cliente de referencia y redes simuladas. MCP Inspector 2.19.0 también completó E2E-11 y recibió el error de selección de cuenta mediante Streamable HTTP en loopback. La [guía](references/P7.md) distingue las pruebas de protocolo de las decisiones programadas del cliente de conversación. El despliegue remoto público y las pruebas con agentes personales siguen sin verificar. MED-07 y MED-09 se añadieron el 24 de diciembre de 2026, con las pruebas de [variantes](../test/integration/image-variants.test.ts).

Requisitos: MCP, PR-01, E2E-07/08/11/12/32/33. Integra las entregas REST y MCP de P0 a P5.

Trabajo: verificar el catálogo del PRD §10.2 sobre los mismos casos de uso, con JSON Schemas, resultado estructurado y resumen, idempotencyKey y permisos revalidados por tool. publish crea un Post; publish_post opera uno existente. No ofrecer resolve ni retry desde unknown.

Verificar en el cliente de referencia upload_image, disponible desde P5 con base64 hasta 2 MiB decodificados. `import_image` descarga sourceUrl por el egress protegido y usa la misma preparación. Documentar la alternativa REST para archivos mayores. No aceptar secretos sociales en tools. Verificar `prepare_image_variant` y la revisión de MED-09 con ambos canales (E2E-26).

Prueba en cliente de referencia: bootstrap externo, whoami, listar espacios, marcas y cuentas, revisar solicitudes, conexión humana, crear, validar, publicar, programar, reprogramar, cancelar y consultar. Repetir la intención REST por MCP con la misma key idempotente para demostrar que no hay dos operaciones distintas. Scope reducido oculta o rechaza tool y cuenta ajenas.

Separar la prueba del protocolo de la [experiencia conversacional](adr/0007-experiencia-mcp.md). Probar una credencial de asistente general y otra exclusiva de Mamiro. Verificar desde el piloto que `tools/list` se filtra por autorización y no cambia al consultar otra marca. Si el cliente de protocolo carece de conversación, usar además un cliente de prueba que ejecute los recorridos de MCP-14 y MCP-15 con cuentas simuladas. Registrar qué se preguntó, qué herramientas se invocaron y cuántos envíos aceptó el servidor, sin conservar contenido privado ni secretos.

Validar después con un cliente MCP remoto conocido. Las pruebas en Muse, Grokbot u otros agentes personales se documentan aparte, con build, fecha, transporte, revisión y auth, y no bloquean el MVP. Si un agente no acepta el header, registrar la incompatibilidad concreta. OAuth remoto o stdio se planifican como extensión de interoperabilidad antes de prometer soporte; no cambiar auth de forma improvisada.

Criterio de salida: E2E-11, E2E-32 y E2E-33 demostrados en el piloto; datos MCP y REST coinciden; la matriz no afirma compatibilidad de clientes que no se probaron.

## 11. P8: abrir el piloto y medir fiabilidad

RET-01 incluye el [archivo autorizado a los 90 días](references/P8.md#archivo-automático-de-posts). La [prueba de integración](../test/integration/retention.test.ts) adelanta la antigüedad de los envíos en PostgreSQL y comprueba aislamiento, bloqueo editorial y concurrencia del worker. Queda probar la operación en el entorno desplegado.

**En curso.** La [guía operativa](references/P8.md) cubre la consulta de fiabilidad, los avisos locales, el aislamiento de una clave de prueba en modo de producción, la carga de referencia y la restauración lógica con reconciliación. Siguen pendientes el [entorno de AWS](references/C2.md), la restauración de infraestructura y objetos, la entrega de alertas fuera del proceso, la validación comercial, el receptor HTTPS externo, las pruebas de red en el despliegue y el informe de apertura con la revisión de los E2E.

Requisitos: MET, OBS, RL y todos los E2E de fase P. Depende de P1 a P7 y gates de al menos una red.

Trabajo: desplegar API y worker en Railway, con PostgreSQL en red privada, permisos separados y gestión externa de claves, backups cifrados, secretos externos, TLS y callbacks reales. Configurar presupuesto, alertas y tope de X antes del primer envío live. Preparar el cobro externo y runbook de verificación manual, activación, recarga, expiración y ajustes. Validar el primer ciclo de pago y concesiones acotadas del piloto sin crear una suite de facturación. Fijar y publicar retención de registros comerciales y condiciones de devolución antes del primer cobro. Registrar contadores por entorno y red, histogramas, alertas por unknown, retraso y webhook deshabilitado. Añadir runbook de retry seguro, reconexión, resolución manual, recuperación de DB, borrado a solicitud del owner y programadas `missed`.

Prueba de carga según TRD: 20 workspaces, 500 cuentas mock, 20 requests/s durante 10 min y burst de 500 programadas. Reportar hardware, concurrencia, p95/p99, errores y cuota por cuenta. Separar ese escenario de muchas publicaciones en una cuenta; un proveedor serializado no permite prometer throughput ilimitado.

Probar backup y restore con workers detenidos. Marcar inciertos los envíos que pudieron ocurrir después del recovery point; habilitar creación solo tras reconciliar. Probar que una key test en producción sigue sin efectos live.

Criterio de salida: E2E-01 a E2E-41 en alcance P, al menos una red completa en live, receptor webhook real, prueba MCP, operación observable y restore demostrado. Emitir informe con redes, límites, fallos pendientes y versión exacta. No anunciar las tres redes si solo se verificó una.

### Preparación de la apertura

[C1](references/C1.md) incorpora el origen HTTPS, el cliente web de Bluesky, el dominio WebAuthn, los procesos de producción y su verificación local. [C2.3](references/C2.3.md) documenta el ensayo desplegado en Railway Hobby con PostgreSQL interno y publicaciones simuladas. El [ADR 0022](adr/0022-railway-para-el-piloto.md) elige Railway para el piloto real. [C2](references/C2.md) y [C2.1](references/C2.1.md) conservan la alternativa en AWS. Siguen pendientes las copias externas con restauración probada, la custodia de claves, las alertas externas y las verificaciones externas de P8.

## 12. P9: completar las redes objetivo y el MVP

Depende de P8 y gates individuales G-01/02/03. Requisitos: todos los [M] del PRD, incluidas expiración de keys, refresh preventivo, retención, alertas, eventos, rotación de firma e imagen MCP.

Completar la preparación de variantes de imágenes (MED-09) y E2E-26 antes de cerrar el MVP. Probar que validar nunca crea archivos, que una variante mantiene su requisito de aprobación si se referencia por ID y que el worker envía el resultado exacto. Comprobar que el resto de cuentas conserva su imagen de partida.

Repetir P4/P5 por cada red faltante. Mantener perfiles personales en LinkedIn; las páginas de organización son una entrega posterior (ACC-11). Bluesky requiere tratar la sesión AT Protocol y claves asociadas como unidad; usar los facets de URL del adapter y probar offsets UTF-8 con emojis y texto multibyte sin cambiar el texto visible (E2E-18). Ningún adapter declara reconciliación o idempotentCreate por intuición: registrar evidencia concreta.

Observar métricas durante al menos 14 días del piloto. Las métricas móviles de 28 días se marcan como ventana parcial hasta completarla; no extrapolar 14 días a una disponibilidad contractual mensual. El founder acepta desviaciones conocidas o exige corregirlas. Reportar éxito bruto junto al éxito atribuible a 2post y contar unknown como no exitoso.

Completar API-04 y E2E-36. Validar la cobertura OpenAPI de v1, importar Postman sin valores privados e instalar el paquete oficial de TypeScript en un consumidor limpio. Ejecutar en `test` los recorridos de backend y de SaaS, contrastar IDs, errores, webhooks y reintentos con las llamadas HTTP equivalentes. Verificar el registro de cambios y publicar instrucciones de migración si corresponde.

Avance de API-04 y E2E-36. `pnpm sdk:verify` instala el [SDK TypeScript](../sdk/README.md) desde el paquete local y comprueba ambos recorridos en `test`, incluida la recuperación de una respuesta perdida y el aislamiento entre clientes. `pnpm postman:verify` importa la [colección y el entorno vacío](../postman/README.md) con Newman, contrasta respuestas con OpenAPI y comprueba los dos recorridos con consentimiento simulado. Sigue pendiente la distribución pública del SDK.

Criterio de salida: X, LinkedIn y Bluesky available en live para texto e imagen, E2E completos, materiales de API-03 y API-04 entregados, objetivos medidos y un cliente MCP remoto conocido verificado. La compatibilidad de agentes personales se informa aparte. Solo entonces etiquetar MVP objetivo completo.

### Ampliaciones después del MVP

La primera ampliación añade Instagram profesional (G-08) y LinkedIn empresa (G-09). La segunda incorpora páginas de Facebook (G-10) y TikTok (G-11). Preparar los requisitos de revisión de Meta, LinkedIn y TikTok durante el piloto para anticipar dependencias externas. Ver [fuentes por red](references/INTEGRATION-RESEARCH.md#redes).

Antes de habilitar cada combinación de red, formato y tipo de cuenta, extender el catálogo de capacidades de REST y MCP y comprobar conexión, reconexión, selección de marca, límites, costos, autorización, envío, resultado y errores. Validar programadas y cancelación antes de ofrecerlas. Repetir los casos de permisos y aprobación de E2E-20 a E2E-23. Una prueba con una cuenta propia solo cubre el tipo de acceso probado.

- **Instagram profesional.** Probar una foto JPEG con pie de foto y rechazar texto solo o formatos incompatibles antes de reservar cuota. Comprobar la recuperación del contenedor de media tras una interrupción.
- **LinkedIn empresa.** Probar un miembro que administre una página. Verificar que elegir la página conserva la autoría corporativa y que perder el rol impide el envío sin recurrir al perfil personal.
- **Facebook.** Verificar el destino de página de davosdo.dev y la revocación del acceso del administrador. Probar que conectar Instagram no concede permisos de Facebook.
- **TikTok.** Probar un video con los controles de privacidad y el consentimiento exigidos por la red. Incluso con autonomía `direct`, REST y MCP deben indicar cuándo hace falta intervención humana. Si no puede completarse el consentimiento, el envío queda bloqueado.

#### Orden de los formatos después del MVP

1. Priorizar los [formatos de video](PRD.md#formatos-de-publicación-por-red). Probar un MP4 como Reel en Instagram y como video en TikTok durante la preparación de sus respectivas integraciones. Reutilizar la carga y validación de video para X, Bluesky, ambos tipos de cuenta de LinkedIn y Reels de páginas de Facebook. Verificar cada destino de forma independiente. Aplicar MED-13. Probar interrupción y reanudación por partes, finalización repetida, archivos incompletos y liberación de reservas. Medir coste y ocupación antes de ofrecer cuotas para video.
2. Antes de habilitar un destino de video, probar archivo incompatible, procesamiento asíncrono, vencimiento de la carga, respuesta incierta y recuperación sin duplicar el envío. Si se ofrece conversión, revisar la reproducción de la variante completa antes de aprobarla. La autorización del creador en TikTok se verifica por separado.
3. Después, evaluar galerías y carruseles, hilos explícitos de X y Bluesky, PDF de LinkedIn y fotos de TikTok. Probar orden y texto alternativo por imagen. Para hilos, definir coste, idempotencia y recuperación por segmento ante publicación parcial.

## 13. Trazabilidad y trabajo posterior

Cobertura principal por familia: API-01 a API-03 de P1 a P6 y API-04 en P9, IDN/KEY/ENV en P1; BRD en P1 y P6; APR en P2, P3 y P5; TGT/PST/IDM/ERR/STA en P2; PUB/EXE/RL en P3; ACC/GW/NET en P4 y P5; MED en P5; COST en P3 y P8; COM en P1, P3 y P8; RET y DEP en P8; WHK en P6; MCP de P0 a P5 con verificación integral en P7; SEC/OBS/MET se verifican de forma transversal y se cierran en P8/P9. EXT se conserva mediante ownership y límites de módulo, sin implementar el roadmap.

Cada entrega adjunta requisitos y AC cubiertos, migraciones, contrato OpenAPI actualizado, pruebas ejecutadas, resultado observable y gates pendientes. Un endpoint que devuelve un objeto fijo no satisface un AC de integración.

Después del MVP, abrir PRDs independientes para plataforma de pago self-serve y asistencia IA. La primera automatiza onboarding, identidad humana, checkout, suscripciones y renovaciones sobre el acceso comercial ya implementado. La segunda necesita elección de proveedor/modelo, credenciales API legítimas, presupuesto, privacidad y revisión humana del contenido resultante. La API de publicación sigue siendo la interfaz compartida.
