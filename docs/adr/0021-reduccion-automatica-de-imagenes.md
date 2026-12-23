# 0021. Reducción automática de imágenes que no caben

Una foto normal de móvil puede superar los 2.000.000 bytes que admite Bluesky, o los 5 MiB del producto una vez preparada. El diseño original la rechazaba y reservaba cualquier cambio de tamaño a una variante explícita con aprobación humana. Obligaba a quien integra la API a resolver un problema que no puede prever.

2post reduce las dimensiones de la imagen, sin recortar ni cambiar el formato, solo cuando no cabe. El propietario del producto lo decidió el 23 de diciembre de 2026.

- Si la imagen preparada supera 5 MiB, se guarda reducida. La respuesta incluye las dimensiones originales en `resizedFrom`.
- Si supera el límite más bajo de las redes, se prepara además una copia. Solo la reciben las redes donde no cabe la imagen. El destino lo indica en `warnings` con el código `media_resized`.

La copia se crea al cargar la imagen. Hacerlo al validar daría efectos a una consulta, y hacerlo en el worker enviaría bytes que nadie ha revisado. Cada destino fija la huella de los bytes que recibirá, así que la persona que aprueba ve la copia exacta. La reducción automática no exige aprobación por sí misma. Las variantes explícitas de MED-09, que también cambian el formato, la mantienen.

Las reducciones parten de la imagen ya preparada. Decodificar otra vez el original elevó el pico de una foto progresiva de 25 MP de unos 290 a 596 MB, por encima del límite de la API. El precio es una segunda compresión en JPEG y WebP. Cada reducción deja de reintentar a los cinco segundos, porque solo se convierte una imagen a la vez. Si no se consigue la copia, la imagen se acepta para las redes donde cabe.

La copia vive en la misma fila que la imagen y comparte su conservación, traspaso y borrado. No descuenta almacenamiento contratado porque la crea 2post. Puede añadir hasta 2 MB por imagen a la base.

Las imágenes cargadas antes de este cambio no tienen copia. Si no caben, siguen bloqueadas con `media_invalid_for_network` y hay que volver a cargarlas. El worker debe actualizarse antes que la API, porque la versión anterior no encuentra los bytes de una copia reducida. Por la misma razón, antes de volver a una versión anterior hay que esperar o cancelar los envíos programados que lleven `media_resized`.
