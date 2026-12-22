# 0015. Imágenes temporales en el piloto local

El piloto necesita preparar una imagen una vez, mostrar a la persona que aprueba los mismos bytes que recibirá el adaptador y conservarlos incluso si el borrador cambia. El enlace de una carga previa al proveedor puede caducar antes de un envío programado.

Guardamos los bytes preparados en PostgreSQL en una columna privada `bytea` de hasta 5 MiB. Esto permite compartirlos entre la API y el worker, comprobar su digest en la base y confirmar el cambio de reserva a ocupación en la transacción que hace visible el archivo. Una reserva abandonada caduca a las 24 horas. El archivo original se descarta al preparar la imagen. Los bytes quedan fuera de la cola, los eventos, las respuestas editoriales y los registros de actividad.

La API comprueba los permisos y el recibo antes de procesar la imagen. La preparación ocurre fuera de la transacción para evitar mantener bloqueado el espacio mientras se transforma el archivo. Al terminar, vuelve a comprobar los permisos y la clave bajo bloqueo. Dos solicitudes pueden preparar la misma imagen en paralelo. Solo una reserva capacidad y confirma en una transacción la imagen, la ocupación, el evento y el recibo. Un fallo revierte el conjunto. La limpieza de reservas abandonadas sigue cubriendo las creadas por versiones anteriores.

Cada referencia identifica el recurso y el ámbito mediante claves foráneas compuestas. El borrador modifica sus referencias al editarse. Las aprobaciones y publicaciones conservan las suyas y fijan la huella, las dimensiones y el texto alternativo en el contenido revisado. La versión de la fila puede cambiar por mantenimiento. El identificador de los bytes y la huella permanecen fijos.

El recolector toma bloqueos exclusivos por lotes, omite filas bloqueadas y comprueba la retención antes de borrar. Asociar una imagen exige un bloqueo compartido dentro de la misma transacción que guarda la referencia. Liberar capacidad y borrar los bytes es una sola operación transaccional.

Este diseño aumenta el volumen de WAL y de las copias de PostgreSQL. Se limita al piloto. Antes de alojar la [biblioteca](0006-biblioteca-multimedia.md) en producción, migrar a almacenamiento de objetos privado, comprobar las huellas durante la copia y conciliar las reservas y objetos huérfanos. La [guía de P5](../references/P5.md) recoge el contrato y las pruebas.
