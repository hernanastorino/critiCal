# Fallas arregladas y qué las cuida

Las 765 fallas que cuentan los PR mergeados hasta el #442, en orden. La lista salió de leer sus descripciones: una falla arreglada sin contarla en el PR no está. Cómo se usan las pruebas: [`PROPIEDADES.md`](PROPIEDADES.md).

- **✓** la falla se volvió a poner en el código y la propiedad falló.
- **≈** la misma propiedad falló con una falla hermana, y los datos de esta entran en lo que genera.
- **—** sin prueba de propiedades, con el motivo. Muchas tienen igual su prueba común.

| PR | Falla | | Propiedad o motivo |
| --- | --- | --- | --- |
| #10 | Con máximo de materias por día, los bloques congelados no contaban y se agregaba otra materia ese día. | ✓ | `engine/src/properties.test.ts`: never adds past the daily caps, counting each pinned half hour on its wake-up day |
| #10 | El tope de minutos diarios por materia no sumaba los minutos congelados. | ✓ | `engine/src/properties.test.ts`: never adds past the daily caps, counting each pinned half hour on its wake-up day |
| #11 | Las tablas no tenían permisos explícitos para la API, así que la app no podía leer ni escribir en Supabase alojado. | — | CI, despliegue o configuración: no hay entradas que generar. |
| #13 | Un bloque congelado que cruzaba la hora de despertar se contaba entero en el día anterior. | ✓ | `engine/src/properties.test.ts`: never adds past the daily caps, counting each pinned half hour on its wake-up day |
| #13 | El día lógico de un bloque congelado ignoraba la hora de despertar ajustada de ese día. | ✓ | `engine/src/properties.test.ts`: never adds past the daily caps, counting each pinned half hour on its wake-up day |
| #14 | El gateway rechazaba las claves nuevas de Supabase y los eventos de Google no entraban. | — | El gateway de Edge Functions de Supabase ya no existe: las funciones pasaron a Vercel y no queda espacio de entrada que probar. |
| #15 | El cliente CalDAV fallaba en el runtime y se informaba como contraseña incorrecta. | ✓ | `api/propiedades-afuera.test.ts`: solo un 401 o 403 es contraseña rechazada, y lo que no contesta se corta a los 15 s |
| #15 | Un calendario de iCloud que fallaba al cargar impedía sincronizar los demás. | ✓ | `api/propiedades-sync.test.ts`: lo que no se pudo leer queda como estaba y el resto se sincroniza igual |
| #15 | iOS hacía zoom al enfocar campos con letra menor a 16 px. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #15 | Ajustes, el editor y las fichas no tenían botón para cerrar. | — | Cableado de un botón de cerrar por hoja; no hay espacio de entradas. |
| #16 | Quedaban calendarios «📚 Plan» duplicados en Google. | ✓ | `api/propiedades-sync.test.ts`: deja un solo Plan y un evento por bloque, poda solo lo que no existe y la segunda vez no escribe |
| #16 | Sincronizaciones simultáneas de Google se pisaban y creaban duplicados. | ✓ | `api/_lib/propiedades.test.ts`: nunca hay dos pedidos a la vez, pida quien pida, y todos reciben respuesta |
| #16 | El calendario del Plan se podía importar como tiempo ocupado. | ✓ | `api/propiedades-sync.test.ts`: deja un solo Plan y un evento por bloque, poda solo lo que no existe y la segunda vez no escribe |
| #16 | «Ajustar» desde la Bandeja confirmaba la actividad aunque se cerrara sin guardar. | ✓ | `cerrar.test.tsx`: con algo escrito pregunta, sin cambios no, y sin guardar nunca cambia los datos |
| #16 | Las sugerencias ofrecían dedicar 0 minutos o 0 % de cada mínimo. | ✓ | `engine/src/optionsProperties.test.ts`: no option offers zero, and the figures it writes are quarter hours |
| #16 | La app instalada no ocupaba la pantalla completa por usar mal la altura. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #18 | El build en GitHub Actions dejaba vacías las variables Sensitive y las funciones respondían 503 en producción. | — | CI, despliegue o configuración: no hay entradas que generar. |
| #19 | POST tomaba el contexto de Vercel como entorno y todas las variables parecían faltar (503). | ✓ | `api/propiedades.test.ts`: sale del proceso, sea cual sea el segundo argumento que pase la plataforma |
| #21 | Varias materias podían compartir color y se confundían en silos y semana. | ✓ | `registros.test.ts`: con materias que entran en la paleta, no queda ningún color repetido y nadie cambia el suyo de más |
| #22 | La sync no borraba eventos de calendarios que ya no existían ni de Planes viejos. | ✓ | `api/propiedades-sync.test.ts`: deja un solo Plan y un evento por bloque, poda solo lo que no existe y la segunda vez no escribe |
| #22 | Un borrado con in() gigante superaba el largo de URL y dejaba cientos de bloques viejos como ocupado. | ✓ | `api/propiedades-sync.test.ts`: deja un solo Plan y un evento por bloque, poda solo lo que no existe y la segunda vez no escribe |
| #22 | Con un mínimo que no entraba, los bloques anteriores a su fecha límite no se marcaban críticos. | ✓ | `engine/src/properties.test.ts`: a block is critical when a missing minimum could use it, and only then |
| #22 | En iOS los campos de hora se pisaban entre sí. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #27 | Con más de una página de calendarList, se borraban calendarios y eventos de Google que existían. | ✓ | `api/propiedades-sync.test.ts`: deja un solo Plan y un evento por bloque, poda solo lo que no existe y la segunda vez no escribe |
| #27 | Con un listado incompleto de iCloud se podaban calendarios que existían. | ✓ | `api/propiedades-sync.test.ts`: lo que no se pudo leer queda como estaba y el resto se sincroniza igual |
| #27 | Deshacer una decisión restauraba tareas que no había cambiado y pisaba ediciones posteriores. | ✓ | `deshacer.test.ts`: no revive lo cerrado o borrado después ni pisa lo que se editó en otras tareas |
| #27 | «Volver todo a estas horas» revivía tareas ignoradas, terminadas o archivadas. | ✓ | `registros.test.ts`: cambiar las horas de lo detectado solo toca lo que nadie aceptó, y volver a ellas no revive nada |
| #27 | Reacomodar semana se podía disparar de nuevo mientras corría y dejaba temporizadores al desmontar. | — | El reacomodo en curso y sus temporizadores son estado interno de un solo botón; no se ve en los datos. |
| #27 | Las horas se redondeaban a un decimal y 105 minutos se guardaban como 108. | ✓ | `horas.test.ts`: los minutos mostrados como horas en un campo se vuelven a leer igual, con pocos decimales |
| #27 | Elegir el color de otra materia se reasignaba después sin avisar. | ≈ | `formulariosPantalla.test.tsx`: un color ofrecido se guarda tal cual |
| #27 | Un valor enorme en «Temas en total» podía colgar la pestaña. | — | El campo «Temas en total» ya no existe. |
| #27 | Una mañana negativa o las comidas podían quedar antes de la hora de despertar. | ✓ | `plan.test.ts`: con cualquier Mi semana, ni lo que se planifica ni las comidas van antes de levantarse |
| #27 | Fijados de silos pausados, salteados o terminados aparecían en «Fijados que chocan». | ✓ | `plan.test.ts`: lo fijado de un silo pausado, salteado o terminado no choca con nada, y al terminarlo no le queda nada fijado por delante |
| #27 | «Eliminar de hoy en adelante» no descartaba los fijados futuros del silo. | ✓ | `plan.test.ts`: lo fijado de un silo pausado, salteado o terminado no choca con nada, y al terminarlo no le queda nada fijado por delante |
| #28 | En iOS 26 la barra inferior quedaba flotando arriba del borde en la app instalada. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #29 | Recargar datos del servidor podía pisar cambios locales pendientes o hechos durante la carga. | ✓ | `guardado.test.ts`: al final la base y la pantalla tienen los dos cambios, y lo borrado afuera no traba nada |
| #30 | Un duplicado en una escritura impedía procesar el resto de los cambios del guardado. | ✓ | `guardado.test.ts`: si parte de los registros ya había llegado, el resto se escribe igual |
| #32 | Guardar una actividad con materia nueva no agregaba la materia. | ✓ | `registros.test.ts`: cada tarea tiene su materia, ningún id se repite, los colores no se repiten y una rutina y su silo llevan un solo nombre |
| #35 | Deshacer una decisión volvía a crear o activar silos borrados o abandonados después. | ✓ | `deshacer.test.ts`: no revive lo cerrado o borrado después ni pisa lo que se editó en otras tareas |
| #35 | Decisiones sin ningún silo existente seguían en la Bandeja. | ✓ | `opciones.test.ts`: no queda ninguna decisión cuyos silos ya no están |
| #36 | Los avisos de Semana tapaban el calendario y bloqueaban los toques. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #36 | En iPhone la selección de texto cortaba el arrastre al mantener apretado. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #37 | Tras un deploy la app seguía mostrando la versión vieja hasta abrirla por segunda vez. | ✓ | `historia.test.tsx`: se muestra una sola vez, nunca en medio de una edición o un guardado, y siempre después |
| #38 | Los botones apilados quedaban pegados, con 0 px de separación. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #38 | Una etiqueta de dos renglones bajaba su campo y los inputs quedaban desalineados. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #41 | flush() sin línea base devolvía éxito sin enviar nada y la recarga podía perder la edición. | ✓ | `guardado.test.ts`: flush da true solo si lo de la copia del dispositivo está en la base |
| #41 | En la demo, si localStorage rechazaba el guardado, una recarga podía perder la edición. | ✓ | `guardado.test.ts`: no se recarga la app hasta que un guardado vuelva a entrar |
| #42 | La función de traslados podía tardar más que su tiempo máximo y cortarse. | ✓ | `api/propiedades-afuera.test.ts`: alcanza aunque cada proveedor tarde todo lo que se le da |
| #51 | El cron reescribía todos los eventos del Plan en cada pasada y agotaba la cuota de Google. | ✓ | `api/propiedades-sync.test.ts`: deja un solo Plan y un evento por bloque, poda solo lo que no existe y la segunda vez no escribe |
| #51 | Los errores 429, 5xx y de límite de Google hacían fallar la sync sin reintentar. | ✓ | `api/_lib/propiedades.test.ts`: lo pasajero se reintenta hasta 4 veces con espera creciente; borrar lo borrado es éxito |
| #51 | Borrar un evento de Google que ya no existía fallaba. | ✓ | `api/propiedades-sync.test.ts`: borrarlo de nuevo cuenta como hecho |
| #51 | Cortes de red ya manejados se reportaban a Sentry. | ✓ | `guardado.test.ts`: llegan todos menos los cortes de red, también los de antes de estar listo, cortos y legibles |
| #51 | Errores de Supabase (objetos planos) se reportaban como «Object captured as exception». | ✓ | `guardado.test.ts`: llegan todos menos los cortes de red, también los de antes de estar listo, cortos y legibles |
| #53 | Migraciones con fechas anteriores a la última aplicada rompían el deploy a staging. | — | CI, despliegue o configuración: no hay entradas que generar. |
| #54 | Si otro dispositivo borraba una materia, guardar fallaba con 23503 en cada reintento. | ✓ | `guardado.test.ts`: al final la base y la pantalla tienen los dos cambios, y lo borrado afuera no traba nada |
| #54 | El diff escribía bloques y check-ins de tareas que la copia local no tenía. | ✓ | `guardado.test.ts`: no escribe bloques, registros ni traslados que apunten a algo que ya no está |
| #54 | Deshacer restauraba bloques y fijados de tareas borradas después. | ≈ | `deshacer.test.ts`: ↶ no trae bloques ni fijados por delante de lo que otro dispositivo borró o cerró |
| #54 | La pantalla de error mostraba «[object Object]» en vez del mensaje. | ✓ | `historia.test.tsx`: el mensaje de un error de la base se lee tal cual, venga como Error o como objeto |
| #59 | Al soltar un bloque sobre un evento flexible se corría como si fuera fijo. | — | Solo pasa al arrastrar con el dedo: jsdom no tiene medidas para saber dónde se suelta. |
| #59 | Al soltar un bloque sobre otro fijado 📌 se corría a otro hueco. | ≈ | `mover.test.ts`: queda exacto donde se soltó y nada fijado queda debajo; lo desplazado vuelve al plan |
| #59 | El aviso de mínimo que no entra reemplazaba los demás avisos. | — | Es el armado de un solo aviso cuando coinciden varios efectos; el recorrido no llega a esa coincidencia. |
| #59 | La insignia de la Bandeja no contaba los fijados que chocan. | ✓ | `opciones.test.ts`: hay una tarjeta por cada cosa que pregunta, y una sola para «No llegás a todo» |
| #61 | Los botones deshabilitados se veían activos. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #62 | La comida se corría al salir de clase aunque su hora estuviera libre. | ✓ | `engine/src/properties.test.ts`: every meal of every day is there, at its time when nothing fixed is on it |
| #62 | Una comida que no entraba se salteaba sin avisar. | ✓ | `engine/src/properties.test.ts`: every meal of every day is there, at its time when nothing fixed is on it |
| #65 | Borrar muchos bloques mandaba un DELETE enorme, daba 414 y la app quedaba en «Sin conexión» reintentando. | ✓ | `guardado.test.ts`: ningún pedido lleva más de 40 ids y entre todos van todos |
| #65 | Se aceptaban fechas límite y de evaluaciones importadas fuera del rango soportado. | ≈ | `formularios.test.ts`: una fecha que no existe o fuera de 2000–2031 se rechaza con un mensaje |
| #65 | Tras arrastrar un bloque, un clic diferido abría su ficha. | — | Es el clic que el navegador manda después de un arrastre real; jsdom no lo genera. |
| #67 | Las secciones Materias y Rutinas de Ajustes se pisaban entre sí. | ✓ | `pantallas.test.tsx`: ninguna pantalla se rompe, pierde el foco, deja algo sin nombre ni cierra de más |
| #69 | Los formularios aceptaban valores enormes (margen, comida) que dejaban el propio respaldo sin poder restaurarse. | ✓ | `respaldo.test.ts`: si el formulario las guarda, el respaldo se puede volver a cargar |
| #69 | Reglas guardaba entradas como «-5abc» o «1e308» como null sin avisar. | ✓ | `formulariosPantalla.test.tsx`: Reglas: marca y explica cada campo, enfoca el primero y no guarda ni corrige nada |
| #69 | El campo de Reglas no mostraba el valor que había quedado guardado. | ✓ | `formulariosPantalla.test.tsx`: Reglas muestra lo que quedó guardado |
| #69 | Mi semana guardaba la misma hora para levantarse y acostarse. | ≈ | `formularios.test.ts`: acepta exactamente los días posibles, y lo aceptado se vuelve a mostrar y a importar igual |
| #69 | Una comida puesta en horas de sueño se guardaba y desaparecía sin aviso. | ✓ | `formularios.test.ts`: acepta exactamente los días posibles, y lo aceptado se vuelve a mostrar y a importar igual |
| #69 | Materias permitía un bloque mínimo más largo que la sesión. | ✓ | `formulariosPantalla.test.tsx`: lo que se guarda es coherente: bloque ≤ sesión y franja completa y en orden, o no se guarda |
| #69 | Materias permitía «Prefiero desde» posterior a «hasta». | ≈ | `formulariosPantalla.test.tsx`: lo que se guarda es coherente: bloque ≤ sesión y franja completa y en orden, o no se guarda |
| #69 | No había forma de editar, pausar ni eliminar una rutina al tocarla. | — | Cableado de tocar una rutina para editarla; no hay regla sobre entradas. |
| #69 | Renombrar una rutina desde Materias no renombraba su silo. | ✓ | `registros.test.ts`: cada tarea tiene su materia, ningún id se repite, los colores no se repiten y una rutina y su silo llevan un solo nombre |
| #69 | El respaldo aceptaba colores inválidos y materias sin nombre. | ✓ | `respaldo.test.ts`: vuelve a cargar, sin referencias huérfanas y con filas que la base acepta |
| #69 | Un lugar podía guardar alias repetidos («casa, CASA, casa»). | ≈ | `camposPantalla.test.tsx`: lo guardado no repite nombres ni alias, no tiene invisibles y lo demás se dice |
| #69 | La dueña podía invitarse a sí misma. | — | La pantalla de invitaciones pide cuenta de dueña y servidor; no está en la demo. |
| #69 | El error viejo de invitaciones quedaba visible tras agregar o quitar. | — | La pantalla de invitaciones pide cuenta de dueña y servidor; no está en la demo. |
| #69 | Un doble toque en «Reacomodar hoy» aplicaba el cambio dos veces. | ✓ | `modales.test.tsx`: una ráfaga sobre el mismo guardado guarda una vez, y otra ráfaga más tarde, otra vez |
| #70 | Un error de render dejaba la app en blanco y recargar no ayudaba. | ✓ | `historia.test.tsx`: cualquier error deja una pantalla con salida, y en una hoja solo cierra la hoja |
| #70 | Los errores reportados mientras Sentry iniciaba o tras fallar su arranque se perdían. | ✓ | `guardado.test.ts`: llegan todos menos los cortes de red, también los de antes de estar listo, cortos y legibles |
| #71 | Una hoja abierta dentro de otra quedaba inerte junto con el fondo. | ✓ | `modales.test.tsx`: solo responde la de arriba, Escape y el fondo cierran una, el foco entra y vuelve |
| #71 | En Safari, al cerrar una hoja el foco quedaba en body porque el botón nunca lo recibió. | ✓ | `modales.test.tsx`: solo responde la de arriba, Escape y el fondo cierran una, el foco entra y vuelve |
| #71 | El fondo de la hoja contaba como un segundo botón Cerrar para teclado y VoiceOver. | ✓ | `modales.test.tsx`: solo responde la de arriba, Escape y el fondo cierran una, el foco entra y vuelve |
| #71 | El segundo toque de un doble toque cerraba la hoja recién abierta. | ✓ | `modales.test.tsx`: solo responde la de arriba, Escape y el fondo cierran una, el foco entra y vuelve |
| #76 | Las flechas de semana se corrían según si Deshacer estaba disponible. | — | Es posición en pantalla y jsdom no calcula medidas. |
| #76 | Deshacer lo último o Reacomodar perdían el foco. | ✓ | `pantallas.test.tsx`: ninguna pantalla se rompe, pierde el foco, deja algo sin nombre ni cierra de más |
| #76 | El cambio de semana no se anunciaba y los bloques no decían su día a lectores de pantalla. | ✓ | `pantallas.test.tsx`: ninguna pantalla se rompe, pierde el foco, deja algo sin nombre ni cierra de más |
| #78 | Bloques superpuestos del mismo día se dibujaban uno encima del otro. | ✓ | `mover.test.ts`: lo que se pisa nunca comparte columna, y no se usan más columnas que las necesarias |
| #80 | Sin hueco cerca de su hora, una comida desaparecía del plan. | ✓ | `engine/src/properties.test.ts`: every meal of every day is there, at its time when nothing fixed is on it |
| #80 | Con varios overrides del mismo día, el último pisaba a los demás. | ✓ | `engine/src/properties.test.ts`: several overrides of one day add up to the one that says it all |
| #84 | Textos y números de silos no tenían contraste AA en claro u oscuro. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #84 | La letra no seguía el tamaño de texto del sistema. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #84 | No había anillo de foco visible en varios controles. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #84 | La ventanita de un bloque no recibía foco, no cerraba con Escape y tapaba la barra. | ✓ | `modales.test.tsx`: solo responde la de arriba, Escape y el fondo cierran una, el foco entra y vuelve |
| #84 | Los bloques no se leían en orden de hora ni decían hora de fin o si eran críticos. | ✓ | `pantallas.test.tsx`: ninguna pantalla se rompe, pierde el foco, deja algo sin nombre ni cierra de más |
| #84 | Tras usar Deshacer el foco no volvía adonde estaba. | ✓ | `modales.test.tsx`: cada uno vence en su plazo, dos con «Deshacer» conviven y cada uno deshace lo suyo |
| #84 | Faltaban aria-pressed, nombre de «Partes» y agregar con Enter en el editor. | ✓ | `formulariosPantalla.test.tsx`: todo campo tiene nombre, los botones de alternancia dicen su estado y nada lee ▼ ▲ |
| #84 | Las tarjetas de la semana se recortaban en lugar de desplazarse dentro de la pantalla. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #90 | Lo escrito sin guardar en Ajustes se perdía al cerrarlo. | ✓ | `historia.test.tsx`: sobrevive a cerrar y a recargar hasta que se guarda o se descarta, y cuenta como pendiente |
| #90 | El atrás del sistema salía de la app en vez de volver de la subpantalla. | ✓ | `historia.test.tsx`: vuelve de la pantalla a la lista, de la lista a la app, y nunca queda una entrada de más |
| #90 | El servidor no validaba settings.data. | — | Es un trigger SQL; los tests no levantan Postgres para ejecutarlo. |
| #90 | Se podían repetir nombres al renombrar o al agregar materia en Inicio de cuatrimestre. | ≈ | `camposPantalla.test.tsx`: Materia: el nombre guardado se ve, no se repite y no lleva caracteres invisibles |
| #96 | El deploy falló porque la migración quedó fechada antes de una ya aplicada en remoto. | — | CI, despliegue o configuración: no hay entradas que generar. |
| #102 | El endpoint de ómnibus no limitaba el tamaño del cuerpo. | ✓ | `api/propiedades-cupos.test.ts`: un cuerpo de más de 4 KB, con o sin content-length, recibe 413 |
| #107 | El 429 de ómnibus no indicaba Retry-After. | ✓ | `api/propiedades-cupos.test.ts`: solo lo gasta lo que se calcula, y pasado el cupo se contesta 429 con Retry-After |
| #107 | Pedidos sin paradas cerca (422) consumían cupo. | ✓ | `api/propiedades-cupos.test.ts`: solo lo gasta lo que se calcula, y pasado el cupo se contesta 429 con Retry-After |
| #103 | spotKey quitaba emojis y la dirección exacta de un lugar no lo encontraba. | ✓ | `lugares.test.ts`: la dirección, el nombre o un alias exactos de un lugar lo encuentran, con emojis también |
| #103 | Se podían guardar lugares con nombre repetido. | ✓ | `camposPantalla.test.tsx`: lo guardado no repite nombres ni alias, no tiene invisibles y lo demás se dice |
| #103 | Enter no confirmaba minutos ni nombre de un lugar. | ✓ | `fichas.test.tsx`: Enter y salir del campo guardan lo mismo; lo que no son minutos queda escrito y marcado |
| #103 | Minutos inválidos volvían al valor anterior en silencio. | ✓ | `fichas.test.tsx`: Enter y salir del campo guardan lo mismo; lo que no son minutos queda escrito y marcado |
| #103 | Al tildar «Guardar como lugar» el foco no iba al nombre. | — | Es el foco de una sola casilla, sin nada que generar. |
| #103 | Los campos de minutos por evento no tenían nombre accesible propio. | — | Se probó repitiendo el nombre y no saltó: la demo no trae minutos cargados en eventos. |
| #103 | Las direcciones largas desbordaban las tarjetas. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #104 | «Archivar» no se podía deshacer. | ✓ | `deshacer.test.ts`: cada acción deja una sola entrada con nombre, y ↶ las deshace de a una dejando todo como estaba |
| #104 | Enter en el nombre de «Nueva» no guardaba. | ✓ | `formulariosPantalla.test.tsx`: Nueva entrega: Enter en un campo hace lo mismo que el botón |
| #104 | La hoja de un hábito sin partes pedía «Temas en total». | — | Es una condición fija de una sola hoja, sin nada que generar. |
| #105 | Tras «Fijar acá» el foco caía en body porque el bloque cambia de id. | — | Hoy el foco se vuelve a perder tras «Fijar acá» (está en la lista de fallas), así que esa regla lo excluye. |
| #105 | «Deshacer» de una semana no visible no llevaba a ella ni la nombraba. | — | Pide un cambio hecho en otra semana y mirar otra; el recorrido casi nunca llega. |
| #105 | Soltar un bloque en día pasado o sin hueco no hacía nada ni avisaba. | ✓ | `flechas.test.tsx`: lo que no empezó se mueve a algo que no pasó o se dice por qué no; lo demás no se mueve |
| #105 | Una comida «Hoy no» previamente movida no volvía a la hora movida. | ✓ | `deshacer.test.ts`: una comida sacada ese día vuelve a la hora a la que se la había movido |
| #105 | Mover o sacar una comida no entraba en el historial de Deshacer. | ✓ | `deshacer.test.ts`: cada acción deja una sola entrada con nombre, y ↶ las deshace de a una dejando todo como estaba |
| #105 | Mi semana corregía en silencio minutos fuera de 0–240 o no numéricos. | ≈ | `formulariosPantalla.test.tsx`: Mi semana: marca y explica cada campo, enfoca el primero y no guarda ni corrige nada |
| #105 | La fila «Mi semana» mostraba un solo horario aunque los días difirieran. | ✓ | `guardado.test.ts`: dice «Varía» si y solo si algún día es distinto |
| #105 | El botón flotante tapaba el domingo de la grilla. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #111 | Una decisión sobre una rutina («No hacer») la sacaba para siempre. | ✓ | `opciones.test.ts`: ninguna decisión saca una rutina para siempre: la semana siguiente vuelve |
| #112 | El job preview fallaba en PRs de Dependabot por falta de secretos. | — | CI, despliegue o configuración: no hay entradas que generar. |
| #114 | Mover con flechas no respetaba eventos fijos como el arrastre. | ✓ | `mover.test.ts`: un paso de flecha en el mismo día cae justo ahí o no se mueve |
| #114 | Mover con flechas a un día u hora pasada no hacía nada sin avisar. | ✓ | `flechas.test.tsx`: lo que no empezó se mueve a algo que no pasó o se dice por qué no; lo demás no se mueve |
| #114 | El error de «Prefiero desde/hasta» quedaba bajo el botón, fuera de pantalla. | ≈ | `formulariosPantalla.test.tsx`: Materia: marca y explica cada campo, enfoca el primero y no guarda ni corrige nada |
| #114 | El error de Mi semana seguía visible después de corregir. | ✓ | `formulariosPantalla.test.tsx`: Mi semana: al corregir lo marcado, el error se va |
| #114 | Resolver un ítem de la Bandeja o eliminar materia dejaba el foco en body. | ✓ | `bandeja.test.tsx`: avisa, no pierde el foco, un toque doble vale por uno, y «Deshacer» devuelve todo |
| #114 | Varias zonas táctiles medían menos de 44 px. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #114 | El glifo ▼/▲ de los acordeones se leía en el nombre accesible. | ✓ | `formulariosPantalla.test.tsx`: todo campo tiene nombre, los botones de alternancia dicen su estado y nada lee ▼ ▲ |
| #114 | «Guardar» y «Eliminar» de materia se nombraban con lo tipeado, no con el nombre guardado. | — | Cableado del nombre accesible de dos botones; la propiedad de accesibilidad no lo mira. |
| #115 | Un doble toque en «Hecho»/«No hecho» resolvía dos ítems de la Bandeja. | ✓ | `bandeja.test.tsx`: avisa, no pierde el foco, un toque doble vale por uno, y «Deshacer» devuelve todo |
| #115 | Registrar avance aceptaba 99999999 o -500 minutos y cerraba la entrega en silencio. | ✓ | `fichas.test.tsx`: anota y avisa si todo tiene sentido; si no, marca el campo y no cambia nada |
| #115 | Silos cerrados, descartados o vencidos dejaban sus bloques futuros en la semana. | ✓ | `plan.test.ts`: lo fijado de un silo pausado, salteado o terminado no choca con nada, y al terminarlo no le queda nada fijado por delante |
| #115 | «Deshacer: reacomodar la semana» revivía bloques de silos cerrados. | ✓ | `deshacer.test.ts`: ↶ no trae bloques ni fijados por delante de lo que otro dispositivo borró o cerró |
| #115 | Borrar una segunda materia tras cerrar Ajustes perdía el Deshacer de la primera. | — | Es la pila de avisos «Deshacer» entre pantallas; ninguna propiedad de este grupo la recorre. |
| #115 | Mi semana descartaba en silencio lo no guardado al cambiar de día. | ≈ | `formularios.test.ts`: sumar y sacar un día no cambia el borrador, y lo escrito sigue ahí al volver |
| #115 | El formulario de silo corregía en silencio nombre vacío, horas negativas, mínimo mayor y minutos inválidos. | ≈ | `formulariosPantalla.test.tsx`: Nueva entrega: marca y explica cada campo, enfoca el primero y no guarda ni corrige nada |
| #115 | Una fecha límite pasada se guardaba sin aviso. | ✓ | `camposPantalla.test.tsx`: una fecha límite ya pasada se avisa antes y al guardar, sin bloquear |
| #115 | Reglas corregía en silencio «2.5», «1e2» y «0,5» y decía guardadas. | ≈ | `formulariosPantalla.test.tsx`: Reglas: marca y explica cada campo, enfoca el primero y no guarda ni corrige nada |
| #116 | Un test de iCloud con fecha fija empezó a fallar al salir de la ventana de sincronización. | — | CI, despliegue o configuración: no hay entradas que generar. |
| #117 | Con errores, el botón Guardar quedaba disabled y el foco caía en body. | ✓ | `fichas.test.tsx`: anota y avisa si todo tiene sentido; si no, marca el campo y no cambia nada |
| #117 | Un aviso viejo tapaba la hoja de Ajustes recién abierta. | ✓ | `modales.test.tsx`: solo responde la de arriba, Escape y el fondo cierran una, el foco entra y vuelve |
| #117 | El botón ◐ de la Bandeja tenía una etiqueta que se mezclaba con el nombre del examen. | — | Es la redacción de una sola etiqueta. |
| #117 | El título de cada tarjeta de la Bandeja tenía zona táctil menor a 44 px. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #118 | Planificación semanal contaba distinto las decisiones que la pestaña Bandeja. | — | Los dos contadores hoy leen la misma función (inboxCards): comparar la insignia con la Bandeja sería comparar la función consigo misma, y el otro cálculo estaba en un componente. |
| #118 | Gym de la demo estaba como materia y aparecía al cargar parciales. | ≈ | `lugares.test.ts`: una rutina nunca se ofrece como materia, se cargue la demo cuando se cargue |
| #118 | «Estudio semanal», fechas invertidas, veces/semana imposibles y nombre de lugar vacío fallaban sin explicación. | ≈ | `formulariosPantalla.test.tsx`: Rutina nueva: marca y explica cada campo, enfoca el primero y no guarda ni corrige nada |
| #118 | Nombres de lugar y de materia no tenían tope de largo. | ✓ | `camposPantalla.test.tsx`: lo guardado no repite nombres ni alias, no tiene invisibles y lo demás se dice |
| #118 | Agregar materia o rutina y abrir o guardar lugar dejaban el foco en body. | — | El foco tras una acción exitosa no lo verifica ninguna propiedad. |
| #118 | Escape en Planificación semanal abierta desde Ajustes no volvía a Ajustes. | ✓ | `modales.test.tsx`: solo responde la de arriba, Escape y el fondo cierran una, el foco entra y vuelve |
| #118 | Escape no salía del modo edición de la semana. | ✓ | `pantallas.test.tsx`: ninguna pantalla se rompe, pierde el foco, deja algo sin nombre ni cierra de más |
| #118 | «· materia» se partía, la fecha de parciales no entraba a 375 px y los colores se amontonaban. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #119 | El máximo de materias por día contaba rutinas y amontonaba una entrega el día del vencimiento. | ✓ | `engine/src/properties.test.ts`: routines never take one of the day's places for materias |
| #119 | Una rutina de 8 veces por semana nunca entraba por el tope de una sesión diaria. | — | El arreglo está en maxPerDay de apps/web/src/planning.ts; el motor recibe el tope ya calculado y una propiedad del motor no lo vería. |
| #119 | Una rutina que no entraba no tenía tarjeta propia y las opciones no lo aclaraban. | ✓ | `engine/src/optionsProperties.test.ts`: a task that fits nowhere gets its own way out and costs the others nothing |
| #119 | Bloques salían críticos por tareas que no podían usar ese tiempo. | ✓ | `engine/src/properties.test.ts`: a block is critical when a missing minimum could use it, and only then |
| #120 | «Un poco de todo» recortaba entregas por una tarea que no entra ni sola. | ✓ | `engine/src/optionsProperties.test.ts`: a task that fits nowhere gets its own way out and costs the others nothing |
| #120 | Los bloques fijos de hoy conservaban la marca crítica vieja tras elegir una opción. | ✓ | `engine/src/properties.test.ts`: a pinned block's level comes from today's plan, not from the one it was saved with |
| #120 | La opción sobre una rutina recortaba el objetivo sin efecto y la Bandeja volvía a preguntar. | ✓ | `opciones.test.ts`: toda opción sirve: algo queda con menos faltante, nada con más, y sin una rutina se llega a todo |
| #120 | Silos mostraba «2h de 0h» al mezclar tiempo de bloque con tiempo de estudio. | ✓ | `registros.test.ts`: «Falta / asignado»: la misma unidad en los dos, nunca falta más de lo asignado, y el orden no depende del total |
| #120 | El contador de la Bandeja contaba cada opción de «No llegás a todo» por separado. | ✓ | `opciones.test.ts`: hay una tarjeta por cada cosa que pregunta, y una sola para «No llegás a todo» |
| #121 | Mover o arrastrar un bloque podía sacarlo de la semana, pasar su entrega o el horario de estudio. | ≈ | `mover.test.ts`: se rechaza solo lo que rompe un límite, y el motivo nombra el que se rompe |
| #121 | Un hábito podía superar el tiempo despierto semanal («336 h»). | ✓ | `formularios.test.ts`: un hábito aceptado entra en la semana despierta y el respaldo lo toma |
| #121 | Nueva entrega mostraba los errores de a uno, no todos junto a sus campos. | ≈ | `formulariosPantalla.test.tsx`: Nueva entrega: marca y explica cada campo, enfoca el primero y no guarda ni corrige nada |
| #121 | «Horas para lo detectado» corregía valores en silencio. | ✓ | `formulariosPantalla.test.tsx`: Horas de lo detectado: marca y explica cada campo, enfoca el primero y no guarda ni corrige nada |
| #121 | «Volver todo lo detectado» no decía qué había cambiado. | — | Es el texto de un aviso puntual. |
| #121 | Registrar avance perdía la nota de descansos al mostrar un error. | — | Es un texto fijo que falta junto a un error. |
| #121 | El desplegable de parciales de una entrega ofrecía rutinas. | — | El desplegable de materias del editor no lo recorre ninguna propiedad. |
| #121 | La hoja de un evento libre decía que la app planifica alrededor. | — | Es la redacción de un texto de una sola hoja. |
| #121 | Filas de «¿Cómo te fue?» y botones «Deshacer» tenían nombres accesibles ambiguos. | ✓ | `pantallas.test.tsx`: ninguna pantalla se rompe, pierde el foco, deja algo sin nombre ni cierra de más |
| #121 | La casilla de notificaciones no se leía sola con un nombre propio. | — | En la demo esas casillas están apagadas, y el nombre sale igual del texto de al lado. |
| #121 | El punto de color anulaba la zona táctil de 44 px del título de tarjeta. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #121 | El foco se perdía tras «Deshacer: reacomodar la semana». | ✓ | `pantallas.test.tsx`: ninguna pantalla se rompe, pierde el foco, deja algo sin nombre ni cierra de más |
| #121 | El formulario de rutina no volvía a sus valores por defecto tras agregar. | ✓ | `formulariosPantalla.test.tsx`: la rutina nueva vuelve a sus valores por defecto |
| #121 | «Hora del recordatorio» seguía habilitada con la planificación apagada. | — | Es un solo campo apagado según otro, y pide cuenta. |
| #123 | La fecha límite editada de un silo del calendario se pisaba en la siguiente sincronización. | ✓ | `respaldo.test.ts`: con cualquier título el respaldo vuelve, y la fecha que cambiaste queda hasta que el evento se mueve |
| #124 | Una materia eliminada volvía al refrescar el calendario que tenía su evento. | ✓ | `lugares.test.ts`: reimportar no recrea la materia que se eliminó |
| #126 | «Editar» quedaba desalineado en un lugar sin alias ni dirección. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #127 | El aviso con Deshacer tapaba filas y controles de la hoja abierta. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #130 | Una entrega nueva mostraba «faltan 44m» por el ratio aprendido de otras entregas. | — | La regla cambió: hoy el ratio aprendido sí corrige lo que falta (SPEC §5.8), así que el invariante de ese arreglo ya no vale. |
| #130 | «Faltan» con partes descontaba minutos registrados y partes hechas a la vez. | ✓ | `registros.test.ts`: anotar solo minutos no mueve lo que falta de una entrega con partes, y marcar una parte sin minutos no mueve el de las demás |
| #130 | Mover un bloque con teclado lo dejaba encima de una comida. | ✓ | `plan.test.ts`: un lugar que la app acepta para un bloque movido no deja ninguna comida encima |
| #131 | «Dedicarle menos» quedaba en otra cifra cuando ya había avance en la semana. | ✓ | `opciones.test.ts`: el mínimo que nombra una opción es el que después muestran la ficha y el plan |
| #131 | Deshacer «Usar tiempo libre» dejaba los bloques agregados hoy. | ✓ | `deshacer.test.ts`: dos decisiones deshechas en cualquier orden dejan todo como estaba, y una sola deja la otra |
| #131 | «Hacelo por hoy» no entraba en el historial de Deshacer ni avisaba. | — | La tarjeta «Sugerencia» no apareció en los casos generados: quitarle el aviso no hizo saltar nada. |
| #131 | Tras «Hacelo por hoy» el foco iba al Deshacer de otra decisión. | — | La tarjeta «Sugerencia» no apareció en los casos generados: poner la falla no hizo saltar nada. |
| #131 | Planificado vs. hecho descartaba lo recién anotado hasta el siguiente minuto. | ✓ | `registros.test.ts`: lo contestado cuenta enseguida, entero, en la semana en que empieza el bloque y en ninguna otra |
| #131 | Ajustes → Hoy aceptaba días despiertos menores a 4 h o mayores a 22 h. | ✓ | `camposPantalla.test.tsx`: un día imposible o una hora de acostarse ya pasada se dicen, sin NaN, y no se guardan |
| #131 | El foco caía en body tras «Guardar parcial» y tras «Listo» del modo edición. | ✓ | `flechas.test.tsx`: lo que no empezó se mueve a algo que no pasó o se dice por qué no; lo demás no se mueve |
| #131 | Horas estimadas menores que la suma de partes se subían en silencio. | ✓ | `horas.test.ts`: horas menores que lo que ya suman las partes, o que el mínimo, se dicen |
| #131 | La hoja del silo no permitía ver ni desmarcar las partes hechas. | ≈ | `registros.test.ts`: una parte está hecha si se marcó a mano o la declara el registro vigente de algún bloque, y nada más |
| #131 | En Rutinas los errores salían de a uno y Enter no agregaba. | ✓ | `formulariosPantalla.test.tsx`: Rutina nueva: Enter en un campo hace lo mismo que el botón |
| #131 | Los bloques de la grilla tenían zona tocable menor a 44 px. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #131 | El test plannerHonest excedía el timeout por defecto. | — | CI, despliegue o configuración: no hay entradas que generar. |
| #132 | Con una hoja abierta los avisos quedaban inertes y «Deshacer» cerraba Ajustes. | ✓ | `modales.test.tsx`: solo responde la de arriba, Escape y el fondo cierran una, el foco entra y vuelve |
| #133 | Importar JSON usaba confirm y reemplazaba los datos sin Deshacer. | ✓ | `respaldo.test.ts`: avisa al descargar, dice cuánto cargó y de cuándo, y «Deshacer» devuelve lo de antes |
| #133 | «Guardar avance» con partes no daba aviso ni explicaba que faltan no bajaba. | ✓ | `fichas.test.tsx`: anota y avisa si todo tiene sentido; si no, marca el campo y no cambia nada |
| #133 | El total del silo con partes contradecía lo que faltaba abajo. | ✓ | `registros.test.ts`: con partes y sin nada aprendido, falta lo que suman las que no están marcadas y el total es la suma de todas |
| #133 | La app no enviaba cabeceras de seguridad. | — | CI, despliegue o configuración: no hay entradas que generar. |
| #134 | Fechas límite imposibles (30/02, 24:00) se reinterpretaban. | ≈ | `formularios.test.ts`: una fecha que no existe o fuera de 2000–2031 se rechaza con un mensaje |
| #134 | Años absurdos en las fechas del cuatrimestre congelaban la app calculando feriados. | ✓ | `formularios.test.ts`: una fecha que no existe o fuera de 2000–2031 se rechaza con un mensaje |
| #134 | Textos sin tope de largo desbordaban la Bandeja. | ≈ | `camposPantalla.test.tsx`: un título largo se dice en vez de cortarse, y el aviso recorta lo que repite |
| #134 | El respaldo aceptaba IDs repetidos y nombres desmesurados. | ✓ | `respaldo.test.ts`: se rechaza nombrando lo que falla, sin caracteres invisibles en el mensaje |
| #134 | El formulario de materia corregía en silencio valores fuera de rango, nombre invisible u hora imposible. | ≈ | `formulariosPantalla.test.tsx`: Materia: marca y explica cada campo, enfoca el primero y no guarda ni corrige nada |
| #134 | El error de nombre repetido no se anunciaba como alerta. | — | El nombre repetido en Cuatrimestre y Rutinas no está en los generadores de rechazo. |
| #134 | Ajustes → Hoy con hora inválida decía «NaN h». | ✓ | `horas.test.ts`: una hora que no existe da «Hora inválida.», sin NaN |
| #134 | Marcar otro lugar como casa no avisaba ni permitía deshacer. | — | Es un solo botón de una pantalla, sin nada que generar. |
| #134 | El viewport bloqueaba el zoom por pellizco. | — | Es una línea fija de index.html. |
| #134 | /api/widget rotaba el token ante acciones desconocidas o cuerpos inválidos. | ✓ | `api/propiedades-cupos.test.ts`: un pedido que no es crear ni revocar recibe 400 y no lo toca |
| #134 | /api/travel y /api/syllabus no limitaban el uso por usuario. | ✓ | `api/propiedades-cupos.test.ts`: solo lo gasta lo que se calcula, y pasado el cupo se contesta 429 con Retry-After |
| #135 | Una parte escrita y no agregada se perdía al guardar la entrega. | ✓ | `camposPantalla.test.tsx`: una parte escrita y sin agregar se guarda con la entrega |
| #135 | Las horas estimadas no mostraban la diferencia con la suma de partes. | — | Es un texto que faltaba en una sola hoja. |
| #135 | Guardar avance sin cambios cerraba sin aviso; temas y «llevo hechos» aceptaban valores imposibles. | ✓ | `fichas.test.tsx`: anota y avisa si todo tiene sentido; si no, marca el campo y no cambia nada |
| #135 | Minutos con decimales en Guardar avance se aceptaban. | ✓ | `fichas.test.tsx`: anota y avisa si todo tiene sentido; si no, marca el campo y no cambia nada |
| #135 | Inicio de cuatrimestre aceptaba nombre invisible, fechas vacías, sin materia o parcial pasado. | ✓ | `camposPantalla.test.tsx`: un parcial con la fecha pasada o vacía, o sin materia, no se agrega y marca su campo |
| #135 | Mi semana y Hoy leían las horas distinto («7»). | ✓ | `horas.test.ts`: cada forma de escribir una hora se lee igual, y la duración despierto se dice exacta |
| #135 | Mi semana aceptaba comidas fuera de orden y «Nada de estudio desde» antes de levantarse. | ✓ | `formularios.test.ts`: acepta exactamente los días posibles, y lo aceptado se vuelve a mostrar y a importar igual |
| #135 | Importar JSON no validaba settings.week ni topes de texto de lugares y eventos. | ✓ | `respaldo.test.ts`: se rechaza nombrando lo que falla, sin caracteres invisibles en el mensaje |
| #135 | Rutinas y Materia aceptaban decimales; el nombre invisible de rutina no decía el motivo. | ≈ | `formulariosPantalla.test.tsx`: Rutina nueva: marca y explica cada campo, enfoca el primero y no guarda ni corrige nada |
| #135 | /api/syllabus no limitaba la gestión de clave ni ponía timeout a Gemini. | ✓ | `api/propiedades-cupos.test.ts`: guardar, mirar y borrar tienen cupo; sin respuesta de Gemini no se guarda |
| #135 | Faltaban Permissions-Policy y object-src/base-uri en la CSP. | — | CI, despliegue o configuración: no hay entradas que generar. |
| #136 | Mi semana guardaba días que el respaldo rechazaba al importar (más de 22 h). | ✓ | `formularios.test.ts`: acepta exactamente los días posibles, y lo aceptado se vuelve a mostrar y a importar igual |
| #136 | El import decía «faltan datos» sin indicar qué día fallaba. | ✓ | `respaldo.test.ts`: se rechaza nombrando lo que falla, sin caracteres invisibles en el mensaje |
| #136 | «Quedarme con el mínimo» se ofrecía sin cambiar el plan cuando mandaban partes × ratio. | ✓ | `opciones.test.ts`: toda opción sirve: algo queda con menos faltante, nada con más, y sin una rutina se llega a todo |
| #136 | Las tarjetas de objetivo decían «llegás a todos los mínimos» aunque ya se alcanzaban. | — | Solo redacción. |
| #136 | Mi semana aceptaba minutos decimales y guardaba horas sin formato HH:MM. | ✓ | `formularios.test.ts`: acepta exactamente los días posibles, y lo aceptado se vuelve a mostrar y a importar igual |
| #136 | «Prefiero desde/hasta» no entendía «7» y marcaba ambos campos. | ≈ | `formulariosPantalla.test.tsx`: lo que se guarda es coherente: bloque ≤ sesión y franja completa y en orden, o no se guarda |
| #136 | Un paréntesis final no numérico en una parte se tomaba como minutos mal escritos. | ✓ | `horas.test.ts`: un paréntesis que no empieza con cifra es parte del nombre; uno con cifras mal puestas avisa |
| #136 | El cuatrimestre aceptaba duraciones mayores a 12 meses. | ✓ | `camposPantalla.test.tsx`: guarda solo un cuatrimestre posible: de más de un día, hasta 12 meses y sin terminar |
| #136 | Tras deshacer «✓ Hecho» el foco no iba al bloque restaurado. | ✓ | `bandeja.test.tsx`: avisa, no pierde el foco, un toque doble vale por uno, y «Deshacer» devuelve todo |
| #136 | /api/syllabus gastaba cupo en gemini_busy, timeout o modelo no disponible, sin maxDuration. | ✓ | `api/propiedades-cupos.test.ts`: lo que no contesta es gemini_busy y el cupo vuelve solo si Gemini no trabajó |
| #137 | El cupo de Gemini se devolvía aunque ya se había gastado (429/5xx/timeout). | ✓ | `api/propiedades-cupos.test.ts`: lo que no contesta es gemini_busy y el cupo vuelve solo si Gemini no trabajó |
| #137 | La duración despierto se redondeaba a 0,1 h en el mensaje de error. | ✓ | `horas.test.ts`: cada forma de escribir una hora se lee igual, y la duración despierto se dice exacta |
| #137 | Materia con un solo horario lleno no daba error y «hasta» no aceptaba 24:00. | ≈ | `formulariosPantalla.test.tsx`: lo que se guarda es coherente: bloque ≤ sesión y franja completa y en orden, o no se guarda |
| #137 | El respaldo aceptaba partes inválidas, ids repetidos, mínimo > estimación y fechas absurdas. | ✓ | `respaldo.test.ts`: se rechaza nombrando lo que falla, sin caracteres invisibles en el mensaje |
| #137 | Deshacer una decisión de la Bandeja no avisaba. | — | Es un aviso de un solo botón («Deshacer» de una decisión ya tomada). |
| #137 | El error de importar no se anunciaba (sin role=alert). | ✓ | `respaldo.test.ts`: un archivo que no sirve se anuncia como alerta y no cambia nada |
| #137 | «Usar tiempo libre» prometía los mínimos sin decir hasta cuándo. | — | Solo redacción. |
| #137 | google-webhook y cron no reportaban errores de base y comparaban el secreto sin tiempo constante. | ✓ | `api/propiedades.test.ts`: en cualquier llamada, se contesta que falló, se reporta y no se sigue escribiendo |
| #137 | Las funciones largas no tenían maxDuration configurado. | — | CI, despliegue o configuración: no hay entradas que generar. |
| #137 | 0 horas estimadas no daba error y una parte inválida perdía el foco. | ≈ | `formulariosPantalla.test.tsx`: Nueva entrega: marca y explica cada campo, enfoca el primero y no guarda ni corrige nada |
| #138 | Formulario, avance, programa y respaldo usaban límites de minutos por parte distintos. | ≈ | `formularios.test.ts`: toda parte que el campo acepta tiene nombre visible y el respaldo la toma |
| #138 | «Temas en total» mayor que los minutos estimados creaba partes de 0 min. | ✓ | `registros.test.ts`: repartir una entrega en temas da esa cantidad de partes, todas de un minuto o más |
| #138 | El programa de Gemini creaba unidades de 0 h. | ✓ | `formularios.test.ts`: un programa importado no crea partes de 0 y el respaldo toma lo que crea |
| #138 | El respaldo rechazado no decía qué fallaba ni dónde. | ✓ | `respaldo.test.ts`: se rechaza nombrando lo que falla, sin caracteres invisibles en el mensaje |
| #138 | google-webhook respondía 404 cuando fallaba la consulta de canales. | ✓ | `api/propiedades.test.ts`: en cualquier llamada, se contesta que falló, se reporta y no se sigue escribiendo |
| #138 | subscribedUsers ignoraba el error de consulta y cron no respondía 500. | ✓ | `api/_lib/propiedades.test.ts`: si falla una consulta no se manda nada, se reporta, y la lista no queda vacía |
| #138 | cron, account, syncs y webhook no tenían maxDuration. | — | CI, despliegue o configuración: no hay entradas que generar. |
| #138 | 0 h en «Horas para lo detectado» no daba error. | ≈ | `formulariosPantalla.test.tsx`: Horas de lo detectado: marca y explica cada campo, enfoca el primero y no guarda ni corrige nada |
| #138 | El mensaje de hábito decía «233.3 h» en vez de «233 h 20 min». | — | Solo redacción. |
| #138 | Nueva entrega con varios errores anunciaba cada uno además del resumen. | ✓ | `formulariosPantalla.test.tsx`: Nueva entrega: con varios errores hay un solo anuncio |
| #139 | Varias respuestas de la Bandeja (Ignorar, Juntar, Es materia, Dejar como está) no se podían deshacer. | ✓ | `deshacer.test.ts`: cada acción deja una sola entrada con nombre, y ↶ las deshace de a una dejando todo como estaba |
| #139 | El error de «Puedo empezar» no entraba en el resumen ni recibía foco. | — | El campo «Puedo empezar» no está en el generador de rechazos. |
| #139 | Horas casi cero («0,001») se aceptaban como válidas. | ✓ | `horas.test.ts`: una cantidad que redondea a 0 minutos no vale como horas de una entrega |
| #139 | notifyUser enviaba aunque fallara una consulta de base. | ✓ | `api/_lib/propiedades.test.ts`: si falla una consulta no se manda nada, se reporta, y la lista no queda vacía |
| #139 | cron no respondía 500 al fallar check_cron_key. | ✓ | `api/propiedades.test.ts`: en cualquier llamada, se contesta que falló, se reporta y no se sigue escribiendo |
| #139 | authenticate trataba una caída de Auth como acceso denegado en vez de 503. | ✓ | `api/propiedades.test.ts`: con Auth caído se contesta 503 y con un token malo 401, sin tocar nada |
| #139 | icloud-sync ignoraba errores al leer el token o desconectar. | ✓ | `api/propiedades.test.ts`: en cualquier llamada, se contesta que falló, se reporta y no se sigue escribiendo |
| #139 | widget create no informaba ni reportaba fallos de base. | ✓ | `api/propiedades.test.ts`: en cualquier llamada, se contesta que falló, se reporta y no se sigue escribiendo |
| #139 | google-webhook consultaba la base sin límite de pedidos. | ✓ | `api/propiedades-cupos.test.ts`: pasado el tope de un canal o de una dirección no se consulta la base |
| #140 | El respaldo rechazaba más sesiones semanales de las que la app genera. | ✓ | `respaldo.test.ts`: vuelve a cargar, sin referencias huérfanas y con filas que la base acepta |
| #140 | Textos largos sin recorte y eventos con título o duración enormes hacían rechazar el respaldo. | ✓ | `respaldo.test.ts`: vuelve a cargar, sin referencias huérfanas y con filas que la base acepta |
| #140 | El respaldo aceptaba datos que la base rechazaba (rangos, enums, FKs, repetidos). | ✓ | `respaldo.test.ts`: se rechaza con un mensaje o entra con datos que la app y la base aceptan |
| #140 | Un error permanente de Postgres en flush trababa todos los guardados siguientes. | ✓ | `guardado.test.ts`: no traba las demás filas, y la tarea rechazada queda entera como antes |
| #140 | Extras del estado mal formados rompían Silos, Bandeja o Semana al importar. | ✓ | `respaldo.test.ts`: se descarta solo cada entrada mala, se avisa cuántas y la app sigue andando |
| #140 | Una evaluación del programa de más de 1000 h superaba el tope sin limitarse. | ✓ | `respaldo.test.ts`: un programa leído por la IA, por grande que sea, queda dentro de los topes del respaldo |
| #140 | Al importar, owner quedaba el de la cuenta de origen. | ✓ | `respaldo.test.ts`: deja lo mismo, con ids nuevos y referencias consistentes, en el mismo orden |
| #142 | Levantándose muy tarde, el desayuno se corría 14 h y comidas caían dormido. | ✓ | `engine/src/properties.test.ts`: no meal falls while asleep, however late the wake-up |
| #143 | «Me levanté» aceptaba una hora que todavía no había pasado. | ✓ | `guardar.test.tsx`: «Me levanté a las» no acepta una hora que todavía no llegó, y sí una que ya pasó |
| #144 | isPermanent no reconocía códigos con letras ni 42501 y se reintentaban para siempre. | ✓ | `guardado.test.ts`: se reconoce por su código; lo pasajero no, y perder el acceso se distingue |
| #144 | Con cuenta, un respaldo de otra cuenta o de la demo fallaba por sus ids. | ✓ | `respaldo.test.ts`: deja lo mismo, con ids nuevos y referencias consistentes, en el mismo orden |
| #144 | Un extra mal formado hacía rechazar todo el respaldo. | ✓ | `respaldo.test.ts`: se descarta solo cada entrada mala, se avisa cuántas y la app sigue andando |
| #146 | saveTask agregaba la actividad existente en vez de reemplazarla. | ✓ | `registros.test.ts`: cada tarea tiene su materia, ningún id se repite, los colores no se repiten y una rutina y su silo llevan un solo nombre |
| #147 | Una rutina creada a mitad de semana pedía la semana entera la primera semana. | ✓ | `rutinas.test.ts`: la semana en que se crea, una rutina no pide más sesiones que los días que quedan, y la siguiente las pide todas |
| #150 | Una tarea que no entraba ni sola marcaba como críticos los bloques de las demás entregas. | ✓ | `engine/src/properties.test.ts`: a task that fits nowhere, or a forgiven routine, leaves everyone else's slack alone |
| #151 | Una franja de rutina fuera de la grilla de 30 min se aceptaba pero el motor nunca ubicaba la sesión. | ✓ | `formularios.test.ts`: una franja aceptada deja algún día y entra una sesión en la grilla; el respaldo la toma |
| #151 | «Distinto según el día» quedaba a menos de 12 px de «Agregar rutina». | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #151 | Hábitos de un respaldo sin createdAt importados a una cuenta no pedían la semana entera como las rutinas viejas. | ✓ | `respaldo.test.ts`: quedan solo los registros posteriores que el archivo no tiene, y las partes según los vigentes |
| #151 | El chequeo «no entra ni sola» se recalculaba sin memoizar y encarecía el plan. | ✓ | `engine/src/properties.test.ts`: checks once per input whether a short task fits alone, however many plans are made |
| #152 | Las decisiones de la Bandeja se recalculaban en cada cambio de datos y trababan cada toque cerca de un segundo. | — | Es demora al tocar; no cambia ningún resultado. |
| #153 | Registrar un bloque desde su hoja no daba aviso ni «Deshacer». | ✓ | `pantallas.test.tsx`: ninguna pantalla se rompe, pierde el foco, deja algo sin nombre ni cierra de más |
| #153 | Un bloque ya registrado decía «Ya registrado» al reabrirlo, sin forma de corregirlo. | — | Faltaba un botón en una sola hoja; no hay regla general que lo pida. |
| #153 | El globito de un bloque ya registrado seguía diciendo «Marcar cómo te fue». | — | Es el texto de un solo globito. |
| #153 | Al arrastrar a un lugar prohibido se decía «No hay un hueco libre ahí» en vez del motivo real. | ≈ | `mover.test.ts`: se rechaza solo lo que rompe un límite, y el motivo nombra el que se rompe |
| #153 | No había enlace para saltar a las pestañas ni elemento main alrededor de las pantallas. | — | Son elementos fijos de la página, sin nada que generar. |
| #153 | «Reacomodar semana» sin cambios no avisaba, perdía el foco y sumaba una versión vacía al Deshacer. | ✓ | `deshacer.test.ts`: repetir una acción que ya no cambia nada no deja otra entrada |
| #153 | Tras deshacer «Hoy no almuerzo» el foco no iba a la comida restaurada. | — | Hoy el foco se pierde al sacar una comida (está en la lista de fallas), así que esa regla lo excluye. |
| #154 | Corregir «Hecho» con parte a «No» o «Parcial» dejaba la parte marcada. | ✓ | `registros.test.ts`: una parte está hecha si se marcó a mano o la declara el registro vigente de algún bloque, y nada más |
| #154 | Deshacer una corrección reabría una parte que el registro anterior seguía declarando. | ✓ | `registros.test.ts`: una parte está hecha si se marcó a mano o la declara el registro vigente de algún bloque, y nada más |
| #154 | «Deshacer» un registro no llegaba a la base con cuenta, porque no se pueden borrar check_ins. | ✓ | `guardado.test.ts`: no borra registros, y al recargar vale lo mismo que en pantalla |
| #154 | El registro vigente dependía del orden en que llegaban los check_ins de la base. | ✓ | `guardado.test.ts`: es el mismo en cualquier orden en que lleguen los registros |
| #154 | La semana de un registro salía de cuándo se registró y no del inicio del bloque. | ✓ | `registros.test.ts`: lo contestado cuenta enseguida, entero, en la semana en que empieza el bloque y en ninguna otra |
| #155 | Una parte marcada a mano podía reabrirse al combinar «Llevo hechos» con registros de la misma tarea. | ✓ | `registros.test.ts`: una parte está hecha si se marcó a mano o la declara el registro vigente de algún bloque, y nada más |
| #155 | Al corregir un registro, la hoja no traía tildadas sus partes ni las ofrecía si estaban hechas. | — | Pide corregir desde la hoja un registro con partes ya declaradas; el recorrido casi nunca llega. |
| #155 | Reabrir una parte desde el silo editaba registros viejos en vez de agregar una corrección. | ✓ | `registros.test.ts`: los registros no se editan ni se borran: cada acción solo agrega |
| #155 | Importar un respaldo marcaba partes a partir de registros ya no vigentes. | ✓ | `respaldo.test.ts`: quedan solo los registros posteriores que el archivo no tiene, y las partes según los vigentes |
| #155 | La copia o retiro que agrega Deshacer volvía a festejar «entrega cerrada». | ✓ | `registros.test.ts`: solo es novedad (y se festeja) lo que contestó la persona, no lo que escribe Deshacer |
| #155 | Las tablas con más de 1000 filas se cargaban cortadas. | ✓ | `guardado.test.ts`: trae todas las filas de cada tabla, sean cuantas sean |
| #156 | El origen manual o por registro de una parte se deducía por fechas y fallaba con marcas en el mismo milisegundo. | ✓ | `registros.test.ts`: una parte está hecha si se marcó a mano o la declara el registro vigente de algún bloque, y nada más |
| #156 | «Eliminar todo» o «de hoy en adelante» desde un silo no ofrecía Deshacer ni dejaba el foco en un lugar útil. | ✓ | `fichas.test.tsx`: se hace en el acto, el aviso ofrece «Deshacer» y deshacerlo lo deja como estaba |
| #156 | El enlace «Saltar a las pestañas» no tenía tabIndex y no se alcanzaba con el teclado en Safari. | — | Es un atributo para Safari; jsdom enfoca el enlace igual. |
| #156 | Las copias de Deshacer se reconocían comparando contenido en vez de por su origen. | ✓ | `registros.test.ts`: solo es novedad (y se festeja) lo que contestó la persona, no lo que escribe Deshacer |
| #156 | Tras deshacer el borrado de una materia el foco no volvía a su fila. | — | Foco tras «Deshacer» de un borrado: cableado de un botón. |
| #156 | Los avisos neutros se mostraban en rojo, como si fueran rechazos. | ✓ | `modales.test.tsx`: cada uno vence en su plazo, dos con «Deshacer» conviven y cada uno deshace lo suyo |
| #156 | El rechazo por fecha de entrega no decía de qué entrega se trataba. | — | Solo redacción. |
| #157 | Deshacer con el aviso visible reemplazaba listas enteras y pisaba lo agregado o editado después. | ✓ | `deshacer.test.ts`: conserva lo que se agregó, editó o borró después, y avisa si algo no pudo volver |
| #157 | Una parte hecha, no manual y sin registro que la declare se reabría sola tras importar el respaldo. | ✓ | `respaldo.test.ts`: quedan solo los registros posteriores que el archivo no tiene, y las partes según los vigentes |
| #157 | Con letra grande, la insignia de la Bandeja tapaba el ícono de la pestaña. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #157 | El anillo de foco de «Semana anterior» no tenía aire hasta el título. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #158 | La instalación de Playwright en CI se colgaba 10 a 17 minutos y había que relanzar a mano. | — | CI, despliegue o configuración: no hay entradas que generar. |
| #161 | Con letra al 200 %, el título del rango de la semana pisaba la flecha siguiente. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #161 | Con letra al 200 %, el domingo quedaba fuera de la pantalla. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #161 | Deshacer «Juntar» o «Materia/Rutina» pisaba renombres posteriores de la tarea o materia. | ✓ | `deshacer.test.ts`: conserva lo que se agregó, editó o borró después, y avisa si algo no pudo volver |
| #162 | «¿A qué hora te levantaste?» aceptaba una hora futura, incluida la supuesta por defecto. | — | La tarjeta «¿A qué hora te levantaste?» pide haber usado la app de madrugada, y las pruebas empiezan siempre de cero. |
| #166 | Los íconos de la cabecera tenían un área táctil menor a 44 px de ancho. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #167 | Con letra al 200 %, los botones Hecho/Parcial/No se cortaban a mitad de palabra. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #167 | La duración de una parte («3 h») se partía en dos líneas. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #168 | «Fijar acá» avisaba sin «Deshacer». | ✓ | `pantallas.test.tsx`: ninguna pantalla se rompe, pierde el foco, deja algo sin nombre ni cierra de más |
| #174 | «Soltar todo» no guardaba versión del plan y el Deshacer revertía fijados anteriores de a uno. | ✓ | `deshacer.test.ts`: cada acción deja una sola entrada con nombre, y ↶ las deshace de a una dejando todo como estaba |
| #174 | Se podía guardar una rutina con «No» todos los días, que no se ubicaría nunca. | ✓ | `formularios.test.ts`: una franja aceptada deja algún día y entra una sesión en la grilla; el respaldo la toma |
| #174 | En Ajustes → Rutinas el nombre se partía letra por letra si la descripción era larga. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #176 | Las píldoras de bloques seguidos no ofrecían «Fijar acá». | — | Se probó quitando el «Deshacer» y no saltó: el recorrido casi nunca fija un grupo de bloques. |
| #177 | Con letra grande, un aviso de varias líneas tapaba la barra de la semana. | — | Es tamaño en pantalla con letra grande y jsdom no calcula medidas. |
| #178 | Con letra muy grande, días y horas de la grilla no entraban en sus columnas. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #186 | Los pedidos CalDAV no tenían timeout y podían quedar colgados. | ✓ | `api/propiedades-afuera.test.ts`: solo un 401 o 403 es contraseña rechazada, y lo que no contesta se corta a los 15 s |
| #186 | Un error en el upsert de calendars se ignoraba. | ✓ | `api/propiedades.test.ts`: en cualquier llamada, se contesta que falló, se reporta y no se sigue escribiendo |
| #186 | Un error al leer google_channels se trataba como «sin canales» y se seguía borrando la cuenta. | ✓ | `api/propiedades.test.ts`: en cualquier llamada, se contesta que falló, se reporta y no se sigue escribiendo |
| #186 | Errores de base en tokens, canales y google_event_id se ignoraban en la sincronización con Google. | ✓ | `api/propiedades.test.ts`: en cualquier llamada, se contesta que falló, se reporta y no se sigue escribiendo |
| #186 | Un error de check_cron_key respondía 401 en vez de 500. | ✓ | `api/propiedades.test.ts`: en cualquier llamada, se contesta que falló, se reporta y no se sigue escribiendo |
| #186 | Un archivo que no era PDF llegaba a consumir cupo. | ✓ | `api/propiedades-cupos.test.ts`: solo lo gasta lo que se calcula, y pasado el cupo se contesta 429 con Retry-After |
| #186 | El limiter se vaciaba entero al pasar 1000 claves, reseteando los topes. | ✓ | `api/_lib/propiedades.test.ts`: deja pasar N por ventana y lo de una clave nunca reinicia lo de otra reciente |
| #187 | El aro del bloque seleccionado se desvanecía lentamente al cerrar la burbuja. | — | Es una transición de CSS. |
| #187 | El resorte de la hoja dejaba un hueco visible debajo al pasarse hacia arriba. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #187 | Con letra grande, el aviso y el resumen fijo de abajo quedaban uno encima del otro. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #188 | El azul de las opciones de ActionSheet no cumplía contraste AA (4,32:1). | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #188 | El viewport bloqueaba el zoom (revertido después por decisión en #217). | — | CI, despliegue o configuración: no hay entradas que generar. |
| #188 | En Rutinas e Inicio de cuatrimestre, el campo con nombre repetido no quedaba marcado aria-invalid. | — | El nombre repetido en Cuatrimestre y Rutinas no está en los generadores de rechazo. |
| #194 | Pasar a rutina una materia con mucho estudio semanal generaba un respaldo imposible de importar. | ✓ | `formularios.test.ts`: una materia con cualquier estudio semanal, pasada a rutina, se exporta e importa |
| #194 | Desde el calendario se creaban títulos de más de 300 y fechas fuera de rango que rompían el respaldo. | ✓ | `lugares.test.ts`: lo que crea la importación pasa el respaldo, y repetirla no cambia nada |
| #194 | Tras Deshacer en la Bandeja el foco caía en el título en vez de la tarjeta que volvía. | ✓ | `bandeja.test.tsx`: avisa, no pierde el foco, un toque doble vale por uno, y «Deshacer» devuelve todo |
| #194 | Un estudio semanal casi cero se descartaba o quedaba en 1 min sin aviso. | ✓ | `formulariosPantalla.test.tsx`: Materia: marca y explica cada campo, enfoca el primero y no guarda ni corrige nada |
| #195 | «Dejar como está» decía «Todo sigue como estaba» aunque sacaba el bloque de debajo de la comida. | — | Solo redacción. |
| #197 | No había dónde ver ni recuperar las tareas archivadas. | — | Faltaba una pantalla entera; no hay regla general que lo pida. |
| #197 | Al importar, una parte declarada por un registro posterior al respaldo pasaba a manual y ya no se reabría al corregirlo. | ✓ | `respaldo.test.ts`: quedan solo los registros posteriores que el archivo no tiene, y las partes según los vigentes |
| #197 | El endpoint público de CSP dejaba pasar texto arbitrario al rastreador de errores. | ✓ | `api/propiedades-afuera.test.ts`: no reenvía texto libre, venga lo que venga |
| #197 | Un cuerpo chunked sin content-length se leía entero sin tope. | ✓ | `api/propiedades-afuera.test.ts`: corta un cuerpo sin content-length apenas pasa el tope |
| #197 | Una persona podía ocupar la cola global de geocodificación con llamadas simultáneas. | ✓ | `api/propiedades-cupos.test.ts`: de varios pedidos simultáneos de una persona pasa uno, y los otros no gastan cupo |
| #199 | Un cambio que la base rechazaba para siempre seguía en pantalla hasta recargar. | ✓ | `guardado.test.ts`: vuelve como estaba, lo demás queda guardado y el aviso dice justo eso |
| #204 | Doble toque en «Guardar» creaba dos actividades iguales. | ✓ | `camposPantalla.test.tsx`: tocar «Guardar» varias veces deja una sola tarea |
| #204 | Deshacer tras «Fijar acá» apilaba otra versión y un segundo Deshacer volvía a fijar. | ✓ | `deshacer.test.ts`: cada acción deja una sola entrada con nombre, y ↶ las deshace de a una dejando todo como estaba |
| #204 | Un lugar en ómnibus sin dirección no avisaba que no se puede calcular el viaje. | — | Es un aviso fijo de un solo formulario. |
| #204 | Las tareas archivadas no mostraban su fecha. | — | Es un dato que faltaba en una sola lista. |
| #205 | Los avisos con nombres largos del usuario crecían sin límite. | ✓ | `camposPantalla.test.tsx`: un título largo se dice en vez de cortarse, y el aviso recorta lo que repite |
| #205 | Los íconos de la cabecera de la Semana no crecían con la letra del sistema. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #205 | Con letra grande, el formulario de Rutinas partía palabras y apretaba las filas por día. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #207 | El segundo toque de un doble toque que cerraba una hoja caía en lo que quedaba debajo. | ✓ | `modales.test.tsx`: tras cerrar una hoja, solo se descarta el toque real que cae enseguida en el mismo lugar |
| #208 | Un domingo, la planificación semanal resumía la semana que terminaba y decía «hay margen» pese a un parcial. | ✓ | `formularios.test.ts`: la planificación semanal resume de lunes a domingo la semana que sigue |
| #209 | Un texto como «Casa de la abuela Marta» se reconocía como el lugar «Casa». | ✓ | `lugares.test.ts`: una ubicación que solo menciona el nombre de un lugar es otro lugar |
| #210 | Cambiar los ajustes de comidas recalculaba las comidas de días pasados. | ✓ | `plan.test.ts`: cambiar, sacar o agregar comidas en Mi semana no toca las que ya empezaron, ni hoy ni ningún día anterior |
| #211 | La planificación semanal no decía de qué semana era. | — | Es un título fijo de una sola pantalla. |
| #211 | El silo de una rutina ya contaba la semana próxima pero decía «esta semana». | — | Es el texto de una sola etiqueta, y compararlo repetiría la cuenta del código. |
| #211 | Marcar como casa un lugar sin dirección ocultaba «Falta tu casa» aunque no se podía calcular traslados. | — | Es la condición de un solo aviso de Lugares. |
| #213 | Recargar la página perdía lo escrito en editores y formularios de Ajustes. | ✓ | `historia.test.tsx`: sobrevive a cerrar y a recargar hasta que se guarda o se descarta, y cuenta como pendiente |
| #213 | Cerrar un formulario con cambios los descartaba sin preguntar. | ✓ | `cerrar.test.tsx`: con algo escrito pregunta, sin cambios no, y sin guardar nunca cambia los datos |
| #215 | Reactivar «Primeros pasos» desde Ajustes no lo mostraba en la Semana hasta cambiar de pestaña. | ✓ | `historia.test.tsx`: se guarda y vuelve en el acto, tantas veces como se pida |
| #215 | La marca de «Primeros pasos» era del dispositivo y una cuenta nueva no veía la guía. | ✓ | `guardado.test.ts`: esconde la guía solo en la cuenta que la saltó |
| #217 | En iPhone la app hacía zoom al enfocar campos con letra menor a 16 px. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #217 | En Materias y Rutinas los campos quedaban desalineados por la ayuda de uno de ellos. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #217 | En Lugares y Materias había textos pegados, sin espaciado. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #217 | Roy se veía con escalas y huecos distintos entre tarjetas de la Bandeja. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #217 | El buscador de Ajustes mostraba dos anillos de foco. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #218 | La primera congelación solo guardaba ayer; los días anteriores se recalculaban al cambiar comidas. | ✓ | `plan.test.ts`: cambiar, sacar o agregar comidas en Mi semana no toca las que ya empezaron, ni hoy ni ningún día anterior |
| #218 | Las rutinas no se planificaban en la semana siguiente. | ✓ | `rutinas.test.ts`: la semana próxima tiene todas sus sesiones, o dice cuánto falta, y el estudio no se las saca |
| #221 | Con letra grande, la ✕ de las hojas se asomaba fuera de la pantalla. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #221 | Con letra grande, las etiquetas largas de Ajustes empujaban los chevrons fuera de la pantalla. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #221 | Con letra grande, los siete días de la planificación semanal no entraban en la hoja. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #222 | La semana próxima quedaba con menos sesiones de rutina porque el estudio se planificaba antes. | ✓ | `rutinas.test.ts`: la semana próxima tiene todas sus sesiones, o dice cuánto falta, y el estudio no se las saca |
| #222 | El bloque de rutina de hoy contaba como una sesión de la semana siguiente. | ✓ | `rutinas.test.ts`: la semana próxima tiene todas sus sesiones, o dice cuánto falta, y el estudio no se las saca |
| #222 | Si una rutina no entraba la semana próxima, no se avisaba. | ✓ | `rutinas.test.ts`: la semana próxima tiene todas sus sesiones, o dice cuánto falta, y el estudio no se las saca |
| #223 | Poner el almuerzo en 0 min borraba los almuerzos de semanas pasadas. | ✓ | `plan.test.ts`: cambiar, sacar o agregar comidas en Mi semana no toca las que ya empezaron, ni hoy ni ningún día anterior |
| #223 | Los días pasados mostraban «corrido de las HH:MM» o solapes calculados con la configuración nueva. | ✓ | `plan.test.ts`: cambiar, sacar o agregar comidas en Mi semana no toca las que ya empezaron, ni hoy ni ningún día anterior |
| #223 | El importador no validaba mealRuns ni mealsFrozenThrough. | ✓ | `respaldo.test.ts`: se rechaza nombrando lo que falla, sin caracteres invisibles en el mensaje |
| #225 | La dirección y los alias de un lugar no tenían tope de largo. | ✓ | `respaldo.test.ts`: se rechaza nombrando lo que falla, sin caracteres invisibles en el mensaje |
| #225 | Varios toques en el mismo instante duplicaban registros, materias o entregas. | ≈ | `modales.test.tsx`: una ráfaga sobre el mismo guardado guarda una vez, y otra ráfaga más tarde, otra vez |
| #225 | Escape, arrastrar, «‹ Ajustes» y «Cancelar» descartaban sin preguntar. | ✓ | `cerrar.test.tsx`: con algo escrito pregunta, sin cambios no, y sin guardar nunca cambia los datos |
| #225 | Guardar una fecha límite ya pasada no avisaba. | ≈ | `camposPantalla.test.tsx`: una fecha límite ya pasada se avisa antes y al guardar, sin bloquear |
| #225 | Se guardaba un cuatrimestre ya terminado o de un solo día. | ✓ | `camposPantalla.test.tsx`: guarda solo un cuatrimestre posible: de más de un día, hasta 12 meses y sin terminar |
| #225 | La navegación de semanas no tenía límite de años. | — | Es el tope de dos flechas: llegar pide cientos de toques seguidos. |
| #225 | Los nombres conservaban caracteres de control bidi que alteraban el texto mostrado. | ✓ | `lugares.test.ts`: ningún nombre guardado conserva caracteres que den vuelta el texto |
| #225 | Mantener apretada una comida pasada no explicaba que no se puede mover. | — | Es mantener apretado con el dedo sobre un solo tipo de bloque. |
| #229 | Cambiar Mi semana movía las comidas de hoy que ya habían empezado. | ✓ | `plan.test.ts`: cambiar, sacar o agregar comidas en Mi semana no toca las que ya empezaron, ni hoy ni ningún día anterior |
| #229 | Los errores del importador citaban texto con caracteres invisibles o bidi del archivo. | ✓ | `respaldo.test.ts`: se rechaza nombrando lo que falla, sin caracteres invisibles en el mensaje |
| #229 | El largo de nombre y dirección de un lugar solo lo limitaba maxLength, no el guardado. | ✓ | `guardar.test.tsx`: si algo no puede quedar dice qué, deja el foco en ese campo y no guarda |
| #229 | El importador no limitaba la cantidad de partes por tarea. | ✓ | `respaldo.test.ts`: se rechaza nombrando lo que falla, sin caracteres invisibles en el mensaje |
| #229 | Con letra al tope, la tarjeta «Primeros pasos» dejaba muy poco alto para la grilla. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #230 | Un enlace de entrada vencido o permiso rechazado no mostraba ningún aviso. | ✓ | `historia.test.tsx`: un ingreso que falló se explica en la entrada y no queda en la dirección |
| #231 | La grilla de la Semana dejaba fuera comidas conservadas anteriores a la hora de despertar. | — | Requiere dibujar la grilla de la Semana; no quedó cubierto. |
| #231 | Nombres hechos solo de caracteres invisibles se aceptaban en Lugares y Silos porque isBlank usaba otra lista que stripInvisible. | ✓ | `formularios.test.ts`: isBlank dice que no se ve nada solo cuando stripInvisible no deja nada |
| #231 | «Saltar por ahora» dejaba que un segundo toque inmediato actuara sobre lo siguiente. | — | Ese botón ya no está en la Bandeja: hoy solo lo tiene «Primeros pasos». |
| #231 | El estado vacío del buscador de Ajustes mostraba lo tipeado con caracteres bidi. | ✓ | `cerrar.test.tsx`: nunca muestra letras invisibles, y con texto el primer Escape lo limpia y el segundo cierra |
| #231 | El campo de «Rutina nueva» conservaba el carácter RLO al tipear. | ✓ | `camposPantalla.test.tsx`: Rutina nueva: el nombre guardado se ve, no se repite y no lleva caracteres invisibles |
| #231 | Etiquetas de Mi semana, Hoy y Silos > Nueva no estaban asociadas a sus campos. | ✓ | `formulariosPantalla.test.tsx`: todo campo tiene nombre, los botones de alternancia dicen su estado y nada lee ▼ ▲ |
| #235 | El widget seguía listando entregables vencidos con minutos pendientes. | ✓ | `api/_lib/propiedades.test.ts`: no lista entregables con el vencimiento pasado, aunque les quede tiempo |
| #235 | El widget mostraba datos viejos o sin conexión sin avisarlo y refrescaba poco. | ✓ | `api/_lib/propiedades.test.ts`: avisa la antigüedad de datos viejos o guardados, y nunca dice «al día» sin datos |
| #236 | Crear una entrega con materia «+ Nueva…» de nombre repetido perdía la entrega. | ✓ | `camposPantalla.test.tsx`: una materia «+ Nueva…» que ya existe recibe la entrega; una nueva queda como materia |
| #236 | Planificación semanal culpaba a tareas vencidas antes de la semana y decía «hay margen en todo» habiendo faltantes. | — | Está en el componente WeeklyPlan, que ninguna propiedad dibuja. |
| #236 | «Tu semana tipo» contaba rutinas inactivas. | ✓ | `formularios.test.ts`: «Tu semana tipo» cuenta solo las rutinas que siguen activas |
| #236 | Los campos numéricos no trataban bien los dígitos de ancho completo. | ✓ | `horas.test.ts`: toda forma aceptada de una duración da los mismos minutos en todos los campos de horas |
| #236 | El año de la fecha límite no se actualizaba al cambiar el campo. | — | Refresco puntual de un rótulo de año en el editor. |
| #236 | Un título largo desbordaba en el detalle de la tarea. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #236 | Los errores de horas vacías y la re-sugerencia de horas fallaban en el borrador. | — | Depende de restaurar un borrador a medio escribir; no quedó cubierto. |
| #236 | Un lugar con nombre invisible se mostraba sin nombre. | — | La app no deja guardar un nombre invisible: solo pasa con datos viejos, y al probarlo no saltó. |
| #238 | Silos calculaba «anteriores» con la semana enfocada y mandaba a anteriores lo que vence esta semana. | — | El error estaba en la llamada de Silos.tsx (pasaba la semana enfocada), no en splitPastSilos: una propiedad del estado no lo ve. |
| #238 | «No hace falta traslado» no ofrecía Deshacer. | ✓ | `bandeja.test.tsx`: avisa, no pierde el foco, un toque doble vale por uno, y «Deshacer» devuelve todo |
| #241 | Un test pesado de Planificación semanal superaba el límite de 5 s en CI. | — | CI, despliegue o configuración: no hay entradas que generar. |
| #242 | Un evento movido cuyo evento ya no existe no se dibujaba pero seguía contando en la pestaña. | ✓ | `opciones.test.ts`: hay una tarjeta por cada cosa que pregunta, y una sola para «No llegás a todo» |
| #244 | «Guardar para L M M J V» mostraba días ambiguos de una letra. | — | Solo redacción. |
| #244 | El aviso de Deshacer tapaba flechas, rango y herramientas de la Semana. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #244 | Los textos sr-only de los buscadores estiraban el documento y creaban un segundo scroll en la Bandeja. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #244 | Al crear una rutina se veían migas y título repetidos. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #245 | Instalar Playwright con apt-get en CI se colgaba y mataba los jobs. | — | CI, despliegue o configuración: no hay entradas que generar. |
| #246 | «Eliminar todo» de una rutina dejaba huérfana su actividad. | ✓ | `registros.test.ts`: cada tarea tiene su materia, ningún id se repite, los colores no se repiten y una rutina y su silo llevan un solo nombre |
| #246 | Se podía guardar un alias que ya era nombre o alias de otro lugar. | ✓ | `lugares.test.ts`: un nombre o alias de otro lugar se reconoce aunque se escriba distinto |
| #246 | Una rutina pausada ofrecía «Registrar avance». | — | Es una condición fija de una sola hoja, sin nada que generar. |
| #247 | Materias, rutinas, entregas, cuatrimestre y lugares guardaban nombres con espacios dobles e invisibles. | ✓ | `registros.test.ts`: un nombre escrito se guarda con todas sus letras y sin caracteres invisibles ni espacios de más |
| #247 | La materia creada con «+ Nueva…» desde Silos no quedaba marcada como materia. | ✓ | `camposPantalla.test.tsx`: una materia «+ Nueva…» que ya existe recibe la entrega; una nueva queda como materia |
| #247 | «3h de 5h» en planificado vs. hecho resultaba poco claro. | — | Solo redacción. |
| #247 | El aria-label de un bloque «dormías» decía «crítico: no llega a tiempo». | — | Se probó y no saltó: en los casos generados no apareció un bloque «dormías» que además fuera crítico. |
| #248 | El job de staging fallaba porque la imagen de Playwright no trae unzip. | — | CI, despliegue o configuración: no hay entradas que generar. |
| #249 | El botón de guardar saltaba al aparecer un error o «Cambios sin guardar». | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #249 | Con una hoja abierta los avisos tapaban títulos y botones de la cabecera. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #249 | El nombre de rutina tenía un tope literal en el campo, separado de NAME_MAX. | ✓ | `camposPantalla.test.tsx`: Rutina nueva: el nombre guardado se ve, no se repite y no lleva caracteres invisibles |
| #249 | La hoja de Ajustes se achicaba al buscar y un toque donde estaba el campo la cerraba. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #249 | En la demo sin cuenta las casillas de Notificaciones estaban habilitadas sin poder funcionar. | — | Son casillas apagadas en la demo; es una condición fija de una sola pantalla. |
| #251 | Una rutina pausada seguía mostrando el campo «Le dediqué» porque hidden perdía contra .field. | — | Lo ocultaba mal el CSS, y jsdom no aplica la hoja de estilos. |
| #251 | Una entrega cerrada con 0h por falta mostraba en el silo las horas que tenía. | — | Es un texto del componente Silos.tsx; el estado guardado era correcto. |
| #251 | Tras importar un respaldo no quedaba forma de deshacer desde la cabecera. | ✓ | `respaldo.test.ts`: cada deshacer vuelve un paso, también con varias cargas y cambios intercalados |
| #251 | Una actividad de rutina sin silo activo contaba en «Rutinas N» y se listaba en Materias. | — | El contador «Rutinas N» y su lista no los recorre ninguna propiedad. |
| #253 | En Mi semana las ayudas desalineaban campos que van en par. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #253 | «Nada de estudio desde» posterior a «Me acuesto» se aceptaba sin error. | ✓ | `formularios.test.ts`: acepta exactamente los días posibles, y lo aceptado se vuelve a mostrar y a importar igual |
| #253 | Las duraciones se mostraban con formatos distintos según la pantalla. | ✓ | `horas.test.ts`: una duración se muestra igual en todas partes y dice exactamente sus minutos |
| #253 | «Usar» en «¿Dónde es?» no avisaba ni permitía deshacer. | ≈ | `bandeja.test.tsx`: avisa, no pierde el foco, un toque doble vale por uno, y «Deshacer» devuelve todo |
| #253 | La burbuja de un bloque o comida quedaba abierta al cambiar de semana. | — | Pide cambiar de semana con el globito abierto, y el recorrido no puede: el globito deja inerte lo de atrás. |
| #253 | La hoja de un bloque que desaparecía dejaba el foco en «Ajustes». | ✓ | `modales.test.tsx`: solo responde la de arriba, Escape y el fondo cierran una, el foco entra y vuelve |
| #253 | Con letra enorme los nombres en Silos se cortaban en medio de palabras. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #253 | El aviso «Deshecho … semana del …» no nombraba el año de una semana de otro año. | — | Rótulo de un aviso de la pantalla Semana, que no se dibuja. |
| #253 | Escape en «Rutina nueva» no volvía a Rutinas. | — | Cableado de Escape en un formulario. |
| #253 | «Guardar» con alias repetido enfocaba el nombre en vez del alias. | ✓ | `guardar.test.tsx`: si algo no puede quedar dice qué, deja el foco en ese campo y no guarda |
| #254 | En Mi semana algunos errores no marcaban campo y quedaban fuera de pantalla bajo el botón. | ≈ | `formulariosPantalla.test.tsx`: Mi semana: marca y explica cada campo, enfoca el primero y no guarda ni corrige nada |
| #254 | Un alias igual al nombre del propio lugar quedaba guardado. | ✓ | `camposPantalla.test.tsx`: lo guardado no repite nombres ni alias, no tiene invisibles y lo demás se dice |
| #254 | «Pausar» y «Solo esta semana» no ofrecían Deshacer. | ✓ | `fichas.test.tsx`: se hace en el acto, el aviso ofrece «Deshacer» y deshacerlo lo deja como estaba |
| #254 | Casillas de Notificaciones, «Es un parcial» y filas de Ajustes no tenían nombre accesible asociado. | — | Se probó y no saltó: el nombre sale del texto de al lado, y las casillas de Notificaciones están apagadas en la demo. |
| #256 | Los avisos tapaban cabeceras y títulos. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #256 | Escape en campos de hora o fecha dentro de una hoja no cerraba ni volvía. | ✓ | `modales.test.tsx`: solo responde la de arriba, Escape y el fondo cierran una, el foco entra y vuelve |
| #256 | Una parte marcada se veía como botón primario en vez de «hecho». | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #257 | Un toque tardío en «Deshacer» caía en el fondo de la hoja y la cerraba. | — | Es la duración fija de un aviso frente a un toque tardío. |
| #257 | En Mi semana el campo inválido no se veía en rojo y el mensaje salía bajo Guardar. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #257 | Escape, ✕ o fondo descartaban sin preguntar cambios del detalle de entrega y de Ajustes > Hoy. | ✓ | `cerrar.test.tsx`: con algo escrito pregunta, sin cambios no, y sin guardar nunca cambia los datos |
| #257 | Escape en el buscador con texto cerraba en vez de limpiarlo primero. | ✓ | `cerrar.test.tsx`: nunca muestra letras invisibles, y con texto el primer Escape lo limpia y el segundo cierra |
| #257 | El buscador mostraba dos ✕, la nativa y «Limpiar búsqueda». | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #257 | Una rutina salteada «Solo esta semana» no decía «salteada» en la lista. | — | Un rótulo «salteada» en una lista; sin espacio de entradas. |
| #259 | Enter en Mi semana no guardaba como el botón. | ✓ | `formulariosPantalla.test.tsx`: Mi semana: Enter en un campo hace lo mismo que el botón |
| #259 | Confirmar minutos con Enter en la Bandeja llevaba el foco al buscador de la tarjeta siguiente. | — | Se probó con cinco semillas y no saltó: pide dos eventos sin lugar a la vez. |
| #261 | Escape en el formulario de Lugares preguntaba aunque estuviera vacío en vez de volver. | — | La propiedad de «cerrar un formulario» la agarra solo con algunas semillas, no con la fija. |
| #261 | La hoja de un bloque cerraba sin preguntar con partes marcadas o un parcial sin enviar. | ✓ | `cerrar.test.tsx`: con algo escrito pregunta, sin cambios no, y sin guardar nunca cambia los datos |
| #265 | Cambios solo de docs gastaban deploys de Vercel y el límite diario trabó el deploy de main. | — | CI, despliegue o configuración: no hay entradas que generar. |
| #268 | En Mi semana hora y duración inválidas de una misma comida no se marcaban juntas al primer guardado. | ✓ | `formularios.test.ts`: marca de una vez todos los campos mal escritos |
| #268 | Planificación semanal decía «hay margen en todo» habiendo tareas que no entran. | — | Está en el componente WeeklyPlan, que ninguna propiedad dibuja. |
| #268 | Un segundo aviso dejaba al primero sin posibilidad de deshacer. | ✓ | `modales.test.tsx`: cada uno vence en su plazo, dos con «Deshacer» conviven y cada uno deshace lo suyo |
| #268 | Un toque con el dedo dejaba :hover pegado y pausaba el aviso varios segundos. | ✓ | `modales.test.tsx`: cada uno vence en su plazo, dos con «Deshacer» conviven y cada uno deshace lo suyo |
| #268 | El botón «Deshacer» del aviso medía menos de 44 px. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #268 | Nombre de lugar en blanco no daba un mensaje claro al usar o guardar. | ✓ | `guardar.test.tsx`: si algo no puede quedar dice qué, deja el foco en ese campo y no guarda |
| #268 | Respaldos con dos casas, horas absurdas o huso inválido no daban un mensaje propio. | ✓ | `respaldo.test.ts`: se rechaza nombrando lo que falla, sin caracteres invisibles en el mensaje |
| #268 | Con letra grande el globo de la Bandeja quedaba mal ubicado y el texto guía del buscador no entraba. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #270 | «Elegir» una opción de la Bandeja no ofrecía Deshacer. | ✓ | `bandeja.test.tsx`: avisa, no pierde el foco, un toque doble vale por uno, y «Deshacer» devuelve todo |
| #270 | Hecho o No hecho seguido de Deshacer dejaba un plan distinto del anterior. | ✓ | `deshacer.test.ts`: contestar un bloque y deshacerlo deja el plan idéntico |
| #270 | Tras recargar con Ajustes restaurado, «atrás» llegaba antes que las entradas de historial. | ✓ | `historia.test.tsx`: vuelve de la pantalla a la lista, de la lista a la app, y nunca queda una entrada de más |
| #270 | Tab dentro de un globo o una hoja perdía el foco. | ✓ | `modales.test.tsx`: solo responde la de arriba, Escape y el fondo cierran una, el foco entra y vuelve |
| #270 | Con letra al 175 % la ✕ de las hojas se salía de su círculo. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #270 | «No llega al mínimo» listaba tareas que vencen fuera de la semana planificada. | — | Está en el componente WeeklyPlan, que ninguna propiedad dibuja. |
| #271 | «Reacomodar» de la Bandeja no ofrecía Deshacer. | ✓ | `bandeja.test.tsx`: avisa, no pierde el foco, un toque doble vale por uno, y «Deshacer» devuelve todo |
| #274 | Renombrar un lugar desvinculaba los eventos que lo nombraban. | ✓ | `registros.test.ts`: renombrar un lugar no desvincula los eventos que lo nombraban |
| #274 | Un lugar con dirección y minutos manuales nunca se geocodificaba y el ómnibus pedía guardar la dirección. | ✓ | `lugares.test.ts`: un viaje en ómnibus con un extremo sin coordenadas se pide calcular, con minutos a mano |
| #275 | Tras vencer el aviso, borrar materias o guardar Mi semana, lugares o traslados no se podía deshacer con ↶. | ✓ | `deshacer.test.ts`: cada acción deja una sola entrada con nombre, y ↶ las deshace de a una dejando todo como estaba |
| #276 | Deshacer una decisión anterior borraba el tiempo libre de otra y lo volvía a ofrecer. | ✓ | `deshacer.test.ts`: dos decisiones deshechas en cualquier orden dejan todo como estaba, y una sola deja la otra |
| #276 | El pronóstico de las opciones no coincidía con el plan real tras aplicarlas. | ✓ | `opciones.test.ts`: lo que promete una opción es lo que pasa al elegirla: los mismos bloques y lo mismo que falta |
| #276 | El plan quedaba no factible sin ningún mínimo corto y mostraba la sección sin tarjeta. | ✓ | `opciones.test.ts`: el plan no llega solo cuando a algo le falta para su mínimo |
| #276 | El mínimo de las opciones usaba otra unidad y formato que la ficha. | ✓ | `opciones.test.ts`: el mínimo que nombra una opción es el que después muestran la ficha y el plan |
| #277 | «Le dediqué» de una rutina aceptaba más minutos que los que faltaban en la semana. | — | Es el tope que pasa el formulario de TaskDetail.tsx a la validación; el reducer no lo aplica. |
| #278 | Un test pesado de la Bandeja excedía 5 s en CI con coverage. | — | CI, despliegue o configuración: no hay entradas que generar. |
| #280 | Marcar una parte sin minutos creaba una muestra de 0 que reducía «Faltan» a la mitad. | ✓ | `registros.test.ts`: anotar solo minutos no mueve lo que falta de una entrega con partes, y marcar una parte sin minutos no mueve el de las demás |
| #280 | El mínimo mostrado podía superar lo que faltaba. | ✓ | `registros.test.ts`: el mínimo pendiente no supera lo que falta, ni lo que falta el total, y el plan reserva lo que se muestra |
| #281 | Una rutina eliminada volvía al tocar Guardar en su editor aún abierto. | — | Requiere borrar la entidad con su editor abierto; no quedó cubierto. |
| #281 | El borrador del editor de rutina no contaba como cambio pendiente de Ajustes. | ✓ | `historia.test.tsx`: sobrevive a cerrar y a recargar hasta que se guarda o se descarta, y cuenta como pendiente |
| #283 | Fichas, formulario y opciones calculaban lo que falta en unidades distintas. | ✓ | `registros.test.ts`: el mínimo pendiente no supera lo que falta, ni lo que falta el total, y el plan reserva lo que se muestra |
| #283 | La Bandeja ofrecía opciones que no mejoraban nada. | ✓ | `opciones.test.ts`: toda opción sirve: algo queda con menos faltante, nada con más, y sin una rutina se llega a todo |
| #283 | Una rutina atrasada contaba como faltante y volvía críticos bloques de otras tareas. | ✓ | `engine/src/properties.test.ts`: a task that fits nowhere, or a forgiven routine, leaves everyone else's slack alone |
| #284 | Se descartaba una sesión crítica de rutina que caía en horario normal. | ✓ | `rutinas.test.ts`: sin nada más que hacer, entran todas las sesiones que caben en los días que quedan, también si se atrasó |
| #286 | La flecha ↶ tocada con una hoja o popover abierto no deshacía. | — | Es un toque que en el navegador atraviesa el fondo de la hoja; jsdom no lo reproduce. |
| #286 | Borrar un lugar o eliminar una rutina no dejaba entrada en ↶. | ✓ | `deshacer.test.ts`: cada acción deja una sola entrada con nombre, y ↶ las deshace de a una dejando todo como estaba |
| #287 | Las decisiones calculaban de entrada el plan de cada opción y enlentecían la app. | — | Es de rendimiento (cuándo se calcula), no cambia ningún resultado. |
| #290 | «Primeros pasos» quedaba en 2 de 3 para siempre porque el paso 3 exigía tocar «Ver mi plan». | — | Es la condición de un paso en el componente FirstSteps.tsx. |
| #291 | La tarjeta «Comidas sin lugar» nombraba un botón «Hoy no» inexistente. | — | Solo redacción. |
| #291 | La franja citada en «Comidas sin lugar» contradecía la que dejaba mover. | — | Solo redacción. |
| #291 | Un toque sobre una comida salteada la restauraba de inmediato y un doble toque descolocaba Deshacer. | — | Es lo que hace el toque en un solo tipo de comida; el recorrido casi nunca saca una y la vuelve a tocar. |
| #291 | Una opción prometía «llegás a todos los mínimos» dejando corta una tarea que no entra. | ≈ | `formularios.test.ts`: no promete llegar a todo si algo queda afuera, ni dice «todo menos» de nada |
| #293 | El test del doble toque fallaba en runners lentos por usar reloj real. | — | CI, despliegue o configuración: no hay entradas que generar. |
| #296 | Marcar y desmarcar un día en Mi semana reordenaba claves y preguntaba «¿Descartar?». | ✓ | `formularios.test.ts`: sumar y sacar un día no cambia el borrador, y lo escrito sigue ahí al volver |
| #296 | Los errores de Mi semana mostraban nombres técnicos de campos. | — | Solo redacción. |
| #296 | Sumar un día en Mi semana no mostraba los valores de ese día. | ✓ | `formularios.test.ts`: sumar y sacar un día no cambia el borrador, y lo escrito sigue ahí al volver |
| #296 | «Exportar JSON» no daba ninguna confirmación. | ✓ | `respaldo.test.ts`: avisa al descargar, dice cuánto cargó y de cuándo, y «Deshacer» devuelve lo de antes |
| #296 | Un nombre largo de lugar no se cortaba con «…» dentro de flex. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #296 | Los avisos interceptaban toques y tapaban el botón redondo. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #296 | Los dos números de «Esta semana» en Silos se leían en orden confuso. | — | Solo redacción. |
| #296 | En «Nueva» la materia se elegía sola habiendo varias. | — | Preselección de materia en «Nueva»: un estado inicial puntual. |
| #296 | En «Nueva» un nombre de más de 80 caracteres se cortaba en silencio. | ≈ | `formulariosPantalla.test.tsx`: Nueva entrega: marca y explica cada campo, enfoca el primero y no guarda ni corrige nada |
| #296 | Planificación semanal contaba como «no entran» lo vencido antes de la semana planificada. | — | Está en el componente WeeklyPlan, que ninguna propiedad dibuja. |
| #298 | Las opciones de «No llegás a todo» cambiaban más de lo que decían (mínimo y horas). | ✓ | `opciones.test.ts`: una opción cambia solo lo que dice, en minutos enteros, nunca a cero ni más de lo que había |
| #298 | Opciones incompatibles se ofrecían juntas y una ya tomada se volvía a ofrecer. | ✓ | `opciones.test.ts`: lo que ya se eligió no se vuelve a ofrecer, ni lo que lo contradice, y al deshacerlo sí |
| #298 | Se avisaba «no entra aunque no hubiera nada más» aunque una opción la dejaba entrar. | ✓ | `opciones.test.ts`: de lo que se dice que no entra, ninguna opción ofrecida lo deja entrar, y solo se dice de lo que no entraría ni solo |
| #298 | «Usar tiempo libre para X» prometía alcanzar el objetivo. | — | Solo redacción. |
| #298 | El formulario mostraba horas como 6.416666666666667. | ✓ | `horas.test.ts`: los minutos mostrados como horas en un campo se vuelven a leer igual, con pocos decimales |
| #300 | «Entra N de M» no contaba los bloques de la rutina en la semana. | ✓ | `rutinas.test.ts`: «Entra N de M»: N son las sesiones de la semana que no se perdieron, hechas, pasadas o por venir, y nunca son más que las pedidas |
| #300 | La tarjeta de franja ignoraba la franja de cada día y salía aunque un día cumpliera la preferencia. | ✓ | `formularios.test.ts`: avisa que la franja preferida no se cruza solo si ningún día la cruza |
| #300 | «Hecho» sin elegir parte subía «hecho» en Silos sin bajar «faltan». | — | El pedido de elegir la parte está en el componente Inbox.tsx. |
| #300 | El error de orden de comidas culpaba al almuerzo cuando el desayuno caía antes de levantarse. | ✓ | `formularios.test.ts`: una comida puesta antes de levantarse se le marca a ella, no a otra |
| #300 | El mensaje de horas estimadas no coincidía con el rango aceptado. | — | Solo redacción. |
| #300 | Las horas propuestas se mostraban con punto decimal y sin estilo de sugeridas. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #300 | Un toque fantasma tras ✓ marcaba una parte. | ✓ | `bandeja.test.tsx`: avisa, no pierde el foco, un toque doble vale por uno, y «Deshacer» devuelve todo |
| #300 | «Planificar así» no ofrecía Deshacer. | ✓ | `bandeja.test.tsx`: avisa, no pierde el foco, un toque doble vale por uno, y «Deshacer» devuelve todo |
| #301 | main estaba en rojo por un «!» que biome rechaza y un duplicado. | — | CI, despliegue o configuración: no hay entradas que generar. |
| #302 | La Bandeja decía que una tarea no entra mientras otra opción prometía todos los mínimos. | ✓ | `opciones.test.ts`: de lo que se dice que no entra, ninguna opción ofrecida lo deja entrar, y solo se dice de lo que no entraría ni solo |
| #302 | «Gym: entra 0 de 3» ignoraba los bloques ya pasados de la semana. | ✓ | `rutinas.test.ts`: «Entra N de M»: N son las sesiones de la semana que no se perdieron, hechas, pasadas o por venir, y nunca son más que las pedidas |
| #303 | El test de rendimiento fallaba en CI por comparar milisegundos. | — | CI, despliegue o configuración: no hay entradas que generar. |
| #307 | Un «Me acuesto» ya pasado se aceptaba y el plan dejaba estudio después de dormir. | ✓ | `mover.test.ts`: con una hora de acostarse para hoy, aun ya pasada, ningún bloque de hoy termina después |
| #307 | Una fecha de hoy ya vencida se guardaba sin aviso. | ≈ | `camposPantalla.test.tsx`: una fecha límite ya pasada se avisa antes y al guardar, sin bloquear |
| #307 | Un parcial sin título se guardaba llamándose «Parcial». | ≈ | `formulariosPantalla.test.tsx`: Nueva entrega: marca y explica cada campo, enfoca el primero y no guarda ni corrige nada |
| #307 | Se aceptaba una fecha de parcial fuera del cuatrimestre guardado. | — | El parcial fuera del cuatrimestre guardado no está en el generador. |
| #308 | Bandeja, bloque, Ajustes y «no entra» contaban las sesiones de rutina con cálculos distintos. | ≈ | `opciones.test.ts`: hay una tarjeta por cada cosa que pregunta, y una sola para «No llegás a todo» |
| #308 | Una rutina se daba por imposible porque la prueba «sola» dejaba fijos bloques de otras tareas. | ✓ | `engine/src/optionsProperties.test.ts`: what other tasks hold pinned never makes a routine «not fit even alone» |
| #308 | En la semana de creación una rutina pedía más sesiones que los días que quedaban permitían. | ✓ | `rutinas.test.ts`: la semana en que se crea, una rutina no pide más sesiones que los días que quedan, y la siguiente las pide todas |
| #308 | El formulario de rutina aceptaba más veces por semana que días permitidos sin marcarlo. | — | «Veces» mayor que los días permitidos no está en ningún generador. |
| #308 | La sugerencia de minutos no salía del plan real y su tarjeta no se iba al cumplirla. | ✓ | `opciones.test.ts`: la sugerencia de mezclar materias mejora de verdad el plan, y al aceptarla no se vuelve a hacer |
| #308 | Hecho, No hecho, parte y «Usar N min» no dejaban entrada en ↶. | ✓ | `deshacer.test.ts`: cada acción deja una sola entrada con nombre, y ↶ las deshace de a una dejando todo como estaba |
| #308 | Borrar una dirección dejaba su texto en el historial de deshacer. | ✓ | `deshacer.test.ts`: borrar una dirección no deja su texto en la pila |
| #309 | La hoja del evento no mostraba el traslado. | — | Faltaba una sección en una sola hoja; no hay regla general que lo pida. |
| #309 | La Semana no dibujaba el tiempo reservado para traslados. | — | Faltaba dibujar los traslados; compararlos repetiría la cuenta del código. |
| #309 | Minutos en auto sobre el tope se recortaban a 1440 sin avisar. | ✓ | `fichas.test.tsx`: Enter y salir del campo guardan lo mismo; lo que no son minutos queda escrito y marcado |
| #309 | Vaciar minutos en auto no borraba el valor guardado. | ✓ | `registros.test.ts`: los minutos de un viaje se cambian en su lugar de la lista, y olvidarlos los borra |
| #309 | Editar un tiempo de viaje movía su fila al final de la lista. | ✓ | `registros.test.ts`: los minutos de un viaje se cambian en su lugar de la lista, y olvidarlos los borra |
| #309 | Direcciones con solo invisibles no contaban como vacías y se guardaban. | ✓ | `camposPantalla.test.tsx`: lo guardado no repite nombres ni alias, no tiene invisibles y lo demás se dice |
| #309 | Cambiar u olvidar minutos de viaje o dirección no tenía rótulo de Deshacer. | ✓ | `deshacer.test.ts`: cada acción deja una sola entrada con nombre, y ↶ las deshace de a una dejando todo como estaba |
| #312 | Una rutina de 45 minutos no entraba ningún día porque los topes quedaban bajo sus dos franjas. | ✓ | `engine/src/properties.test.ts`: plans every session of a routine whole, one a day, whatever it lasts |
| #312 | La Bandeja y la hoja del bloque contaban un plan distinto al de la Semana. | ✓ | `opciones.test.ts`: hay una tarjeta por cada cosa que pregunta, y una sola para «No llegás a todo» |
| #312 | «Editar rutina» de la tarjeta no abría la hoja de esa rutina. | — | Hoy «Editar rutina» abre dos hojas a la vez (está en la lista de fallas), así que queda fuera del recorrido. |
| #312 | Renombrar una rutina no cambiaba actividad y tarea a la vez. | ✓ | `registros.test.ts`: cada tarea tiene su materia, ningún id se repite, los colores no se repiten y una rutina y su silo llevan un solo nombre |
| #313 | Un par de lugares sin minutos se tomaba como traslado de 0 minutos. | ✓ | `lugares.test.ts`: un par sin minutos usa la vuelta o una estimación de 5 minutos o más, nunca 0 |
| #313 | La hoja de un evento sin lugar guardado no mostraba ni dejaba cambiar sus minutos. | — | Faltaba un campo en una sola hoja; no hay regla general que lo pida. |
| #314 | «Le dediqué» aceptaba hasta 1440 minutos y triplicaba las horas de la tarea. | ✓ | `registros.test.ts`: «Le dediqué» no acepta más minutos que los que se está despierto ese día |
| #314 | «Guardar avance» no se podía deshacer. | ✓ | `deshacer.test.ts`: cada acción deja una sola entrada con nombre, y ↶ las deshace de a una dejando todo como estaba |
| #314 | Deshacer «ajustar el día» dejaba los bloques cerrados como «dormías». | ✓ | `deshacer.test.ts`: deshacer la hora de levantarse vuelve a preguntar por lo que cerró como «dormías» |
| #314 | El desayuno quedaba encima de un bloque de hoy ya empezado. | ✓ | `plan.test.ts`: una comida que no eligió la persona no queda sobre un bloque de hoy ya empezado, si tiene dónde ir |
| #317 | Arrastrar o mover con teclas permitía soltar un bloque encima de un traslado. | — | La lista de ocupado con traslados se arma dentro de Week.tsx, que no se dibuja. |
| #317 | Bloques de hoy pisados por un traslado que creció no se proponían replanificar. | ✓ | `plan.test.ts`: un bloque de hoy que un traslado más largo pisa se propone mover, y no se deja sin decir |
| #317 | Entre eventos superpuestos en lugares distintos se reservaba un traslado dentro de la clase. | ✓ | `engine/src/properties.test.ts`: reserves no trip inside either of two events that overlap |
| #317 | Minutos en auto se veía vacío aunque el plan usaba la vuelta o una estimación. | — | Es el texto de guía de un solo campo. |
| #319 | Deshacer pisaba insumos cambiados después por otras acciones. | ✓ | `deshacer.test.ts`: ↶ no vuelve a poner lo que ya se había deshecho aparte |
| #319 | Elegir, crear rutina, ordenar o ignorar no dejaban entrada y ↶ deshacía una acción anterior. | ✓ | `deshacer.test.ts`: dos decisiones deshechas en cualquier orden dejan todo como estaba, y una sola deja la otra |
| #319 | Deshacer un aviso no sacaba su entrada de la pila de ↶. | ✓ | `deshacer.test.ts`: deja todo como antes de la respuesta y saca su entrada de la pila |
| #319 | La pila de ↶ sobrevivía a «Salir». | ✓ | `deshacer.test.ts`: lo automático (replanificar, cálculos de traslado) no toca la pila, y salir la vacía |
| #319 | Deshacer la eliminación de una materia no devolvía sus bloques empezados y quedaban registros huérfanos. | ✓ | `deshacer.test.ts`: eliminar una materia o rutina y deshacerlo deja todo idéntico, también lo pasado |
| #322 | Se podían poner las comidas fuera de orden moviéndolas. | ✓ | `plan.test.ts`: una comida que la app deja mover queda en su orden del día |
| #322 | La lista de Rutinas mostraba la duración pedida y no la que se planifica. | ✓ | `formularios.test.ts`: una sesión que no cae en la grilla se muestra como lo que de verdad ocupa |
| #322 | Guardar horas para lo detectado no actualizaba lo detectado sin aceptar. | ✓ | `registros.test.ts`: cambiar las horas de lo detectado solo toca lo que nadie aceptó, y volver a ellas no revive nada |
| #322 | «Volver…» no contaba lo detectado cuyo evento ya no existía. | ✓ | `formularios.test.ts`: lo detectado se cuenta igual aunque su evento ya no esté |
| #323 | «Empezar antes» desaparecía porque una rutina atrasada perdonada contaba como mínimo faltante. | ✓ | `engine/src/optionsProperties.test.ts`: a forgiven routine that is short never takes «Empezar antes» away |
| #324 | Un toque que guardaba dirección, minutos y lugar, o importaba un programa, dejaba varias entradas en ↶. | ✓ | `deshacer.test.ts`: un toque que cambia varias cosas deja una sola entrada, y ↶ las devuelve todas |
| #324 | Abrir un evento con traslado dejaba una entrada en ↶ por el cálculo de ómnibus. | ✓ | `deshacer.test.ts`: lo automático (replanificar, cálculos de traslado) no toca la pila, y salir la vacía |
| #328 | Replanificar dos veces seguidas cambiaba los días siguientes porque la primera pasada colocaba bloques de hoy que luego se congelaban. | ✓ | `src/planIdempotente.test.ts`: propiedad: tareas y hora cualesquiera, refresh² == refresh |
| #328 | La demo cargaba el plan sin reflejar los check-ins del historial (50 bloques pasaban a 48 al primer refresh). | ✓ | `plan.test.ts`: replanificar dos veces es lo mismo que una, y la demo recién cargada ya está planificada |
| #330 | Los e2e usaban esperas fijas que competían con los tiempos de gracia del doble toque de la app. | — | CI, despliegue o configuración: no hay entradas que generar. |
| #330 | Un silo semanal de 5h30 reservaba 6h en el plan. | ✓ | `engine/src/properties.test.ts`: reserves exactly a weekly total, rounded up to the grid and never more |
| #331 | Repartir tiempo aceptaba temas sin nombre, repetidos o larguísimos. | ✓ | `formularios.test.ts`: un reparto aceptado no deja temas nuevos sin nombre, repetidos ni larguísimos |
| #331 | Al bajar y volver a subir el Total, el mínimo recortado no volvía al elegido. | ✓ | `formularios.test.ts`: el mínimo que se ve es siempre el elegido, recortado al total del momento |
| #331 | Repartir tiempo no tenía tope de temas. | — | Se probó quitando el tope de temas y no saltó: ninguna prueba suma más de 30. |
| #331 | El slider de un tema ya hecho no decía «hecho». | — | Es la etiqueta de un solo control. |
| #331 | Faltaba margen bajo el nombre del tema nuevo. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #331 | En Silos la barra inferior tapaba contenido porque el scroll no sumaba la zona segura. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #332 | La ficha decía «mínimo 5h» (lo que faltaba) y la hoja y el formulario 6h para la misma tarea. | — | La cifra equivocada estaba en el texto de TaskDetail.tsx; las propiedades del estado solo cubren la que nombran las opciones (#497). |
| #334 | Editar la materia guardaba estimateMinutes 0 y el silo mostraba 6h para un estudio de 5,5h. | ✓ | `registros.test.ts`: el estudio semanal que se escribe es el que se guarda, se muestra y se reserva |
| #334 | El formulario de la tarea de estudio pisaba el total exacto con veces × minutos aunque no se tocaran. | ✓ | `camposPantalla.test.tsx`: editar sin tocar las horas las deja como estaban, y con partes el total es su suma |
| #335 | Soltar una rutina en un día no permitido la fijaba y el plan la descartaba: desaparecía sin aviso. | ✓ | `mover.test.ts`: una rutina soltada donde se deja queda en el plan; donde no puede, se dice por qué |
| #336 | El estudio semanal inválido no mostraba mensaje visible asociado al campo. | ≈ | `formulariosPantalla.test.tsx`: Materia: marca y explica cada campo, enfoca el primero y no guarda ni corrige nada |
| #336 | Importar un respaldo no limpiaba caracteres invisibles de todos los textos. | ✓ | `respaldo.test.ts`: entran sin caracteres invisibles ni de dirección, en cualquier campo |
| #336 | Un título largo de evento no se recortaba a 3 líneas. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #336 | Importar no tenía tope de eventos ni de tareas. | ✓ | `respaldo.test.ts`: los topes cuentan eventos, tareas activas y tareas en total, y nada más |
| #336 | Los tres presets de Repartir tiempo quedaban desparejos. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #336 | La hoja del evento no nombraba todos los eventos solapados en otro lugar. | — | Es el texto de una sola hoja, con eventos solapados que la demo no trae. |
| #336 | Un traslado conocido de 0 minutos igual reservaba traslado y margen. | ✓ | `engine/src/properties.test.ts`: reserves nothing for trips known to take 0 minutes, margin included |
| #336 | En Mi semana apagar el último día no avisaba en el control. | — | Aviso de un control al apagar el último día: cableado puntual. |
| #336 | «Dejarla ahí» sin cambios dejaba una entrada en el ↶. | ✓ | `deshacer.test.ts`: dejar una comida donde está, contestando la Bandeja, no deja entrada |
| #336 | «Agregar rutina» no se veía habilitada/deshabilitada según si el nombre era válido. | — | Aspecto habilitado o no de un botón. |
| #336 | La casilla «Guardar como lugar» no tenía nombre accesible con el evento. | — | Es la etiqueta de una sola casilla. |
| #337 | El test mealOutOfOrder con fecha real fallaba los sábados porque el domingo no tiene almuerzo y cena. | — | CI, despliegue o configuración: no hay entradas que generar. |
| #343 | La burbuja del bloque mostraba un total distinto al del silo. | — | La burbuja elegía el total en Week.tsx; shownTotal está cubierta (#207), pero no que la burbuja la use. |
| #343 | La etiqueta «Empezar antes» decía la fecha con una coma sobrante. | — | Solo redacción. |
| #343 | Repartir tiempo no mostraba el mínimo junto al Total. | — | Es un dato que faltaba en una sola hoja. |
| #343 | Las opciones que cambiaban horas o mínimos guardaban valores que no eran múltiplos de 15. | ✓ | `engine/src/optionsProperties.test.ts`: no option offers zero, and the figures it writes are quarter hours |
| #343 | «Un poco de todo» se seguía ofreciendo aunque ya estaba vigente. | ✓ | `opciones.test.ts`: lo que ya se eligió no se vuelve a ofrecer, ni lo que lo contradice, y al deshacerlo sí |
| #343 | Las listas de nombres se unían de maneras distintas según la pantalla. | — | Solo redacción. |
| #343 | Los botones de presets partían palabras. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #343 | La opción decía «Usar tiempo libre para llegar» aunque el pronóstico dejaba cosas afuera. | ✓ | `formularios.test.ts`: no promete llegar a todo si algo queda afuera, ni dice «todo menos» de nada |
| #343 | El respaldo conservaba un mínimo mayor que el estimado. | ✓ | `respaldo.test.ts`: vuelve a cargar, sin referencias huérfanas y con filas que la base acepta |
| #345 | silosNoEntra superaba el timeout de 5 s en CI con coverage. | — | CI, despliegue o configuración: no hay entradas que generar. |
| #346 | Con partes, el total de la tarea no coincidía con la suma de las partes entre Silos, Semana y plan. | ✓ | `registros.test.ts`: con partes y sin nada aprendido, falta lo que suman las que no están marcadas y el total es la suma de todas |
| #346 | El formulario de una entrega con partes permitía escribir horas distintas de la suma. | ✓ | `camposPantalla.test.tsx`: editar sin tocar las horas las deja como estaban, y con partes el total es su suma |
| #346 | «Un poco de todo» decía que se llegaba a todos los mínimos cuando cubría solo el 97 % de cada uno. | ≈ | `formularios.test.ts`: no promete llegar a todo si algo queda afuera, ni dice «todo menos» de nada |
| #346 | La «Sugerencia» no usaba el formato de horas común. | — | Solo redacción. |
| #347 | «Nueva › Hábito semanal» usaba un formulario distinto, con campos de materia y sin las validaciones de rutina. | — | Fue reemplazar un formulario por otro; no hay regla sobre entradas. |
| #347 | Los hábitos creados por el camino viejo no se trataban como rutinas. | ✓ | `guardado.test.ts`: al cargar son rutinas, con límites que alcanzan para su sesión |
| #347 | El silo de una rutina no decía lo mismo que ocupaba en la Semana (2×45 en bloques de 30). | — | La propiedad de la sesión mostrada no pasa por el total del silo (weekLeft). |
| #347 | La Bandeja ofrecía «No hacer» una rutina aunque así todavía no se llegara a todos los mínimos. | ✓ | `opciones.test.ts`: toda opción sirve: algo queda con menos faltante, nada con más, y sin una rutina se llega a todo |
| #348 | «Repartir tiempo» en una entrega sin materia tiraba toda la app. | ✓ | `formularios.test.ts`: dice si entra aunque la tarea todavía no tenga materia o la materia no exista |
| #348 | Un error dentro de la hoja de reparto tumbaba la app entera. | ✓ | `historia.test.tsx`: cualquier error deja una pantalla con salida, y en una hoja solo cierra la hoja |
| #348 | Bajar el Total por debajo del mínimo recortaba el mínimo sin avisar. | — | Es un solo aviso de «Repartir tiempo», sin regla general que lo pida. |
| #349 | La fecha límite por defecto de una entrega nueva no seguía la convención 23:59 a 3 días. | ✓ | `formularios.test.ts`: la fecha límite de una entrega nueva es a las 23:59 del tercer día |
| #349 | Faltaba margen entre la nota, «Repartir tiempo» y «Partes». | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #349 | En Planificación semanal «5h30» se partía en dos líneas. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #349 | Una dirección larga en Lugares no se recortaba. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #349 | Botones chicos, selects y flechas de semana medían menos de 44 px. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #349 | El respaldo no explicaba qué era ni cuánto se había importado. | ✓ | `respaldo.test.ts`: avisa al descargar, dice cuánto cargó y de cuándo, y «Deshacer» devuelve lo de antes |
| #349 | El ↶ recortaba el texto también para lectores de pantalla. | — | Los textos de la demo son cortos y nunca llegan a recortarse. |
| #349 | Un respaldo con entrega 0/0 sin partes la descartaba y dejaba registros huérfanos. | ✓ | `respaldo.test.ts`: vuelve a cargar, sin referencias huérfanas y con filas que la base acepta |
| #349 | En la demo las casillas de notificaciones parecían activables. | — | Es el aspecto de unas casillas en la demo. |
| #351 | El mínimo no tocado no seguía al Total (una parte de 1h no daba mínimo 1h). | — | Que el mínimo sin tocar siga al total no lo verifica ninguna propiedad. |
| #351 | Partes que sumaban más de 1000 h no mostraban error en la lista de partes. | — | El error de la lista de partes por más de 1000 h no está en los generadores. |
| #351 | Botones y chips de días medían menos de 44 px. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #351 | Las partes no entendían duraciones como (2h), (1h30) o (90 min). | ✓ | `horas.test.ts`: una parte toma los minutos de cualquier forma de escribir su duración entre paréntesis |
| #351 | «Horas estimadas» cerrado no mostraba el valor en formato 3h15. | — | Formato de un campo cerrado; no quedó cubierto. |
| #351 | Con letra grande se recortaban «Me levanté/acuesto a las» y la fecha límite. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #351 | Al editar se podía cambiar el tipo de la tarea. | — | Cableado: el tipo no se puede cambiar al editar. |
| #351 | El silo de rutina no decía «entra N de M» igual que la Bandeja. | — | Faltaba la frase en Silos.tsx; la cuenta de siloWeekFit está cubierta, pero no que el silo la muestre. |
| #351 | «Repartir tiempo» abierto desde una opción no indicaba que era una propuesta. | — | Es un texto fijo que faltaba en una sola hoja. |
| #353 | Los minutos de ómnibus de un evento solo se calculaban al abrir su tarjeta. | — | Pide horarios de ómnibus al servidor, y la demo no los tiene. |
| #353 | Distintos campos de horas no entendían formatos como «3h15» o «3:15». | ✓ | `horas.test.ts`: toda forma aceptada de una duración da los mismos minutos en todos los campos de horas |
| #353 | Partes como «(1:30)» o «(90')» no se entendían y «(1h75)» no avisaba. | ✓ | `horas.test.ts`: lo que no son horas se rechaza con un mensaje, nunca se lee como otra cosa |
| #353 | «Cerrar», ✕, íconos de cabecera y casillas tenían área táctil menor a 44 px. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #353 | Con letra al 200 % las horas de Mi semana desbordaban a lo ancho. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #353 | La semana vista con «›» cambiaba al cruzar la medianoche del domingo. | — | Pide dejar la app abierta hasta después de la medianoche del domingo; el recorrido dura segundos. |
| #353 | Un traslado que empezaba antes de la hora de levantarse no se avisaba. | ✓ | `rutinas.test.ts`: si para llegar a algo hay que salir antes de levantarse, se avisa, y si no, no |
| #353 | Las líneas se listaban como «128 → 710» en vez de «128 y 710». | — | Solo redacción. |
| #353 | «Cerrar resumen» no cerraba Ajustes entero. | — | Es lo que hace un solo botón. |
| #353 | El aria-label de una comida movida sobre algo fijo no lo decía. | — | Es la redacción de una sola etiqueta. |
| #354 | El respaldo no llevaba las rutas de ómnibus guardadas. | ✓ | `respaldo.test.ts`: deja lo mismo, con ids nuevos y referencias consistentes, en el mismo orden |
| #354 | Los eventos importados quedaban solo en pantalla y al reconectar el calendario se duplicaban. | ✓ | `respaldo.test.ts`: deja lo mismo, con ids nuevos y referencias consistentes, en el mismo orden |
| #354 | Las comidas pasadas del respaldo se mezclaban con las escritas al abrir la cuenta vacía. | ✓ | `respaldo.test.ts`: deja lo mismo, con ids nuevos y referencias consistentes, en el mismo orden |
| #354 | Tras cargar un respaldo, las listas volvían en otro orden al recargar. | ✓ | `respaldo.test.ts`: deja lo mismo, con ids nuevos y referencias consistentes, en el mismo orden |
| #354 | Errores al cargar (evento que termina antes de empezar, semana tipo incompleta) no tenían mensaje claro. | ✓ | `respaldo.test.ts`: se rechaza nombrando lo que falla, sin caracteres invisibles en el mensaje |
| #356 | Los campos de horas abrían teclado numérico y no permitían escribir «3h15». | — | Es el teclado que abre el teléfono; jsdom no tiene. |
| #356 | Los campos de horas tenían mensajes de error distintos. | — | Solo redacción. |
| #356 | El campo Horas de Repartir tiempo no entendía «3h15», «3:15» ni dígitos de ancho completo. | ✓ | `camposPantalla.test.tsx`: el campo Horas entiende los mismos formatos y redondea al cuarto de hora |
| #356 | Paréntesis con cifras que no eran minutos, como «(1e2)» o «(.5)», no avisaban. | ✓ | `horas.test.ts`: un paréntesis que no empieza con cifra es parte del nombre; uno con cifras mal puestas avisa |
| #358 | Cargar el respaldo de una demo en la otra mezclaba registros. | ✓ | `respaldo.test.ts`: quedan solo los registros posteriores que el archivo no tiene, y las partes según los vigentes |
| #358 | Dos cargas de respaldo no dejaban dos entradas en el ↶. | ✓ | `respaldo.test.ts`: cada deshacer vuelve un paso, también con varias cargas y cambios intercalados |
| #358 | Cargar un respaldo grande planificaba dos veces y el tope de 2000 tareas tardaba ~36 s. | — | Es de rendimiento (tiempo de carga y tope), no una regla del estado. |
| #358 | Se aceptaban eventos con fechas fuera de 2000–2100. | ✓ | `respaldo.test.ts`: se rechaza nombrando lo que falla, sin caracteres invisibles en el mensaje |
| #358 | Se aceptaban versiones desconocidas, eventos de duración absurda y totales sin tope en Repartir. | ✓ | `respaldo.test.ts`: lo que no es un respaldo de una versión conocida se rechaza |
| #358 | Dejar vacío «Avisar cuando el margen baja de» no se guardaba como 0 h. | — | El margen de aviso vacío no está en ningún generador. |
| #360 | La vista previa de una opción prometía un faltante que no ocurría al aplicarla. | ✓ | `opciones.test.ts`: lo que promete una opción es lo que pasa al elegirla: los mismos bloques y lo mismo que falta |
| #360 | Una opción podía decir «todo menos» seguido de una lista vacía. | ✓ | `formularios.test.ts`: no promete llegar a todo si algo queda afuera, ni dice «todo menos» de nada |
| #362 | Los e2e tenían 10 esperas fijas propensas a carreras. | — | CI, despliegue o configuración: no hay entradas que generar. |
| #363 | La base y la sincronización aceptaban textos, números y JSON sin tope. | ✓ | `api/propiedades-sync.test.ts`: entra en los topes de la base, por largo que venga del proveedor |
| #364 | Con 1000 entregas y 2500 eventos, schedule tardaba ~20 s. | — | Es rendimiento (tiempo de cómputo); ya lo cubre escala.test.ts con un caso fijo y una propiedad con reloj sería inestable. |
| #364 | Generar opciones con 400 tareas tardaba 30 s. | ✓ | `engine/src/optionsProperties.test.ts`: previews a bounded number of options per kind, however many tasks there are |
| #364 | El tope del respaldo contaba tareas hechas y descartadas y rechazaba cuentas normales. | ✓ | `respaldo.test.ts`: los topes cuentan eventos, tareas activas y tareas en total, y nada más |
| #365 | Si la base rechazaba una parte, la tarea quedaba guardada a medias aunque el aviso decía que volvió. | ✓ | `guardado.test.ts`: no traba las demás filas, y la tarea rechazada queda entera como antes |
| #365 | El «Entendido» del aviso de rechazo quedaba tapado o inerte bajo una hoja. | ✓ | `modales.test.tsx`: solo responde la de arriba, Escape y el fondo cierran una, el foco entra y vuelve |
| #365 | Editar algo borrado en otra pestaña lo recreaba. | ✓ | `guardado.test.ts`: cada vez lee la base antes de correr sus controles; uno nuevo, solo si vino de un borrador |
| #365 | Un 401/403 por perder la invitación se trataba como rechazo de datos. | ✓ | `guardado.test.ts`: si es porque la cuenta perdió el acceso, se dice eso y no se deshace nada |
| #366 | Al abrir una hoja el foco caía en el h2. | ✓ | `modales.test.tsx`: solo responde la de arriba, Escape y el fondo cierran una, el foco entra y vuelve |
| #366 | «Falta / asignado» de Silos se ordenaba por total y saltaba de lugar. | ✓ | `registros.test.ts`: «Falta / asignado»: la misma unidad en los dos, nunca falta más de lo asignado, y el orden no depende del total |
| #366 | Mínimo mayor que las horas detectadas no marcaba los dos campos. | ✓ | `horas.test.ts`: horas menores que lo que ya suman las partes, o que el mínimo, se dicen |
| #366 | Una rutina nueva le sacaba tiempo a una entrega sin avisar. | ✓ | `opciones.test.ts`: si una rutina nueva le saca tiempo a una entrega que queda corta, hay una tarjeta que lo dice |
| #366 | A menos de 24 h del fin de semana, «no entra» sugería bajar horas. | — | Es el consejo del texto según la hora, sin un invariante del plan contra el cual medirlo. |
| #366 | Un silo creado a mitad de semana pedía en el plan las horas de la semana entera. | ✓ | `rutinas.test.ts`: la semana en que se crea, el estudio semanal pide la parte de los días que quedan, y la siguiente entero |
| #366 | Silos decía «Esta semana entran…» sin que la Bandeja preguntara nada y con otro plan. | — | Lo que decide si se muestra está en Silos.tsx (planAsks); quitar el control en siloWeekFit no cambia nada visible para la propiedad. |
| #366 | Anotar horas en tareas con partes sin marcar no explicaba que no bajaba lo que falta. | — | Es la redacción de un solo aviso. |
| #366 | El registro del service worker no tenía catch ni reintento. | — | CI, despliegue o configuración: no hay entradas que generar. |
| #368 | Datos aceptados por la base producían respaldos que el import rechazaba. | ✓ | `src/respaldoVuelve.test.ts`: 200 cuentas al azar: exportar -> importar no da error |
| #368 | Si también se rechazaba la reversión, caía en «Algo falló». | ✓ | `guardado.test.ts`: vuelve como estaba, lo demás queda guardado y el aviso dice justo eso |
| #368 | El aviso decía «Lo demás sí se guardó» aunque no había otros cambios. | ✓ | `guardado.test.ts`: vuelve como estaba, lo demás queda guardado y el aviso dice justo eso |
| #368 | invites.email y deleted_rows.row_key no tenían tope de largo. | — | Son dos CHECK de SQL sobre columnas que el código no escribe con texto libre; sin Postgres no se pueden ejercitar. |
| #370 | Los errores de proveedores incluían el cuerpo HTML y un 410 de las caminatas no se reportaba. | ✓ | `api/propiedades-afuera.test.ts`: se reporta con un código corto, sin su página, y un 410 se reporta siempre |
| #377 | bajas49 con fecha real fallaba los lunes antes de las 07:00. | — | CI, despliegue o configuración: no hay entradas que generar. |
| #378 | Aceptar un reacomodo horas después movía o borraba bloques que ya habían pasado. | ✓ | `plan.test.ts`: lo pasado no cambia, nada por delante es de algo cerrado o borrado y ningún bloque queda sobre otro |
| #383 | Un 522 de Cloudflare reportaba la página HTML entera como mensaje de error. | ✓ | `api/_lib/propiedades.test.ts`: tiene a lo sumo 300 caracteres y nunca lleva la página HTML |
| #385 | Mover un bloque a una hora pasada o ya pasado no avisaba nada. | ✓ | `flechas.test.tsx`: lo que no empezó se mueve a algo que no pasó o se dice por qué no; lo demás no se mueve |
| #386 | La Demo de pruebas cargada un martes a la tarde dejaba el Gym en 0 de 3. | ≈ | `mover.test.ts`: la Demo de pruebas planifica al menos un Gym en la semana, se cargue cuando se cargue |
| #387 | El área táctil de 44 px de un bloque de 30 min quedaba tapada por el vecino. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #388 | Con los traslados calculados, la Demo de pruebas volvía a quedar sin Gym (0 de 3). | — | La propiedad del Gym no calcula traslados antes de planificar. |
| #388 | El e2e fecha-real contaba bloques antes de que llegaran los traslados (carrera). | — | CI, despliegue o configuración: no hay entradas que generar. |
| #391 | Un bloque de columna entera tapaba el toque de un evento libre de media columna. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #391 | Guardar un silo que vence antes de que entre no avisaba. | — | Aviso al guardar un silo que no entra: no quedó cubierto. |
| #392 | Comidas y bloques pasados o en curso se podían mover con flechas o arrastre sin avisar «Eso ya pasó.». | ✓ | `flechas.test.tsx`: lo que no empezó se mueve a algo que no pasó o se dice por qué no; lo demás no se mueve |
| #392 | Soltar algo futuro en una hora pasada lo saltaba al primer horario libre. | — | Solo pasa al soltar con el dedo: jsdom no tiene medidas para saber dónde cae. |
| #392 | Chocar solo contra lo ya pasado daba un aviso de choque en vez de la hora. | — | Choque contra lo ya pasado al arrastrar: está en Week.tsx, que no se dibuja. |
| #395 | Agarrar el bloque en curso por abajo no avisaba «Eso ya pasó.». | — | Solo pasa al agarrar con el dedo el borde de un bloque; jsdom no tiene medidas. |
| #395 | Había dos textos de «pasado» y chocar con el bloque en curso no nombraba la causa real. | — | Solo redacción. |
| #395 | El aviso de silo que no entra no nombraba la entrega que ocupaba las horas. | — | Es el texto del aviso en TaskEditor.tsx (qué entrega nombra). |
| #395 | El aviso de horas despierto no contaba día por día ni estaba en castellano claro. | ✓ | `rutinas.test.ts`: las horas despierto hasta una fecha son la suma de las de cada día |
| #396 | Archivar una actividad y recuperarla no devolvía el plan como estaba. | ✓ | `deshacer.test.ts`: recuperar enseguida lo archivado deja el mismo plan por delante |
| #396 | Bajar el estimado por debajo de lo hecho festejaba «entrega cerrada». | — | Es una condición del festejo de una entrega; ninguna prueba de pantalla baja el estimado. |
| #402 | Lugares elegidos en Apple Calendar fallaban al geocodificar aunque el evento traía el pin. | ✓ | `api/propiedades-afuera.test.ts`: guarda el pin y sus minutos salen de ahí, sin buscar la dirección |
| #402 | Una dirección no encontrada literal dejaba los minutos vacíos sin intentar alternativas. | ✓ | `api/propiedades-afuera.test.ts`: se sugiere con los minutos a la calle o a la zona, y se dice con qué se buscó |
| #405 | En Liquid Glass todos los íconos de Ajustes salían naranjas. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #405 | La franja superior de las hojas se veía como una banda más clara. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #406 | La banda clara en la parte superior de las hojas seguía apareciendo. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #406 | El buscador de Ajustes y los sliders de Repartir mostraban un segundo recuadro gris. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #409 | En Reglas las cajas de los tres campos quedaban a distinta altura. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #410 | En un iPhone de 375 px la barra de la Semana se salía y el engranaje quedaba fuera. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #410 | Las hojas de Ajustes tenían una franja clara de borde duro al hacer scroll. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #413 | En modo edición el lápiz activo era un óvalo, los íconos quedaban pegados y el aviso ocupaba tres líneas. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #414 | El título «Ajustes» tapaba media ✕ y la hoja muchas veces no cerraba. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #415 | En iPhone tocar el buscador de Ajustes hacía saltar la hoja. | — | Es el salto de la hoja al abrirse el teclado del iPhone. |
| #416 | En Liquid Glass la lista de rutinas se leía a través de la hoja de edición. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #417 | El popup de un bloque se transparentaba sobre la semana y las filas de Ajustes eran vidrio sobre vidrio. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #417 | El engranaje faltaba en Silos y cambiaba de lugar según la pestaña. | — | Es la posición de un botón entre pestañas; jsdom no calcula medidas. |
| #417 | Los títulos de hojas y secciones quedaban desalineados y la barra de pestañas cambiaba de ancho en Semana. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #419 | Una dirección nueva del calendario desaparecía de la Bandeja sin preguntar al calcularse los minutos. | ✓ | `lugares.test.ts`: una dirección nueva se pregunta hasta que se responde, y olvidada no vuelve |
| #419 | «Olvidar» una dirección la hacía reaparecer porque seguía en el evento. | ✓ | `lugares.test.ts`: una dirección nueva se pregunta hasta que se responde, y olvidada no vuelve |
| #419 | En modo guardar lugar no se podía cancelar, olvidar ni eliminar. | — | Faltaban botones en un solo modo de una pantalla. |
| #419 | La misma dirección escrita distinto no se reconocía como el lugar guardado. | ✓ | `lugares.test.ts`: la misma dirección escrita de otra forma es el mismo lugar; otro número de puerta, no |
| #420 | El bloque «Cómo llegar» quedaba más adentro que el título. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #420 | «Editar rutina» y «No hace falta traslado» eran más chicos que los botones vecinos. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #420 | Cada fila «¿Cómo te fue?» mostraba el color dos veces. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #420 | Una rutina abierta desde la Bandeja aparecía arriba un instante antes de bajar. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #420 | En Ajustes las filas se veían detrás del título al hacer scroll. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #421 | El estudio semanal de materias de cuatrimestres viejos se seguía planificando para siempre. | ✓ | `lugares.test.ts`: el estudio semanal de una materia sin nada hace más de 4 semanas no se planifica |
| #424 | Un hábito colgado de una materia dejaba de planificarse si la materia pasaba a Anteriores y no figuraba en Rutinas. | ✓ | `lugares.test.ts`: un hábito que no es estudio semanal queda como rutina propia, aun al borrar su materia |
| #426 | Borrar una materia borraba también las rutinas que colgaban de ella. | ✓ | `lugares.test.ts`: un hábito que no es estudio semanal queda como rutina propia, aun al borrar su materia |
| #432 | En teléfono el campo «Veces» quedaba sin ancho y no se veía lo escrito. | — | Visual: medidas, colores o CSS; hace falta un navegador. |
| #433 | Una rutina aparecía en Ajustes › Materias. | ≈ | `lugares.test.ts`: una rutina nunca se ofrece como materia, se cargue la demo cuando se cargue |
| #434 | Cada bloque de rutina terminado sin marcar generaba otra sesión en la semana. | ✓ | `rutinas.test.ts`: «Entra N de M»: N son las sesiones de la semana que no se perdieron, hechas, pasadas o por venir, y nunca son más que las pedidas |
| #434 | El tope diario no contaba bloques ya terminados y el Gym se planificaba varias veces por día. | ✓ | `engine/src/properties.test.ts`: never plans a second session of a routine on a day that already had one |
| #434 | Vistos desde el lunes, los bloques planificados de la semana siguiente se leían como pasados sin responder. | ✓ | `rutinas.test.ts`: la semana próxima tiene todas sus sesiones, o dice cuánto falta, y el estudio no se las saca |
| #435 | El servidor importaba store.tsx y la función fallaba en Vercel. | — | CI, despliegue o configuración: no hay entradas que generar. |
| #441 | Dos recargas seguidas deshacían lo que había cambiado otro dispositivo. | ✓ | `guardado.test.ts`: al final la base y la pantalla tienen los dos cambios, y lo borrado afuera no traba nada |
| #441 | Guardar ajustes pisaba los cambios de otro dispositivo en campos que esta copia no había tocado. | ✓ | `guardado.test.ts`: conservan los dos cambios, en cualquier orden y aun cruzándose al escribir |
| #441 | El historial que llegaba durante un guardado se perdía o se reescribía. | ✓ | `guardado.test.ts`: quedan en pantalla y no se vuelven a escribir ni se borran |
| #441 | Dos copias replanificando a la vez dejaban dos bloques en la misma hora. | ✓ | `plan.test.ts`: los planes que hicieron dos dispositivos a la vez se juntan sin bloques encimados, y en los dos queda lo mismo |
| #441 | Un reacomodo rechazado igual se aplicaba: tras «Dejar como está» hoy ganaba bloques nuevos. | ✓ | `plan.test.ts`: después de «Dejar como está», hoy no gana bloques nuevos en todo el día |
| #441 | Quedaban eventos repetidos en el calendario «📚 Plan». | ✓ | `api/propiedades-sync.test.ts`: deja un solo Plan y un evento por bloque, poda solo lo que no existe y la segunda vez no escribe |
| #441 | Desconectar durante una sincronización dejaba datos huérfanos. | ✓ | `api/propiedades.test.ts`: en cualquier punto de una sincronización no deja nada de ese origen |
| #441 | Una evaluación recuperada no quedaba activa si su evento ya no estaba. | ✓ | `plan.test.ts`: una evaluación recuperada queda activa aunque su evento ya no esté |
| #441 | «Ese día, como un domingo» no se guardaba en la base. | ✓ | `guardado.test.ts`: de cualquier estado a cualquier otro, la base queda igual que la pantalla |
| #441 | decisiones40 fallaba según el día en que se corría. | — | CI, despliegue o configuración: no hay entradas que generar. |
