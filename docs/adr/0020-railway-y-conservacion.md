# 0020. Despliegue manual en Railway y conservación por plazos

El ensayo hospedado usa Railway Hobby. El [ADR 0022](0022-railway-para-el-piloto.md) extiende la decisión al piloto real.

## Despliegue desde un commit elegido

`railway up` sube un commit limpio a cada servicio. La configuración anterior exigía una imagen privada fijada por digest, y Hobby no descarga imágenes de registros privados. Conectar GitHub desplegaría cada push en los tres servicios a la vez, sin garantizar que la migración termine antes. La consecuencia es que una persona elige el commit y respeta el orden: migrador, worker y API.

El migrador es un servicio que termina. Un comando previo al despliegue en la API o el worker les daría la credencial que puede cambiar el esquema. Cada migración debe ser compatible con la versión que sigue en marcha. Volver a la versión anterior no deshace el esquema.

[`db/roles.sql`](../../db/roles.sql) concede permisos sobre las tablas actuales y sobre las que cree el migrador después. Sin los privilegios predeterminados, la primera tabla nueva dejaría sin acceso a la API y al worker. El ensayo local aplica el mismo archivo.

## Protección en cualquier proyecto de Railway

La API, el worker y el operador rechazan una base pública o un rol administrador en todo proyecto de Railway. Antes la comprobación dependía del nombre del proyecto, y bastaba otro nombre para omitirla. `TWOPOST_STAGE=production` solo se admite en el entorno `production`.

## Salud del worker

`/health/live` responde 503 si un trabajo del bucle lleva más de cinco minutos sin terminar. Una caída de PostgreSQL termina con error y no cambia la respuesta, porque reiniciar el proceso no la resolvería.

## Errores visibles sin datos

Los registros incluyen la operación, la clase del error y su código. El mensaje, la pila y los demás campos de una excepción ajena pueden contener SQL, URLs o tokens, así que se descartan. Un fallo de configuración nombra la variable y nunca su valor.

## Conservación

El worker aplica cada hora los plazos de [RET-01](../PRD.md) en lotes cortos. Cada clase falla por separado.

- El historial de una publicación terminal se borra a los 180 días. Se conserva si tiene un resultado incierto sin resolver o un incidente sin confirmar.
- Un evento del feed se borra a los 30 días. Si tiene una entrega de webhook, la fila permanece hasta que venza el historial de esa entrega, a los 180 días. La API deja de mostrarlo a los 30.
- Un envío finalizado no cierra el post editable. Para evitar borrar borradores reutilizables, el [archivo automático](../references/P8.md#archivo-automático-de-posts) requiere autorización administrativa por post y se desactiva al editarlo. El plazo de 90 días empieza cuando termina el último destino. El worker toma el mismo bloqueo de espacio que las escrituras editoriales y comprueba de nuevo el plazo antes de retirar el contenido. Conserva las fechas originales para que la limpieza no reinicie otros plazos. El [ADR 0028](0028-borrado-a-solicitud.md) cubre el borrado a solicitud del titular.
