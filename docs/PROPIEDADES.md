# Pruebas de propiedades

Una prueba común fija un caso («con este evento, el bloque va a las 15»). Una de propiedades dice una **regla** («ningún bloque pisa un evento fijo») y la prueba con entradas al azar. Estas salen de las fallas que ya se arreglaron: cada una cuida la regla que la falla rompía, no solo el caso en que apareció.

- La lista de fallas y qué cuida a cada una: [`PROPIEDADES-FALLAS.md`](PROPIEDADES-FALLAS.md).
- Dónde están: `packages/engine/src/*roperties.test.ts`, `apps/web/src/propiedades/`, `apps/web/api/propiedades*.test.ts` y `apps/web/api/_lib/propiedades.test.ts`.

## Cómo se usan

- **Siempre los mismos casos.** La semilla está fija en `vitest.properties.ts`: si CI se pone en rojo, es por el cambio y no por la suerte.
- **Buscar casos nuevos:** `FC_SEED=random bunx vitest run apps/web/src/propiedades`. Una falla informa la semilla y el caso mínimo; se repite con `FC_SEED=<semilla>`.
- **Al arreglar una falla nueva:** primero ver si una propiedad que ya está la agarra agrandando lo que genera. Si no, escribir la regla.
- **Una propiedad que nunca falló no prueba nada:** volver a poner la falla en el código, ver que la prueba falla y sacarla.
- Un comentario `// Known gap:` marca un caso que se saca de lo generado porque hoy falla (ahora no hay ninguno). Al arreglarlo, sacar también esa exclusión.

## Resultado

|                                                         | Fallas |
| ------------------------------------------------------- | ------ |
| Encontradas en los PR mergeados (hasta el #442)         | 765    |
| Con una propiedad que las cuida                         | 477    |
| — vistas fallar al volver a poner esa misma falla       | 436    |
| — por una falla hermana de la misma regla               | 41     |
| Con lógica, pero sin propiedad (cada una con su motivo) | 141    |
| Visuales                                                | 98     |
| De CI, despliegue o configuración                       | 30     |
| Solo de redacción                                       | 19     |

## Fallas que encontraron estas pruebas

Al escribirlas aparecieron 44 fallas que estaban en la app. 43 se arreglaron, y las pruebas ya no sacan esos casos. La otra («la Demo de pruebas cargada un jueves deja esa semana sin Gym») no pasa en la app: solo aparecía al planificar los datos sin el historial que la app les agrega.

### Lo que apareció al arreglarlas

Ocho más, también arregladas. Las cuidan `chicas.test.tsx` y `apps/web/api/propiedades-chicas.test.ts`.

- En la Demo de pruebas, «Conectar Google» de Primeros pasos abría una hoja de Ajustes vacía. Sin cuenta, el paso queda hecho y no se abre nada.
- «Guardar hora» («¿A qué hora te levantaste?») contestaba sin avisar. Ahora avisa, con «Deshacer».
- El freno al doble toque de la Bandeja no cubría todos los botones.
- La lista de eventos guardados se leía sin páginas al sincronizar: con más de 1000, algunos borrados tardaban en irse.
- No se miraban los errores de la base al anotar un aviso push, al borrar una suscripción vencida ni al cerrar una sincronización.
- El respaldo no revisaba el largo de los ids de eventos y calendarios externos, ni el tamaño de las propuestas y del estado. Si lo que pesa es el historial del plan, se importa sin él y se dice.
- Lugares y los nombres que aprende una materia no tenían el tope de la base (50 por lugar, 500 caracteres en total). Un lugar lleno lo avisa; una materia olvida el nombre más viejo.
- Borrar un lugar dejaba su id en las comidas pasadas guardadas en el dispositivo.
