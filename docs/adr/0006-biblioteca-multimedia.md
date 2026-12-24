# 0006. Biblioteca multimedia por marca

Diseño para [REST y MCP](../TRD.md#64-imágenes). El MVP cubre imágenes y prepara la reutilización de archivos, las variantes y su coste. El video se incorpora después. Desde el 24 de diciembre de 2026 se puede [guardar, etiquetar y buscar imágenes](../references/P5.md#guardar-una-imagen-en-la-biblioteca) de una marca y [copiarlas a otra](../references/P5.md#copiar-una-imagen-a-otra-marca). También se pueden [preparar variantes](0026-variantes-de-imagen.md). El almacenamiento de objetos sigue pendiente.

## Una imagen de Mamiro, tres usos

1. Un agente carga una imagen para Mamiro. 2post comprueba el archivo, elimina los metadatos innecesarios y devuelve un `mediaId`. La imagen empieza como temporal. El agente la guarda expresamente en la biblioteca con el nombre «Lanzamiento de Mamiro» y la etiqueta `lanzamiento`.
2. En el [borrador multired](0005-publicacion-multired.md) el agente puede usar el mismo ID en X y Bluesky y en publicaciones posteriores. Cada referencia admite su propio texto alternativo. Cambiar el nombre o las etiquetas deja intacto el contenido ya revisado.
3. Si otra cuenta necesita dimensiones diferentes, el agente prepara una variante. Recibe un ID distinto y el revisor ve la imagen de partida y el resultado. Guardar la variante en la biblioteca permite reutilizarla, siempre con la revisión de MED-09.
4. Para anunciar el producto desde Davion Software, un agente autorizado copia la imagen a esa marca. El nuevo ID se puede guardar o usar en otro Post. Eliminar la imagen de Mamiro no rompe la copia de Davion.

Si la imagen preparada ocupa 3 MiB, usarla en diez publicaciones sigue ocupando 3 MiB. Crear una variante de 1 MiB y copiar solo la imagen de partida a Davion Software deja 4 MiB en Mamiro y 3 MiB en la marca corporativa. Ambas pertenecen al mismo espacio y suman 7 MiB. Personal conserva su asignación íntegra. Cada publicación sigue las reglas de consumo de su red.

## Qué significa guardar

La biblioteca es una propiedad del archivo de la marca. Guardar o retirar un archivo de la biblioteca cambia su conservación y visibilidad en el listado, sin mover ni duplicar sus bytes. Una URL temporal sirve para entregar contenido y caduca. El `mediaId` identifica la versión exacta que usan el Post, la aprobación y el worker.

| Situación                                                                       | Cuándo se puede limpiar                                             |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Carga incompleta                                                                | Al vencer la sesión, como máximo a las 24 horas                     |
| Temporal sin uso                                                                | Tras 7 días consecutivos sin referencias ni conservación explícita  |
| Guardado en biblioteca                                                          | Al retirarlo vuelve a ser temporal y se evalúan las demás reglas    |
| Borrador editable, revisión humana pendiente, envío activo o resultado incierto | Mientras exista una de estas referencias se conserva                |
| Archivo usado por publicaciones terminadas                                      | Como mínimo 90 días desde el último destino terminal que lo utiliza |
| Origen necesario para revisar una variante                                      | Mientras se conserve la variante que lo necesita                    |

Se aplica la protección que venza más tarde. Una publicación programada a seis meses mantiene sus archivos durante toda la espera. Cancelar una sola cuenta no libera la imagen de otra. El borrado extraordinario solicitado por el titular sigue [RET-02](../PRD.md#144-retención-y-borrado-ret).

## Copias y control de acceso

Una referencia compartida entre marcas haría depender el historial del cliente de los permisos y la conservación de otra biblioteca. Por eso cada copia tiene bytes, ID, permisos, retención y consumo propios. La acción exige autorización explícita para exportar desde el origen y escribir en el destino, incluso entre espacios propios. Queda prohibido cruzar entre `test` y `live`.

Copiar una variante exige incluir explícitamente los archivos de origen necesarios para la vista previa y reservar espacio para todos ellos. Se conservan las reglas de revisión. Los identificadores se reconstruyen en destino. La copia no transfiere publicaciones, aprobaciones, nombres internos, etiquetas ni permisos. Una transferencia completa de propiedad de marca sigue el [procedimiento de entrega](0004-organizaciones-y-marcas.md).

## Capacidad y operación

Cada espacio descuenta los bytes de sus archivos preparados y reserva capacidad para escrituras en curso. Reutilizar un ID no genera otra reserva. Cada nueva carga, variante o copia consume su propio tamaño. No se deduplica por hash entre clientes. El hash permite comprobar integridad sin revelar si otra marca posee el mismo archivo.

Si falta espacio, se impiden nuevas escrituras que aumenten el consumo. El usuario puede reutilizar un archivo disponible, liberar espacio o solicitar una reasignación. Se mantienen la lectura y los envíos aceptados. La ocupación persiste al cambiar de ciclo de suscripción. El [plan comercial](../COMMERCIAL-PLAN.md#capacidad-multimedia) separa almacenamiento, publicaciones y saldo de X.

El diseño del servicio alojado prevé archivos privados en Amazon S3. El [ADR 0019](0019-piloto-aws.md) actualiza el alojamiento. PostgreSQL conserva su identidad, procedencia, referencias y estado. Los procesos de limpieza comprueban las referencias antes de retirar un archivo. Las [precauciones operativas](../references/INTEGRATION-RESEARCH.md#almacenamiento-multimedia) cubren enlaces temporales y cargas de video incompletas.
