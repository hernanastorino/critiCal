# Pruebas de propiedades

Una prueba común fija un caso («con este evento, el bloque va a las 15»). Una de propiedades dice una **regla** («ningún bloque pisa un evento fijo») y la prueba con entradas al azar. Estas salen de las fallas que ya se arreglaron: cada una cuida la regla que la falla rompía, no solo el caso en que apareció.

- La lista de fallas y qué cuida a cada una: [`PROPIEDADES-FALLAS.md`](PROPIEDADES-FALLAS.md).
- Dónde están: `packages/engine/src/*roperties.test.ts`, `apps/web/src/propiedades/`, `apps/web/api/propiedades*.test.ts` y `apps/web/api/_lib/propiedades.test.ts`.

## Cómo se usan

- **Siempre los mismos casos.** La semilla está fija en `vitest.properties.ts`: si CI se pone en rojo, es por el cambio y no por la suerte.
- **Buscar casos nuevos:** `FC_SEED=random bunx vitest run apps/web/src/propiedades`. Una falla informa la semilla y el caso mínimo; se repite con `FC_SEED=<semilla>`.
- **Al arreglar una falla nueva:** primero ver si una propiedad que ya está la agarra agrandando lo que genera. Si no, escribir la regla.
- **Una propiedad que nunca falló no prueba nada:** volver a poner la falla en el código, ver que la prueba falla y sacarla.
- Un comentario `// Known gap:` marca un caso que se saca de lo generado porque hoy falla (lista de abajo). Al arreglarlo, sacar también esa exclusión.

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

## Fallas de hoy que encontraron estas pruebas

No están arregladas en este cambio. «Confirmada» quiere decir vista también leyendo el código o en Chrome.

### Graves

1. **Elegir «Puedo empezar» sin materia tumba la app.** Silos › Nueva actividad › «Unos días antes de la entrega» sin materia elegida: pantalla «Algo falló». `TaskEditor.tsx` (`startWarning`) prueba el plan con la materia vacía. Confirmada en Chrome.
2. **Si la base falla al leer el plan, la sincronización borra los eventos de «📚 Plan».** `google-run.ts` (`mirrorPlan`) no mira el error y toma el plan como vacío. La sincronización siguiente los vuelve a crear. Confirmada.
3. **Si la base falla al leer cuál es el calendario «📚 Plan» y hay más de uno, puede borrar el que está en uso.** `google-run.ts` (`importGoogle`), mismo motivo. Confirmada.
4. **Un respaldo con comidas en un lugar no se guarda en otra cuenta.** `backupIds.ts` (`withNewIds`) cambia los ids de los lugares y no los de `mealRuns[].placeId`: la base rechaza esas filas. Confirmada.
5. **Un doble toque en «Elegir» de la Bandeja elige dos opciones**, y puede descartar una entrega. `Inbox.tsx`: `ANSWER_GUARD_MS` solo cubre Hecho y No hecho.

### Deshacer

6. Contestar un bloque, corregirlo y tocar ↶ dos veces: el segundo no hace nada. `store.ts` (`undoCheckIn`).
7. ↶ de borrar una materia o rutina no devuelve sus bloques pasados (con «Deshacer» del aviso sí). `store.ts` (`PAST_COMES_BACK`).
8. Archivar, cerrar o pausar un silo con un bloque en curso pierde ese bloque, también con ↶. Más amplio que lo anotado en [`ESTADOS.md`](ESTADOS.md).
9. ↶ de «Juntar» o de ordenar una materia deja los bloques pasados con la otra.
10. ↶ de crear una rutina, horas después, deja un bloque terminado sin silo y la Bandeja pregunta por él.
11. «Deshacer» del aviso de «Elegir» no devuelve el plan de hoy (el ↶ sí). `store.ts` (`undoDecision`).
12. Borrar una materia y deshacer desde el aviso puede repartir distinto lo que viene.
13. Un registro deshecho sigue contando como uso de una materia de «Anteriores». `subjectTerm.ts`.
14. Repetir la misma hora de hoy, la misma comida o el mismo fijado deja una entrada vacía en el ↶.
15. El aviso puede decir «No se pudo deshacer todo: quedó end». `store.ts` (`leftAfterUndo`).
16. Cerrar una entrega desde «Guardar avance» muestra el festejo en lugar del aviso con «Deshacer». `Celebrations.tsx`.
17. Varias respuestas de la Bandeja no avisan: «Volver a su horario», «Soltar», «Mover <evento>», «Dejarla ahí», elegir materia y «Nueva materia».

### Plan y opciones

18. El regreso a casa de un evento que termina dentro de otro se reserva en medio del más largo. `travel.ts`.
19. Una tarea que no entra ni sola puede dejar a otra 30 min corta. `scheduler.ts` (`minimumsFit`).
20. El chequeo «entra sola» del planificador cuenta los fijados de otras tareas; el de las opciones, no. `scheduler.ts`.
21. «Un poco de todo» puede dejar mínimos en 0 con muchas tareas muy cortas. `options.ts`.
22. «Usar tiempo libre» se ofrece aunque no cambie nada, si los mínimos ya están cubiertos. `planning.ts`.
23. Una rutina que no entra la semana próxima: el plan dice igual que se llega a todo, o no la nombra. `planning.ts` (`withMissing`).
24. «Bajar el mínimo a X» deja más de X si la entrega tiene partes y minutos anotados sueltos. `planning.ts` (`minimumAfter`).
25. Después de «Dejar como está», o de recuperar un silo, el replan siguiente todavía mueve cosas. `store.ts`.

### Formularios, lugares y respaldo

26. Una materia llamada como otra más un carácter invisible se guarda repetida. `Subjects.tsx`.
27. Un lugar nuevo puede llamarse como el alias de otro. `places.ts` (`nameTaken`).
28. Mi semana acepta comidas fuera de orden si el día cruza la medianoche. `weekForm.ts`.
29. Una parte o un tema puede llamarse solo con un carácter invisible. `taskForm.ts`, `repartir.ts`.
30. «Agregar lugar» o «Editar» sin tocar nada pregunta «¿Descartar los cambios?». `drafts.ts`.
31. Con una dirección demasiado larga en un borrador recuperado, el error marca «Nombre». `Places.tsx`.
32. El respaldo no limpia los caracteres invisibles de los alias de materias. `backupText.ts`.
33. El respaldo acepta valores que la base rechaza, casi siempre en archivos editados a mano: dirección de más de 200, más de 50 alias por lugar, alias de materia de más de 500 en total, minutos de un registro de más de 100.000, y sin tope el largo de los ids de bloque, `sourceEventId`, el lugar y el enlace de un evento y el color de un calendario. `backupNamed.ts`.
34. En una cuenta sin fila de ajustes, dos dispositivos que la crean a la vez se pisan. `settingsRow.ts`.
35. La Demo de pruebas cargada un jueves deja esa semana sin Gym. `demoPruebas.ts`.

### Pantallas

36. **El foco del teclado cae en la página** después de: «Fijar acá» (se había arreglado y volvió), «Soltar», «Hoy no <comida>», «Saltar por ahora» y «Conectar Google» de Primeros pasos, «Corregir», «Parcial» y «Volver», «Descartar», «Quitar <parte>», «Ver mi semana», «Crear rutina nueva», «Guardar» y «Eliminar» en Materias y Rutinas, «Ya no la curso», «Cancelar» en Lugares, «Volver a ómnibus», y «Archivar» o «Guardar» desde «Ajustar».
37. «Editar rutina» desde la Bandeja abre dos hojas a la vez y la de la rutina queda sin responder tras Escape. Confirmada en Chrome.
38. «Deshacer» con el teclado en la Bandeja no vuelve a la tarjeta que reaparece. `Toast.tsx`.
39. El fondo del globito de la Semana es un segundo «Cerrar» para el teclado. `Week.tsx`.
40. Una comida en el borde de su rango no dice por qué no se mueve con las flechas. `Week.tsx`.
41. Menores: una hoja que empezó en un campo propio puede no recuperar el foco (`modal.ts`); un error que no se puede pasar a texto rompe la pantalla de error (`ErrorBoundary.tsx`).

### Servidor

42. Si falla el guardado de la lista de calendarios de Google, la sincronización sigue como si nada. `google-run.ts`.
43. Un error de la base al guardar o borrar la clave de Gemini responde 500 y no se reporta. `syllabus.ts`.
44. Otros errores de la base que no se miran: la zona horaria (se asume Montevideo), la lista de eventos guardados, el id del calendario «Plan» y los canales de Google.
