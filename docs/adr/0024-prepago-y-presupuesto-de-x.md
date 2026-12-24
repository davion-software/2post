# 0024. Tres límites antes de gastar en X

Decisión del 24 de diciembre de 2026. Aplica COST-01 a COST-05 del [PRD](../PRD.md). La [guía P10](../references/P10.md) explica cómo configurarlo.

X cobra a 2post por petición, también si la publicación falla. Al cliente se le cobra solo una publicación confirmada. Son dos cuentas distintas y se controlan por separado:

| Límite                             | Se reserva          | Se gasta                 | Se devuelve                    |
| ---------------------------------- | ------------------- | ------------------------ | ------------------------------ |
| Saldo del espacio, primero el bono | Al aceptar el envío | Al confirmar `published` | Fallo definitivo o cancelación |
| Cuota del espacio, 50 por ciclo    | Al aceptar          | Al confirmar             | Igual que el saldo             |
| Presupuesto global de 2post        | Al aceptar          | Antes de cada intento    | Solo si no hubo intento        |

Un resultado `unknown` conserva el saldo reservado. Reintentarlo con riesgo reconocido reserva otro importe, porque ambas publicaciones pueden existir.

El presupuesto es una sola fila bloqueada durante la transacción. Serializa las aceptaciones de X de todos los espacios, a cambio de no superar nunca el límite. Si no hay fila registrada, X no acepta envíos. El límite efectivo es el menor entre el saldo de la consola y el tope mensual, menos lo reservado.

El bono asignado y el saldo comprado se guardan como totales, con lo gastado y lo reservado en columnas propias. Repartir otra vez la suscripción no devuelve el bono ya gastado.

Las tarifas están en el código con una versión, y cambiarlas requiere un despliegue. Cada cargo e intento conserva su versión. Una revisión humana queda vinculada al importe y caduca si cambia.

Cualquier texto con `http://` o `https://` se cobra como enlace. La librería de X no reconoce todos los dominios recientes, y clasificar de menos costaría a 2post USD 0,20 por un envío cobrado a USD 0,02.
