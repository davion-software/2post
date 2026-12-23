# 0022. Railway aloja el piloto real

Decisión del 23 de diciembre de 2026. Sustituye el [ADR 0019](0019-piloto-aws.md) y actualiza D-23. El [ADR 0020](0020-railway-y-conservacion.md) sigue fijando cómo se despliega.

AWS costaba más de 100 USD al mes antes de tener usuarios. El ensayo en Railway ya ofrece la ruta privada hasta PostgreSQL que motivó el ADR 0019, y publicó durante un despliegue sin duplicar envíos. El titular decidió quedarse en Railway.

El diseño de AWS incluía tres protecciones que Railway no da por sí solo. Deben existir y probarse antes de admitir datos reales:

- Copias automáticas fuera de Railway y una restauración comprobada.
- Una forma de custodiar, rotar y recuperar las claves de cifrado sin depender solo de las variables del servicio.
- Alertas externas que avisen aunque Railway no responda.

Las imágenes siguen en PostgreSQL. Los documentos [C2](../references/C2.md) y [C2.1](../references/C2.1.md) se conservan como alternativa si el volumen o los requisitos cambian.
