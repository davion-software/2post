# 0028. Borrado a solicitud del titular

Decisión del 26 de diciembre de 2026. Completa el [ADR 0020](0020-railway-y-conservacion.md) para RET-02.

El [operador privado](../references/P8.md#borrar-datos-a-solicitud-del-titular) verifica la solicitud fuera del servicio. La vista previa identifica el recurso, el espacio, el entorno y las cantidades afectadas. La confirmación vincula el alcance, el ID, la versión del recurso y el resumen. El rol de PostgreSQL autoriza la operación. La huella sirve para detectar un resumen desactualizado.

Borrar en cascada rompería las referencias de consumo y permitiría repetir un envío al perder su recibo. Conservamos las relaciones internas, fechas, estados técnicos y movimientos comerciales. Quitamos los datos de contenido y acceso, incluidos los que se repiten en revisiones, solicitudes de aprobación y respuestas guardadas. En borrados parciales, invalidamos los recibos afectados hasta su vencimiento. Una nueva petición con la misma clave se rechaza. Una copia que ya pertenece a otra marca tiene identidad propia.

## Envíos en curso

La transacción bloquea el espacio y los destinos antes de comprobar las cifras. Cancela los envíos que aún no han salido y liquida sus reservas. Si ya se autorizó una llamada, registra la espera y conserva la evidencia. El worker puede terminar esa llamada. La espera impide otro envío del recurso. El operador vuelve a revisar las cifras y confirma de nuevo.

Un resultado incierto exige resolución o aceptación expresa de la pérdida de evidencia. En el segundo caso, 2post marca el destino como fallido con `evidence_erased` y bloquea el reintento. No demuestra que la red rechazara la publicación. Una confirmación tardía puede requerir conciliación comercial.

## Recuperación

El comprobante se conserva fuera de la base junto al expediente del titular. Una copia anterior al borrado carece de ese registro. El operador contrasta los comprobantes y reaplica los borrados en la base recuperada antes de liberar los procesos. El servicio detecta solicitudes en espera presentes en la copia, pero depende del registro externo para conocer las posteriores.
