# 2post · Catálogo comercial y presupuesto de lanzamiento

Versión: 1.0. Fecha: 2026-12-15. Catálogo de lanzamiento para la oferta alojada de 2post. Durante el piloto se comprobará la rentabilidad con consumo real. El cobro y la activación iniciales serán manuales.

Este documento fija los valores comerciales de [PRD COST y COM](PRD.md#124-costos-de-proveedor-cost). El [TRD](TRD.md#85-acceso-comercial-cuotas-y-prepago) define la aplicación técnica. Los precios de 2post son decisiones propias, no precios del proveedor ni rentabilidad validada.

## 1. Presupuesto de X

- Compra inicial: USD 50 de créditos de X, sin recarga automática.
- Tope de gasto de la consola: USD 100 por ciclo de facturación del proveedor.
- Tope interno: USD 90 por ese mismo ciclo, con alertas a USD 45, 72 y 90.
- Límite efectivo de envío: el menor entre presupuesto restante y saldo real financiado disponible, descontando reservas. Un saldo inicial de USD 50 no permite gastar USD 90.
- Conciliación diaria durante el piloto entre estimaciones de 2post y consumo de consola. Ante una diferencia que invalide el saldo o el tope, detener nuevos dispatch de X hasta corregirla.

La [tabla oficial de X](https://docs.x.com/x-api/getting-started/pricing), revisada el 2026-12-15, lista USD 0,015 por create sin URL y USD 0,200 con URL. También lista cobros por lecturas y otras operaciones. Los precios y la categoría real de cada operación se verifican con la app del piloto; no se presupone que media, polling y errores sean gratuitos.

X anuncia USD 20 promocionales para la primera tarjeta elegible y compra de créditos. Si la app cumple las condiciones y la consola los acredita, USD 50 comprados podrían dar USD 70 disponibles. El presupuesto base usa solo los USD 50 pagados. El incentivo de primera recarga automática y los créditos de xAI no cuentan como financiación del piloto. Ver [incentivos oficiales](https://docs.x.com/x-api/getting-started/free-credits).

Como referencia, USD 50 alcanzan para 3.333 creates sin URL o 250 con URL, antes de cualquier operación auxiliar. USD 90 cubrirían 6.000 o 450, respectivamente, si ese saldo estuviera financiado. Con 10 workspaces, 50 publicaciones por workspace y 50 % con URL, el costo de creates sería USD 53,75. Haría falta financiar más que la compra inicial de USD 50.

Estos importes cubren consumo de X. El límite independiente de infraestructura del piloto es de 5 USD al mes antes de impuestos. [C2.3](references/C2.3.md) prepara el ensayo en Railway Hobby, cuya cuota de 5 USD incluye 5 USD de consumo. La [infraestructura de AWS](references/C2.1.md), el dominio, el correo, el procesador de pagos y la operación tienen presupuesto separado. No representan el costo total de operar 2post.

## 2. Planes desde el lanzamiento

Una cuenta de facturación identifica al pagador. Una suscripción puede cubrir varios espacios del mismo titular. La agencia o el cliente también pueden financiar el espacio de la otra parte mediante una asignación comercial aceptada por ambos. Ser pagador permite ver el desglose contratado y su consumo agregado por espacio. El acceso a publicaciones, cuentas y credenciales se concede por separado.

Los límites de la tabla se aplican una vez por suscripción y se pueden distribuir entre espacios propios. Crear marcas es gratuito e ilimitado en todos los planes. Las marcas de un espacio comparten la capacidad asignada. Cada espacio tiene sus propias plazas, cuota mensual, consumo y saldo prepago de X. El operador puede reasignar capacidad libre con autorización del pagador. Se preservan las unidades consumidas o reservadas y las cuentas activas. Las publicaciones se imputan al espacio propietario de la marca aunque las ejecute un agente externo. Cambiar de pagador o de propietario conserva las operaciones anteriores en su espacio y período originales.

Por ejemplo, una suscripción Pro podría asignar 19 plazas a Davion Software y 5 a Personal, dejando una sin asignar. Es una simulación de capacidad para los 24 destinos deseados. Los permisos de cada red y el alcance real del piloto determinan qué cuentas se podrán activar.

Precios en USD por ciclo mensual completo, antes de impuestos. Gratis se identifica como `Sandbox` internamente. Ofrece cuentas reales de las redes habilitadas. El entorno simulado `test` está disponible en los tres planes.

| Plan | USD al mes | Cuentas activas | Publicaciones incluidas | Almacenamiento | X |
|---|---:|---:|---:|---:|---|
| Gratis | 0 | 3 | 30 | 1 GiB | Sin acceso real |
| Builder | 9 | 5 | 300 | 10 GiB | Bono único y prepago |
| Pro | 29 | 25 | 2.000 | 50 GiB | Bono único y prepago |

En el MVP, la cuota incluida cubre Bluesky y LinkedIn personal. El [bono de bienvenida](#bienvenida-a-una-suscripción-de-pago) es de USD 10 por suscripción de pago. Las [tarifas de X](#3-x-se-cobra-aparte) son independientes de la cuota incluida.

REST y MCP están disponibles en todos los planes. Una cuenta de X también ocupa una plaza del límite de cuentas del plan. Sandbox no permite conectar X live. Cada red se ofrece únicamente cuando ha superado su puerta de integración; cobrar un plan no habilita capacidades sin verificar.

`test` es gratuito y no tiene cuota comercial mensual; siguen vigentes rate limits, límites de almacenamiento y controles de abuso. Usa cuentas simuladas y nunca publica en redes reales.

### Unidad de facturación

**Una publicación confirmada en una cuenta de destino equivale a una unidad de consumo.** El plan se elige por cuentas sociales activas y publicaciones mensuales incluidas. El cliente puede ampliar cada recurso por separado sin cambiar de plan. REST y MCP comparten contadores. No se cobra por marca, agente, llamada a la API, herramienta MCP ni versión del contenido. Ver el [ejemplo de cierre de ciclo](adr/0009-consumo-por-destino.md#caso-de-control-al-cambiar-de-ciclo).

- **Cuentas activas.** Cada cuenta social `live` en estado `active` ocupa una plaza del espacio, incluida X. Una página y un perfil seleccionados en la misma autorización ocupan dos. Pasar a `disconnected` o `reconnect_required` la libera. Reactivar requiere capacidad disponible. Si falta una plaza, se conserva el historial y se informa al usuario sin desplazar otra cuenta. Reconectar una cuenta que ya estaba activa no duplica la plaza. Dar acceso a una agencia no crea otra conexión.
- **Publicaciones incluidas.** Cada destino de Bluesky o LinkedIn con resultado `published` descuenta una unidad. Texto, enlace e imagen de la misma publicación forman una unidad. Cambiar una variante o reprogramar conserva el destino. Una republicación explícita crea otro. Las redes y formatos futuros requieren confirmar su oferta antes de habilitarlos.
- **X.** Ocupa una plaza y usa solo su límite de seguridad y prepago por publicación confirmada. Nunca descuenta una publicación incluida. Mostrar el importe antes del envío en ambos canales.
- **Operaciones gratuitas.** Crear marcas, preparar borradores, validar, pedir aprobación, consultar resultados y operar en `test` no consume publicaciones ni prepago. Persisten los límites técnicos. Los archivos guardados cuentan en almacenamiento según §2.

| Acción | Efecto en la cuota del destino |
|---|---|
| Aceptar el envío directo o aprobar el lote | Reservar en el ciclo de aceptación, incluso para fechas futuras. Si falta capacidad o saldo, rechazar el lote sin efectos parciales. |
| Esperar la hora, despachar, reintentar automáticamente o recibir una aceptación pendiente | Mantener la misma reserva. |
| Confirmar la publicación | Pasar una unidad de reservada a consumida una sola vez. En X, capturar el importe reservado en su saldo separado. |
| Cancelar, vencer o fallar definitivamente sin publicación | Devolver la unidad al período original y liberar el saldo correspondiente, incluso si se contactó al proveedor. |
| Resultado incierto | Mantener la reserva hasta obtener evidencia. El cambio de ciclo no la desplaza. |
| Reintentar manualmente tras fallo definitivo | Volver a validar y reservar en el ciclo de la nueva aceptación. |

Ejemplo de davosdo.dev en el MVP. Un envío a LinkedIn personal, Bluesky y X con enlace reserva dos unidades incluidas y USD 0,25 de prepago de X. Si LinkedIn confirma, Bluesky falla definitivamente y X sigue incierto, se consume una unidad, se devuelve otra y los USD 0,25 siguen reservados. Si X confirma después se capturan solo esos USD 0,25. Tres cuentas cubiertas por la cuota general que confirman consumen tres unidades, aunque se hayan solicitado juntas.

La disponibilidad de publicaciones de un espacio es su asignación del ciclo menos consumo confirmado y reservas abiertas de ese ciclo, con mínimo cero. Quien tenga `billing:read` en todos los espacios de la suscripción puede consultar la capacidad base, las ampliaciones contratadas, la cuota efectiva y el remanente sin repartir. El resto de lectores solo puede consultar las asignaciones autorizadas. Una marca puede usar el disponible de su espacio. Cambiar de espacio requiere asignación explícita de capacidad libre. Un límite agotado bloquea la operación afectada y permite revisar las opciones. No se aumenta el plan, se compra capacidad ni se recarga X automáticamente.

### Ampliaciones recurrentes

Builder y Pro permiten combinar varios bloques de cada tipo en una suscripción y repartirlos entre espacios. Gratis conserva los límites de base. Cada bloque cuesta USD 5 por ciclo completo.

| Bloque | Incremento por ciclo completo | Si queda exactamente medio ciclo |
|---|---:|---|
| Cuentas activas | 5 plazas | USD 2,50 por las 5 plazas desde el alta |
| Publicaciones incluidas | 500 publicaciones | USD 2,50 por 250 publicaciones en el ciclo actual |
| Almacenamiento | 50 GiB | USD 2,50 por los 50 GiB desde el alta |

Ejemplo con Builder. Al contratar un bloque de cada tipo a mitad del ciclo, el cliente paga USD 7,50 adicionales. Sus límites pasan a 10 cuentas, 550 publicaciones y 60 GiB, descontando lo ya consumido o reservado. Si renueva todo, paga USD 24 por 10 cuentas, 800 publicaciones y 60 GiB. X se liquida por separado.

### Ciclos y cambios de capacidad

Cada suscripción renueva su cuota en el aniversario mensual de la activación. Todos sus espacios siguen el mismo ciclo. Una primera alta de pago inicia un mes completo, también al pasar de Gratis a Builder o Pro. En el piloto se verifica el pago antes de activar o renovar. Si vence el acceso, se conservan lectura, historial y trabajos aceptados. Reactivar después de una interrupción inicia un ciclo completo sin generar otro bono.

Se usa el día y la hora UTC de activación. El inicio se incluye y el fin se excluye. Si falta el día, usar el último día del mes y recuperar el original en el siguiente que lo tenga. Por ejemplo, el alta del 31 de enero de 2027 a las 15:00 UTC renueva el 28 de febrero y el 31 de marzo a la misma hora. El calendario editorial de cada cuenta conserva su propia zona horaria.

La renovación crea una cuota nueva, sin acumular sobrantes. Las reservas pendientes siguen en el ciclo de aceptación. Una liberación tardía no aumenta el cupo nuevo. Se mantienen las cuentas activas, los archivos, el saldo comprado de X y el bono pendiente mientras haya acceso de pago.

Las ampliaciones recurrentes se activan con consentimiento y pago confirmado. La fracción aplicable es el tiempo exacto restante dividido por la duración real del ciclo. Calcular el importe de todos los bloques del mismo recurso en una operación y redondear al centavo más cercano, con las mitades hacia arriba. Redondear las publicaciones hacia abajo a unidades enteras. Si la cuota resultante es cero, ofrecer el alta en la próxima renovación sin cobro actual.

Las reducciones de plan o de bloques entran en vigor al renovar. Si la ocupación anterior supera el límite, se conservan las cuentas, archivos y reservas. Para admitir nuevas cuentas o archivos se comprueba el margen del espacio y el de la suscripción. El exceso de un recurso deja disponibles los demás. Una subida de Builder a Pro a mitad de ciclo mantiene el aniversario. Aplicar la misma regla a la diferencia positiva de precio y de publicaciones, con las plazas y bytes completos de Pro. Conservar los bloques contratados hasta la renovación y mostrar al titular cuáles puede retirar entonces. Ningún cambio reinicia el consumo vigente.

### Capacidad multimedia

La suscripción incluye almacenamiento que el operador distribuye entre espacios según las instrucciones del pagador. Cada asignación cubre los bytes de archivos preparados, temporales, variantes y copias de sus marcas. Un archivo usado en varios destinos ocupa espacio una vez. Una copia a otra marca consume su tamaño en destino. Los adjuntos subidos de nuevo con otro ID cuentan por separado.

Con cuatro cupos mensuales completos de destinos incluidos, una imagen distinta de 5 MiB por destino ocuparía 600, 6.000 y 40.000 MiB, respectivamente. Es un escenario de prueba para una retención de 90 días que puede cruzar cuatro meses de cuota. La biblioteca, los borradores, X y las variantes también consumen espacio y pueden agotar el margen.

Como ejemplo, una suscripción Pro podría asignar 40 GiB a Davion Software y 10 GiB a Personal. Solo se redistribuye espacio libre. El consumo y las reservas permanecen en su espacio al cambiar de ciclo. Si un plan inferior deja el espacio por encima del límite, se conservan los datos y trabajos aceptados. Se bloquean nuevas escrituras que aumenten la ocupación. No hay recargas automáticas ni cargos por exceso. El entorno `test` tiene un tope técnico separado.

Durante el piloto, medir el coste de almacenamiento, solicitudes, transferencias y procesamiento según las [fuentes operativas](references/INTEGRATION-RESEARCH.md#almacenamiento-multimedia). Las solicitudes, archivos de trabajo, copias de respaldo y conversiones fallidas son costes operativos. Recalcular el tamaño de los planes al introducir video, con datos de peso, reproducción, conversión y frecuencia de reutilización.

## 3. X se cobra aparte

Tarifa inicial de 2post por Publication confirmada, separada de la suscripción:

- Sin URL: USD 0,02.
- Con URL: USD 0,25.
- Cuota inicial de seguridad: 50 Publications de X por espacio y ciclo de suscripción, configurable por el operador tras revisar saldo, uso y presupuesto global.

El cliente paga por adelantado mediante el medio externo acordado y el operador acredita el saldo después de verificarlo. El saldo interno de 2post no es un crédito de X ni se transfiere a la consola de X. No hay sobreconsumo ni cargo posterior automático. Las condiciones de devolución y el tratamiento de impuestos y comisiones deben figurar en la oferta al cliente antes del primer cobro.

Durante el piloto, el cliente elige el importe de la recarga en USD y el espacio que recibirá el saldo. Mostrar el importe a pagar y el saldo que se acreditará antes de aceptar. El saldo comprado no se reinicia con la cuota mensual. Mientras el espacio no cuente con un plan que habilite X, se preservan el saldo y las reservas anteriores sin permitir nuevos envíos a esa red. Una devolución se registra como ajuste auditado, sin modificar consumos confirmados.

Se muestra la tarifa y se reserva saldo al aceptar. Confirmar `published` convierte la reserva en cargo. Un fallo definitivo sin publicación confirmada libera el saldo; un `unknown` lo mantiene reservado hasta resolución. Un retry automático no cobra otra vez. Un retry manual tras fallo definitivo vuelve a reservar. El retry reconocido desde `unknown` reserva una nueva generación; ambas generaciones pueden cobrarse si ambas publicaciones se confirman, y se informa antes de autorizarlo. El coste upstream de intentos fallidos y automáticos lo asume 2post.

La diferencia nominal entre tarifa y costo de create es USD 0,005 sin URL y USD 0,05 con URL: 25 % y 20 % de la tarifa, respectivamente. No es margen neto: faltan lecturas, media, intentos fallidos, comisiones, infraestructura y soporte. Si la medición real consume esa diferencia, ajustar la tarifa para operaciones nuevas; no modificar retroactivamente las ya aceptadas.

El [adaptador de X candidato para P0](https://unpkg.com/@opencoredev/social-sdk@0.6.0/dist/platforms/x.js) llama a [Media Metadata](https://docs.x.com/x-api/media/create-media-metadata) cuando se proporciona texto alternativo. La [tarifa de X](https://docs.x.com/x-api/getting-started/pricing) publica USD 0,005 por esa operación. Si la consola factura una de esas solicitudes además del envío sin enlace, los USD 0,020 de ingreso cubren exactamente USD 0,015 + 0,005. Una lectura, otro intento o una comisión adicional arrojarían una contribución negativa para ese envío. Incluir texto alternativo en las pruebas y conservar la accesibilidad. Medir el coste por operación para decidir si hace falta una nueva versión de las tarifas.

## 4. Piloto y cobro manual

El piloto puede incorporar de 3 a 5 design partners con concesión gratuita de duración explícita y hasta 50 Publications de X por workspace durante el piloto. El operador registra la concesión y su presupuesto. Es una excepción acotada; el plan gratuito público mantiene 0 X live.

Para lanzar de pago no hace falta un dashboard ni un motor de suscripciones. El operador verifica un pago externo, registra su referencia única, activa Builder o Pro y sus bloques con vigencia y límites, concede el bono solo al primer pago y acredita el prepago de X adquirido. Repetir una referencia no duplica derechos ni saldo. Un comando de operador autenticado ejecuta esos cambios y conserva auditoría; una API key de cliente nunca puede autoactivarse.

Cada oferta identifica la versión del catálogo, el plan, los bloques, las fechas UTC de inicio y fin, los recursos asignados, el importe a pagar ahora y el de una mensualidad completa. Mostrar recargas y descuentos por separado. Las renovaciones del piloto requieren confirmación manual. Cambiar una tarifa exige una versión nueva y aceptación del pagador. Se conserva el precio de las publicaciones ya reservadas.

Antes de lanzar se verifica el ciclo de activación, recarga, expiración, cancelación, devolución o ajuste y recuperación tras error. Un pago no confirmado no habilita acceso. El procesador concreto se elige durante preparación comercial; esta tarea no crea cuentas de cobro ni envía enlaces a clientes.

## 5. Automatización posterior

El registro público, el login del panel, el checkout integrado y las renovaciones automáticas forman una entrega posterior. Esa entrega automatiza el cobro de la suscripción y reutiliza las asignaciones y el registro idempotente de derechos y saldo por espacio. La asistencia IA y sus costos se especifican por separado.

## 6. Revisión de precios del 15 de diciembre de 2026

La prioridad es ofrecer una entrada asequible a profesionales y pequeñas empresas y permitir que agencias y SaaS amplíen capacidad sin migrar sus integraciones. Se mantiene el prepago de X con importe visible antes de enviar. Los planes de §2 y las tarifas de §3 siguen siendo la base del piloto. Las ampliaciones se contratan por recurso. La validación económica durante el piloto determinará si conviene ajustar una versión posterior.

### Caso de Davion Software y Personal

Pro cubre la cartera de siete marcas por su número de cuentas activas. En el MVP se prevén 14 cuentas activas entre X, Bluesky y LinkedIn personal. La cartera completa tendría 24 cuentas cuando se habiliten los demás destinos. Pro permite asignar entonces 19 plazas a Davion Software, 5 a Personal y conservar 1 libre. La disponibilidad de cada integración y las condiciones de los formatos futuros siguen sujetas a verificación.

El titular prevé ocho publicaciones mensuales por cuenta de X, dos con enlace y seis sin enlace. Las seis cuentas de Davion pertenecen a la empresa y a sus cinco productos. La séptima corresponde a davosdo.dev. Se asume que todos los envíos se aceptan en el mismo ciclo y se confirman una vez.

| Espacio | Cuentas X | Sin enlace | Con enlace | Cuota usada | Consumo de saldo |
|---|---:|---:|---:|---:|---:|
| Davion Software | 6 | 36 | 12 | 48 de 50 | USD 3,72 |
| Personal | 1 | 6 | 2 | 8 de 50 | USD 0,62 |
| Total | 7 | 42 | 14 | Límites separados | USD 4,34 |

**Un cliente con esta cartera pagaría el equivalente a USD 33,34 al mes** antes de impuestos. La suscripción aporta USD 29 y las confirmaciones de X consumen USD 4,34 de prepago. La recarga de saldo puede hacerse en otro momento y por un importe distinto. El cálculo supone que los demás destinos caben en el cupo contratado y que no se compra capacidad adicional.

En la cuenta interna del titular, distinguir ese precio de venta del coste de operar 2post. Las 56 solicitudes de creación costarían USD 3,43 al proveedor, con una diferencia de USD 0,91 frente a la tarifa pública de X. Si todas llevan una solicitud facturable de metadatos, se añaden USD 0,28 y quedan USD 0,63 antes de cualquier otro coste. Se excluyen lecturas, intentos adicionales, infraestructura, soporte, impuestos y comisiones. Falta medir estos conceptos para estimar rentabilidad.

| Envíos por cuenta X al mes | Con enlace por cuenta | Consumo de X | Pro más consumo | Límite de Davion |
|---:|---:|---:|---:|---|
| 8 | 0 | USD 1,12 | USD 30,12 | 48 de 50 |
| 8 | 2 | USD 4,34 | USD 33,34 | 48 de 50 |
| 8 | 8 | USD 14,00 | USD 43,00 | 48 de 50 |
| 12 | 6 | USD 11,34 | USD 40,34 | Requiere 72 |
| 30 | 15 | USD 28,35 | USD 57,35 | Requiere 180 |

El límite de X protege el presupuesto del proveedor y se aplica a cada espacio. El saldo de Personal y sus 42 envíos restantes no amplían Davion. Con nueve envíos por cuenta, Davion necesitaría 54. Recomiendo avisar al 80 % del límite y evaluar con el operador un tope de 75 para Davion si se prevé superar los 50. Mantener el tope actual hasta comprobar saldo y presupuesto. Subir el límite no acredita dinero.

### Elegir la combinación de menor coste

Comparar cada plan elegible con los bloques necesarios para cubrir los tres recursos. Por cada exceso positivo, dividir por el tamaño de su bloque y redondear hacia arriba. Sumar USD 5 por bloque al precio base. Comparar ciclos completos antes de aplicar el prorrateo de la primera compra. Gratis solo es elegible si cumple todos los límites sin X.

| Escenario | Cuentas | Publicaciones sin X | Almacenamiento máximo del ejemplo | Combinación recomendada | USD al mes sin X |
|---|---:|---:|---:|---|---:|
| Profesional sin X | 3 | 30 | 1 GiB | Gratis | 0 |
| davosdo.dev con X | 5 | 300 | 10 GiB | Builder | 9 |
| Davion y Personal en el MVP | 14 | 300 | 10 GiB | Builder con dos bloques de cuentas | 19 |
| Las siete marcas en las seis redes previstas | 24 | 300 | 10 GiB | Pro, por empate con Builder ampliado | 29 |
| Agencia con diez clientes | 30 | 2.000 | 50 GiB | Pro con un bloque de cuentas | 34 |
| SaaS | 100 | 2.000 | 50 GiB | Pro con quince bloques de cuentas | 104 |

Los volúmenes y el almacenamiento de la tabla son supuestos de dimensionamiento. Para los 14 destinos previstos en el MVP se pueden asignar 11 plazas a Davion y 3 a Personal. Si las demás redes y los archivos caben en Builder ampliado, los USD 4,34 de X elevan el consumo mensual equivalente de USD 19 a USD 23,34 después de agotar el bono.

El caso del SaaS exige validar la disposición a pagar frente a alternativas por volumen. Evitar prometer precio ilimitado, soporte dedicado o condiciones de video sin medir su coste. Si el volumen de cuentas inactivas domina el precio, probar una oferta por uso con clientes SaaS antes de crear otro plan público.

En caso de empate, mostrar la alternativa con mayor capacidad incluida. El titular decide si acepta el cambio. Si vence una ampliación se conservan los trabajos aceptados y las cuentas existentes. Solo se bloquean los incrementos que superen el límite vigente.

### Validación económica del piloto

1. Conciliar por espacio las confirmaciones de X y por aplicación todos los costes del proveedor. Separar ingresos por suscripción, saldo recargado, saldo consumido y promociones. No sumar una recarga y su consumo como dos ingresos del modelo.
2. Reservar presupuesto para las concesiones. Cinco espacios con 50 publicaciones gratuitas y todos los envíos con URL agotarían los USD 50 iniciales solo en creación. Cinco socios pueden gestionar más de cinco espacios. Acotar los espacios beneficiarios y el gasto total antes de conceder acceso. La cartera propia también consume el fondo común.
3. Medir el coste completo de cada tipo de envío. Si los USD 0,02 sin enlace no cubren el coste medio de esa categoría, probar USD 0,03 para nuevas operaciones. En el caso de referencia supondría USD 0,42 adicionales al mes y un total de USD 33,76. Revisar por separado los USD 0,25 con enlace.
4. Registrar por plan cuentas activas, publicaciones confirmadas y fallidas, almacenamiento, transferencia, procesamiento, comisiones de cobro, soporte y coste de operación manual. Con esos datos, calcular la contribución por suscripción y las suscripciones necesarias para cubrir los costes fijos. Hoy no hay evidencia para fijar el punto de equilibrio.
5. Preguntar a profesionales, agencias e integradores qué capacidad agotan primero y contrastar la intención de pago con una renovación real. Antes de extender el modelo a más redes, decidir qué envíos consumen la cuota incluida y recalcular almacenamiento y procesamiento de video.

### Referencias de mercado

Precios públicos consultados el 2026-12-15. Las unidades de cada servicio son diferentes. Para comparar el coste de una cartera hace falta conocer las cuentas, los envíos por destino, las redes, los enlaces y el tipo de acceso requerido.

| Servicio | Qué vende | Qué implica para 2post |
|---|---|---|
| [Post for Me](https://www.postforme.dev/pricing) | USD 10 al mes por hasta 1.000 publicaciones exitosas y cuentas ilimitadas. Contempla subir de plan al exceder el volumen. | Para una aplicación con muchos clientes de baja actividad, Builder puede agotarse por cuentas antes de acercarse a 300 envíos. El precio por sí solo explica mal por qué elegir 2post. |
| [Zernio](https://zernio.com/pricing) | Dos cuentas gratuitas y tarifas por tramos de cuentas, con los costes de API de X separados. Incluye analítica e inbox. | Hacer visible el gasto variable por separado. En el MVP de 2post la propuesta comercial descansa en la publicación, los permisos y las aprobaciones desde REST y MCP. |
| [Upload-Post](https://www.upload-post.com/pricing/) | El plan de cinco perfiles aparece por USD 16 al mes con pago anual de USD 192. Los enlaces en X tienen un suplemento de USD 19 al mes para hasta 50 envíos con enlace. | Un perfil puede reunir varias redes. No equiparar cinco perfiles con cinco cuentas individuales. La tarifa por operación de 2post permite pagar por enlaces ocasionales. |

Para vender a agencias y productos integrados conviene demostrar con un caso de prueba el aislamiento de dos clientes, la delegación, el registro de quién aprobó cada destino y el control del gasto. No asumir que esas funciones son exclusivas ni que justifican por sí solas una prima.

## 7. Bono de X y evaluación de Post for Me

El bono es una decisión comercial de 2post y se mantiene separado del coste y de los incentivos del proveedor.

### Bienvenida a una suscripción de pago

Builder y Pro incluyen **USD 10 de saldo promocional de 2post para X, una sola vez por suscripción de pago**. El primer pago verificado de Builder o Pro genera una única concesión. Repetir la confirmación, renovar, reactivar la misma suscripción, cambiar de plan o añadir espacios, marcas y cuentas conserva la concesión original. Sandbox y las operaciones simuladas quedan fuera.

El pagador distribuye el bono entre espacios sin superar los USD 10 en total. Cada espacio conserva por separado su saldo promocional, el prepago y sus reservas. El bono se conserva al renovar y se pausa al perder el acceso de pago. Volver a un plan de pago con la misma suscripción reactiva solo el remanente. Las reservas aceptadas se respetan. Una liberación devuelve el importe a su saldo de origen, incluso si queda pausado. El bono solo cubre publicaciones de X y no representa dinero recargado ni saldo retirable.

REST y MCP muestran antes de aceptar cada destino la tarifa, cuánto cubre el bono y cuánto se necesita de prepago. Reservar primero la promoción y después la diferencia del saldo pagado, incluso si un mismo envío utiliza ambos. Si falta saldo, indicar el importe necesario y esperar una recarga explícita. Se aplican las mismas reglas a los envíos programados. Confirmar el consumo al publicar, devolver cada parte a su origen al liberar la reserva y mantener ambas partes reservadas ante un resultado `unknown`. Conservar cuotas, aprobaciones y límites globales.

Para las siete cuentas del ejemplo, repartir USD 8,57 a Davion Software y USD 1,43 a Personal en proporción al uso. Se suponen 56 publicaciones confirmadas por mes, 14 de ellas con enlace, sin reservas de otros meses. Los importes están en USD.

| Período | Bono usado | Bono restante | Prepago Davion Software | Prepago Personal | Pro más prepago consumido |
|---|---:|---:|---:|---:|---:|
| Mes 1 | 4,34 | 5,66 | 0,00 | 0,00 | 29,00 |
| Mes 2 | 4,34 | 1,32 | 0,00 | 0,00 | 29,00 |
| Mes 3 | 1,32 | 0,00 | 2,59 | 0,43 | 32,02 |
| Mes 4 y siguientes | 0,00 | 0,00 | 3,72 | 0,62 | 33,34 |

El último importe mide consumo antes de impuestos. La fecha y el importe de cada recarga pueden diferir. El bono completo equivale a 500 publicaciones sin enlace o a 40 con enlace, sujeto a la cuota mensual de 50 por espacio.

Con la [tarifa directa de X](https://docs.x.com/x-api/getting-started/pricing), esos extremos cuestan USD 7,50 y USD 8,00 solo en creación. Si se gastan los USD 10 en enlaces durante el primer mes, quedarían USD 1 de la primera mensualidad de Builder y USD 21 de Pro antes de metadatos, otros envíos, comisiones, infraestructura y soporte. El coste total puede superar esos USD 8.

En el piloto, comprobar financiación antes de aceptar cada alta de pago. Si no se puede respaldar el bono, pausar nuevas altas antes de cobrar. La concesión gratuita del piloto termina al pasar a pago y no se suma al bono. Seis bonos agotados con enlaces consumirían USD 48 de los USD 50 iniciales solo en creación. Reservar margen para operaciones auxiliares, cartera propia y compromisos existentes antes de ofrecerlos. Medir coste por alta, uso y renovación por plan.

### Coste de Post for Me frente a X directo

[Post for Me](https://www.postforme.dev/pricing) ofrece hasta 1.000 publicaciones exitosas al mes por USD 10 y [anuncia que incluye la API de X](https://www.postforme.dev/compare/late). Su [guía de Quickstart](https://github.com/DayMoonDevelopment/post-for-me/blob/0355a5f21a005aded3be776fe6133b2f06908dda/docs/quickstart-x-limits.md) y el [despliegue de las cuotas](https://github.com/DayMoonDevelopment/post-for-me/blob/0355a5f21a005aded3be776fe6133b2f06908dda/docs/team-credit-rollout.md) documentan una versión sin topes específicos de X y otra con límites compartidos por equipo. Falta verificar la versión y la aplicación efectiva para una alta de 2post. Precios mensuales mínimos si se contrata el servicio solo para X y se usan las credenciales de Post for Me.

| Uso mensual de X | Creación directa | Quickstart sin topes de X | Quickstart con topes v2 |
|---|---:|---:|---:|
| Una cartera de 56 envíos, 14 con enlace | USD 3,43 | USD 10 | USD 10 |
| Dos carteras, 112 envíos, 28 con enlace | USD 6,86 | USD 10 | USD 25 |
| Tres carteras, 168 envíos, 42 con enlace | USD 10,29 | USD 10 | USD 25 |

El umbral de 164 envíos con un 25 % de enlaces solo aplica al plan de USD 10 sin topes específicos de X. Con la política v2 caben 420 envíos de X, como máximo 20 con enlace. Manteniendo exactamente esa proporción solo caben 80 envíos, por USD 4,90 de creación directa. El plan de USD 25 permite 50 enlaces entre 1.050 envíos de X. En los ocho tramos publicados, agotar ambos límites de X iguala como máximo el precio del plan en creación directa. Ver la [comprobación económica](references/POST-FOR-ME.md#comprobación-económica).

Si ya se paga Post for Me para otras redes, comparar el coste adicional de X y la capacidad disponible antes del siguiente tramo. Contabilizar una sola ruta por envío. En White Label sumar el coste de la API propia cuando corresponda. Los costes auxiliares, la operación y el tiempo de integración se miden por separado.

Mantener la integración directa como referencia del MVP. Aplicar los [criterios de validación de Post for Me](references/POST-FOR-ME.md#criterios-para-decidir) antes de decidir si conviene para Instagram profesional, LinkedIn empresa o el volumen agregado de X. Si se elige una ruta gestionada, revisar la tarifa al cliente con el coste observado y explicar qué cubre el prepago.
