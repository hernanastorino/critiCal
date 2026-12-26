# critiCal — máquinas de estado

Qué estados tiene cada cosa, qué los cambia y qué no puede pasar nunca. La fuente de verdad del producto es [`SPEC.md`](SPEC.md); esto describe cómo lo cumple el código.

- **Explícita**: el estado está escrito en un campo (`status`, `origin`…). **Implícita**: sale de combinar campos, ids o el reloj.
- Cada invariante tiene un código (`T1`, `P1`…) que usan las pruebas y los issues. **Si cambiás una transición, cambiá su tabla en el mismo PR.**
- Reglas generales con entradas al azar: [`PROPIEDADES.md`](PROPIEDADES.md).
- Las pruebas de las invariantes: `maquinasDeEstado.test.ts`, que incluye secuencias al azar, y `connectedCarreras.test.tsx`, más las de `apps/web/api`.

## 1. Fallas encontradas y arregladas (2026-12-25)

Ordenadas por impacto. Todas se reprodujeron con una prueba que falla sin el arreglo.

| Código | Impacto | Estado o transición inválida                                                                                   | Cómo se llegaba                                                           | Arreglo                                                                                                  | Issue |
| ------ | ------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ----- |
| C1     | Alto    | La copia del dispositivo es más vieja que su base: lo de otro dispositivo parece un cambio propio y se deshace | Dos recargas seguidas (al abrir, cada 5 min, volver a la app)             | `reloadOnce` actualiza la copia y la base juntas                                                         | #437  |
| S1     | Alto    | Fijados, lugares, preferencias o decisiones de otro dispositivo desaparecen                                    | Guardar cualquier cosa con una copia vieja: `settings` se escribía entera | `settingsRow.ts`: escribe solo lo que esta copia cambió, sobre lo que hay, y reintenta si la fila cambió | #437  |
| P1     | Alto    | Dos bloques de hoy en la misma hora, para siempre                                                              | Dos escritores replanifican a la vez sobre la misma base                  | `refreshPlan` deja uno (el que empieza primero) y planifica el otro de nuevo                             | #438  |
| P3     | Alto    | Hoy cambia después de un «no»                                                                                  | «Dejar como está» y el refresco del minuto siguiente                      | El rechazo deja hoy quieto hasta que termina el día                                                      | #438  |
| C2     | Medio   | Historial reescrito en la base, o que desaparece de la pantalla                                                | Una semana llega durante un guardado o una sincronización                 | La copia nueva suma las semanas que llegaron mientras tanto (`withArrived`)                              | #437  |
| G2     | Medio   | Eventos y calendarios de una cuenta ya desconectada                                                            | Desconectar con una sincronización en curso                               | Al terminar se mira de nuevo la conexión (`forgetIfDisconnected`)                                        | #439  |
| G1     | Medio   | Dos eventos de Google para un mismo bloque                                                                     | La sincronización de la app y la del servidor a la vez                    | `diffPlan` deja el de menor id y borra los demás                                                         | #439  |
| T1     | Medio   | «Recuperada» pero archivada, o activa con fecha de fin                                                         | «Recuperar» una evaluación sin evento o una rutina terminada              | `unarchive` saca la fecha de fin; la importación respeta lo recuperado a mano                            | #440  |
| D1     | Medio   | «Ese día, como un domingo» se pierde al recargar                                                               | El asistente o un respaldo lo ponen, y la base no lo guardaba             | Columna `day_overrides.as_weekday`                                                                       | #440  |
| C3     | Bajo    | «Guardado» con un cambio sin escribir                                                                          | Editar mientras se revierte un cambio rechazado                           | `flush` sigue hasta que no queda diferencia                                                              | #437  |

Lo que se sabe y no se arregló está en el [punto 7](#7-riesgos-conocidos).

## 2. Actividades

### 2.1 Tarea (`AppTask`) — explícita, con partes implícitas

`status` es explícito. Lo demás se combina: `isRunning` dice si se planifica.

| Estado                       | Campos                                  | ¿Se planifica?                   |
| ---------------------------- | --------------------------------------- | -------------------------------- |
| Por revisar                  | `active` + `needsReview`                | No                               |
| En marcha                    | `active`, sin nada de lo de abajo       | Sí                               |
| Salteada                     | `active` + `skipUntil` futuro           | No, hasta esa fecha              |
| Pausada                      | `active` + `paused`                     | No                               |
| Hecha                        | `done`                                  | No                               |
| Archivada a mano             | `dropped`                               | No                               |
| Terminada (rutina)           | `dropped` + `endedAt`                   | No                               |
| Archivada por la importación | `dropped` + `autoDroppedAt` = `endedAt` | No; vuelve sola con su evento    |
| Recuperada sin evento        | `active` + `autoDroppedAt`              | Sí; la importación no la archiva |

| Desde                           | Evento                                                                   | Hacia                                                  |
| ------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------ |
| —                               | Importar una evaluación nueva                                            | Por revisar                                            |
| —                               | `saveTask`, `saveRoutine`, `weeklyStudy`                                 | En marcha                                              |
| Por revisar                     | `review` sí / no                                                         | En marcha / Archivada a mano                           |
| En marcha                       | `recurrence: skipWeek` / `pause`                                         | Salteada / Pausada                                     |
| Salteada, Pausada               | `recurrence: resume`                                                     | En marcha                                              |
| Salteada                        | Pasa la fecha                                                            | En marcha                                              |
| `active`                        | `recurrence: endFromToday`                                               | Terminada                                              |
| `active`                        | `saveTask` con `dropped`, u opción de la Bandeja                         | Archivada a mano                                       |
| `active` con evento             | El evento se va o deja de ser evaluación (y la fecha no pasó, si se fue) | Archivada por la importación                           |
| Archivada por la importación    | El evento vuelve a ser evaluación                                        | En marcha                                              |
| Archivada por la importación    | `unarchive`                                                              | Recuperada sin evento                                  |
| Recuperada sin evento           | El evento vuelve a ser evaluación                                        | En marcha (vuelve a seguir al calendario)              |
| Archivada a mano, Terminada     | `unarchive`                                                              | En marcha (o Hecha, si lo estaba)                      |
| Rutina archivada por una opción | `routinesBack`                                                           | Salteada hasta el fin de esa semana, después En marcha |
| Cualquiera                      | `recurrence: deleteAll`, borrar su materia                               | Borrada, con sus registros y bloques                   |

Invariantes:

- **T1**: `active` ⇒ sin `endedAt`.
- **T2**: el id de una tarea importada sale de su evento, así que dos importaciones a la vez crean la misma fila.
- **T3**: una tarea archivada por la importación y tocada después no vuelve sola.

### 2.2 Parte (`Unit`) — implícita

| Estado                | Campos                               |
| --------------------- | ------------------------------------ |
| Pendiente             | sin `doneAt`                         |
| Hecha a mano          | `doneAt` + `doneByHand: true`        |
| Hecha por un registro | `doneAt` + `doneByHand: false`       |
| Afuera                | `skipped` (se suma a los anteriores) |

| Desde                 | Evento                                    | Hacia                 |
| --------------------- | ----------------------------------------- | --------------------- |
| Pendiente             | Marcarla                                  | Hecha a mano          |
| Pendiente             | Un registro vigente la declara            | Hecha por un registro |
| Hecha por un registro | Ese registro se corrige o se retira       | Pendiente             |
| Hecha (cualquiera)    | `logProgress` con `reopenUnitIds`         | Pendiente             |
| Cualquiera            | Opción que la saca / deshacer la decisión | Afuera / como estaba  |

- **U1**: lo hecho por un registro se deduce siempre de los registros vigentes (`settleUnits`); lo hecho a mano no se toca.

### 2.3 Registro de un bloque (`CheckIn`) — explícita, solo crece

El estado de un bloque es su **último** registro. Corregir o deshacer agrega otro; nunca se edita ni se borra (la base no lo permite).

| Estado vigente          | Evento                           | Queda                                |
| ----------------------- | -------------------------------- | ------------------------------------ |
| Sin registro            | Responder ✓ / ✗ / parcial        | `done` / `missed` / `partial`        |
| Con registro            | Responder de nuevo               | El nuevo                             |
| Con una sola respuesta  | Deshacer                         | `retired` (cuenta como sin registro) |
| Con más de una          | Deshacer                         | Copia de la anterior, `origin: undo` |
| Sin registro, terminado | Decir que te despertaste después | `missed`, `origin: slept`            |
| `slept`                 | Decir que te despertaste antes   | `retired`                            |
| `slept`                 | Responder                        | Sin cambio: no se corrige            |

Una copia vale por la respuesta que repite (`checkInLog.ts`): deshacer otra vez deshace esa, y las fechas (cuándo se hizo una parte, cuándo se usó una materia) son las de la respuesta, no las de la copia.

- **R1**: todo registro es de una tarea que existe (deshacer la creación de una tarea se lleva los suyos).
- **R2**: repetir un guardado no duplica un registro: el id lo pone la app y la base ignora los que ya están.

### 2.4 Día (`DayOverride`)

| Estado       | Evento                      | Hacia                                   |
| ------------ | --------------------------- | --------------------------------------- |
| Como siempre | `override`                  | Ajustado: `wake`, `bed` y/o `asWeekday` |
| Ajustado     | Otro `override` de la fecha | Reemplazado entero                      |

- **D1**: lo que se guarda de un día vuelve igual de la base.

## 3. Plan

### 3.1 Bloque (`PlanBlock`) — implícita

Sale del reloj, del prefijo del id (`pin:`) y de los registros.

| Estado        | Condición                                             |
| ------------- | ----------------------------------------------------- |
| Planificado   | `start > now`, id `tarea@inicio`                      |
| Fijado        | `start > now`, id `pin:tarea@inicio` y está en `pins` |
| En curso      | `start ≤ now < end`                                   |
| Por confirmar | `end ≤ now`, sin registro vigente                     |
| Respondido    | `end ≤ now`, con registro vigente                     |

| Desde                             | Evento                                              | Hacia                                |
| --------------------------------- | --------------------------------------------------- | ------------------------------------ |
| Planificado                       | `pin`, `pinAll`                                     | Fijado                               |
| Fijado                            | `unpin`, `unpinAll`, u otro fijado encima           | Planificado, donde quepa             |
| Planificado de hoy                | Un evento, traslado, comida o día reservado lo pisa | Sigue, con una propuesta (3.2)       |
| Planificado de mañana en adelante | Cualquier cambio                                    | Se planifica de nuevo, sin preguntar |
| Planificado, Fijado               | Llega su hora                                       | En curso                             |
| En curso                          | Termina                                             | Por confirmar                        |
| En curso                          | Su tarea deja de estar en marcha                    | Sigue hasta terminar                 |
| En curso                          | Un fijado le cae encima                             | Sigue: se ven los dos                |
| Planificado, Fijado               | Su tarea deja de estar en marcha                    | Sale del plan                        |

- **P1**: dos bloques que faltan no ocupan la misma hora. Si la base trae los de dos planes, queda el que ya empezó, después el que empieza antes, después el de menor id: todos los dispositivos eligen el mismo.
- **P2**: ningún bloque futuro es de una tarea archivada, hecha o pausada. Un `pin` de una tarea archivada queda dormido en `pins`, por si se recupera, y no se ve.
- **P5**: nada anterior a ahora se crea, se mueve ni se borra (`keepPast`), salvo que se borre su tarea. Deshacer ese borrado devuelve los que ya habían empezado al borrarla (si nada ocupó esa hora); deshacer la creación de una tarea se lleva los suyos.
- **P6**: replanificar con los mismos datos y la misma hora da lo mismo. Vale después de cualquier acción: lo que deja ya está replanificado (también aceptar o rechazar una propuesta, recuperar y cambiar Mi semana).

### 3.2 Propuesta — implícita, por el prefijo del id

| Estado     | Id                          | Qué es                             |
| ---------- | --------------------------- | ---------------------------------- |
| Reacomodo  | `conflict@hora`             | Algo pisa un bloque de hoy         |
| Plan B     | `tentative@evento`          | Se cayó un evento tentativo de hoy |
| Hoy quieto | `tentativeHoldUntil` futuro | Se dijo que no                     |

| Desde      | Evento                                | Hacia                                                    |
| ---------- | ------------------------------------- | -------------------------------------------------------- |
| —          | `refresh` encuentra un choque hoy     | Reacomodo                                                |
| Reacomodo  | Otro `refresh`                        | Uno nuevo, o ninguno si ya no choca: hay uno como máximo |
| —          | Desaparece un tentativo de hoy        | Plan B                                                   |
| Plan B     | Otro `refresh`                        | El mismo, con el plan al día                             |
| Plan B     | Termina el día                        | Vence                                                    |
| Cualquiera | `acceptProposal`                      | Se aplica su plan (sin tocar el pasado)                  |
| Cualquiera | `rejectProposal`                      | Hoy quieto; salen los bloques pisados                    |
| Hoy quieto | Termina el día, o «Reacomodar semana» | Normal                                                   |

- **P3**: hoy no gana bloques sin un sí. Mientras espera un Plan B, o con hoy quieto, el refresco solo conserva los de hoy.
- **P4**: los bloques que nombra una propuesta están en el plan.

### 3.3 Decisiones y «Deshacer»

| Máquina                   | Desde         | Evento                                   | Hacia                                                                         |
| ------------------------- | ------------- | ---------------------------------------- | ----------------------------------------------------------------------------- |
| Decisión (`applied`)      | —             | `applyOption`                            | Aplicada, con lo de antes                                                     |
| Decisión                  | Aplicada      | `undoDecision`                           | Se devuelve solo lo que ella cambió; el mismo día, también los bloques de hoy |
| Decisión                  | Aplicada      | La persona cambia el estado de esa tarea | Olvida esa tarea                                                              |
| Historial (`planHistory`) | —             | Una acción que se puede deshacer         | Una versión más (hasta 20)                                                    |
| Historial                 | Cualquiera    | Una acción que no cambia nada            | Igual                                                                         |
| Historial                 | Con versiones | `undoPlan`                               | Una menos; vuelve lo que no se cambió después                                 |
| Historial                 | Con versiones | `undoDecision`, `restoreActivity`        | Sale su versión, como con `undoPlan`                                          |
| Historial                 | Cualquiera    | Cerrar sesión (`forgetHistory`)          | Vacío                                                                         |

### 3.4 Evento movido, comidas

| Máquina          | Desde            | Evento                                                                                    | Hacia                                  |
| ---------------- | ---------------- | ----------------------------------------------------------------------------------------- | -------------------------------------- |
| Evento movido    | En su hora       | `moveEvent`, opción de la Bandeja                                                         | Movido: el plan usa la hora nueva      |
| Evento movido    | Movido           | `unmoveEvent`; el calendario ya lo muestra en otra hora o lo borró; pasaron las dos horas | En su hora                             |
| Comida de un día | Automática       | `mealChoice` con hora / `skip`                                                            | Fijada / Salteada                      |
| Comida de un día | Fijada, Salteada | `mealChoice` sin nada                                                                     | Automática                             |
| Comida de un día | Cualquiera       | Termina el día                                                                            | Congelada en `mealRuns`: no cambia más |

### 3.5 Traslado a una dirección (`Spot`)

| Estado         | Campos                          |
| -------------- | ------------------------------- |
| Sin buscar     | No hay `Spot`                   |
| Calculado      | `minutes`                       |
| Escrito a mano | `minutes` + `manual`            |
| No encontrado  | `failed`, con o sin `suggested` |
| Sin traslado   | Su texto está en `noTravel`     |

| Desde                    | Evento                                                  | Hacia                        |
| ------------------------ | ------------------------------------------------------- | ---------------------------- |
| Sin buscar               | El servidor la encuentra                                | Calculado                    |
| Sin buscar               | No la encuentra, o 3 intentos fallidos (uno por minuto) | No encontrado                |
| No encontrado, Calculado | `spotMinutes`                                           | Escrito a mano               |
| Cualquiera               | `forgetSpot`                                            | Sin buscar                   |
| Cualquiera               | `saveSpot`                                              | Pasa a ser un lugar guardado |
| Cualquiera               | `locate` sin lugar / `countTravel`                      | Sin traslado / Sin buscar    |

- **L1**: un cálculo nunca reemplaza lo escrito a mano, tampoco el que llega de otro dispositivo.
- **L2**: una respuesta calculada para una casa que ya cambió se descarta.

## 4. Copia del dispositivo (`Connected.tsx`)

Hay tres copias: lo que se ve, `latest` (lo último que se vio) y `stored` (la **base**: lo que la base de datos tiene, hasta donde sabe este dispositivo). Lo que falta guardar es la diferencia entre las dos últimas.

### 4.1 Guardado

| Estado                 | Condición                                                  |
| ---------------------- | ---------------------------------------------------------- |
| Sin base               | `stored` vacío (copia dañada): no se borra nada, se mezcla |
| Al día                 | Sin diferencia                                             |
| Guardando              | `flushing`: uno a la vez                                   |
| Pendiente sin conexión | `pending` + `offline`                                      |
| Rechazado              | La base no acepta un dato                                  |
| Trabado                | Tampoco aceptó la reversión                                |
| Sin acceso             | `lostAccess`                                               |

| Desde                  | Evento                                       | Hacia                                                      |
| ---------------------- | -------------------------------------------- | ---------------------------------------------------------- |
| Al día                 | Un cambio                                    | Guardando                                                  |
| Guardando              | Otro cambio                                  | Guardando: se escribe en la misma vuelta                   |
| Guardando              | Terminó y no hay diferencia                  | Al día                                                     |
| Guardando              | Falla la red                                 | Pendiente sin conexión                                     |
| Pendiente sin conexión | Vuelve la red, o cada tanto                  | Guardando                                                  |
| Guardando              | Otro dispositivo borró la tarea o la materia | Se saca acá también; reintenta una vez                     |
| Guardando              | Rechazo permanente                           | Rechazado: guarda lo demás, vuelve atrás esa tarea y relee |
| Rechazado              | Hubo un cambio mientras releía               | Guardando, y relee después                                 |
| Rechazado              | Falla la reversión                           | Trabado                                                    |
| Guardando              | 401, 403 o `42501`                           | Sin acceso                                                 |

### 4.2 Recarga

| Desde    | Evento                                                      | Hacia                                               |
| -------- | ----------------------------------------------------------- | --------------------------------------------------- |
| Quieta   | Abrir con copia, cada 5 min, volver a la app, «Sincronizar» | En cola: de a una                                   |
| En cola  | Le toca                                                     | Guarda primero; si queda algo sin guardar, no sigue |
| Cargando | Sin cambios locales mientras tanto                          | Copia y base pasan a ser lo nuevo                   |
| Cargando | Hubo un cambio local                                        | Se descarta; lo trae la próxima                     |

### 4.3 Historial por semanas (`LoadQueue`)

| Desde      | Evento                                        | Hacia                                                 |
| ---------- | --------------------------------------------- | ----------------------------------------------------- |
| En espera  | Hay lugar (dos a la vez)                      | Cargando                                              |
| Cargando   | Llega                                         | Cargada                                               |
| Cargando   | Falla                                         | En pausa (1 s, 2 s, 4 s…); al quinto intento, Fallida |
| En pausa   | Pasa el tiempo, o la persona mira esa semana  | En espera                                             |
| Fallida    | Vuelve la red, o la persona mira esa semana   | En espera                                             |
| Cualquiera | Llega una copia entera, o se cierra la sesión | Cancelada                                             |

Invariantes:

- **C1**: cuando la base cambia por una recarga, la copia cambia con ella.
- **C2**: el historial que llega entra en las dos copias: ni se escribe de vuelta ni se pierde.
- **C3**: «guardado» quiere decir que no queda diferencia.
- **C4**: una copia incompleta no se guarda en el dispositivo.
- **S1**: en la fila de `settings`, cada escritor cambia solo lo que tocó. Las listas se mezclan por elemento; si los dos tocaron lo mismo, queda lo último. La escritura vale solo si nadie cambió la fila desde que se leyó.

### 4.4 Borradores y versión nueva

| Máquina                   | Desde     | Evento                                                        | Hacia                             |
| ------------------------- | --------- | ------------------------------------------------------------- | --------------------------------- |
| Borrador de un formulario | —         | Escribir                                                      | Guardado en el dispositivo        |
| Borrador                  | Guardado  | Guardar, descartar o cerrar sesión                            | Borrado                           |
| Guardar un formulario     | Quieto    | Guardar algo que ya existe, o un borrador recuperado          | Releyendo (hasta 3 s)             |
| Guardar un formulario     | Releyendo | Llega, falla o pasan 3 s                                      | Se guarda; si ya no existe, avisa |
| Versión nueva             | Instalada | Nadie escribe, no hay guardados ni motivos de espera (`hold`) | Recarga                           |
| Versión nueva             | Instalada | Hay algo de eso                                               | Espera y vuelve a mirar           |

## 5. Servidor

### 5.1 Turno de sincronización (`private.sync_state`)

| Estado          | Campos                          |
| --------------- | ------------------------------- |
| Libre           | `running_until` vacío o vencido |
| Corriendo       | `running_until` futuro (5 min)  |
| Con otra pedida | `pending`                       |

| Desde     | Evento                                           | Hacia                      |
| --------- | ------------------------------------------------ | -------------------------- |
| Libre     | `claim_sync`, con otra pedida o pasado el mínimo | Corriendo                  |
| Libre     | `claim_sync` antes del mínimo                    | Libre, con otra pedida     |
| Corriendo | `claim_sync`                                     | Corriendo, con otra pedida |
| Corriendo | `finish_sync`, o 5 min                           | Libre                      |

Lo usan el cron, el webhook y el asistente. **La sincronización de la app no**: tiene que responder enseguida. Por eso lo que hacen las dos tiene que poder repetirse (G1).

### 5.2 Conexión con Google o iCloud

| Desde         | Evento                                        | Hacia                                                 |
| ------------- | --------------------------------------------- | ----------------------------------------------------- |
| Sin conectar  | Entrar con Google, o contraseña de app válida | Conectada                                             |
| Conectada     | Sincronizar                                   | Conectada, con lo importado al día                    |
| Conectada     | El proveedor falla                            | Conectada, con error; lo guardado queda               |
| Conectada     | Desconectar, «Revocar todo»                   | Sin conectar: primero la clave, después los datos     |
| Sincronizando | Se desconecta mientras tanto                  | Sin conectar: la sincronización borra lo que escribió |

- **G2**: sin conexión no hay eventos ni calendarios de esa fuente. Vale en cualquier orden: o la sincronización ve que la clave no está, o el borrado viene después de lo que escribió.

### 5.3 Canal de avisos y calendario «📚 Plan»

| Máquina          | Desde              | Evento                              | Hacia                         |
| ---------------- | ------------------ | ----------------------------------- | ----------------------------- |
| Canal de Google  | —                  | Sincronizar un calendario sin canal | Abierto (hasta una semana)    |
| Canal            | Abierto            | Le queda menos de un día            | Se abre otro y se cierra este |
| Canal            | Abierto            | El calendario no se importa más     | Cerrado                       |
| Bloque en «Plan» | Sin evento         | `mirrorPlan`                        | Con evento                    |
| Bloque en «Plan» | Con evento         | Cambia / sale del plan              | Actualizado / borrado         |
| Bloque en «Plan» | Con varios eventos | `mirrorPlan`                        | Queda el de menor id          |

- **G1**: después de una sincronización, un evento por bloque.

### 5.4 Notificaciones, cuenta y claves

| Máquina             | Desde                 | Evento                           | Hacia                                |
| ------------------- | --------------------- | -------------------------------- | ------------------------------------ |
| Notificación        | Por mandar            | `claim_push` (una vez por clave) | Tomada y mandada                     |
| Notificación        | Tomada                | Otra corrida                     | No se repite                         |
| Cuenta              | Sin invitación        | Se la invita                     | Con acceso                           |
| Cuenta              | Con acceso            | Se le saca la invitación         | Sin acceso; no se sincroniza más     |
| Cuenta              | Con acceso            | Borrarla (la dueña no puede)     | Sin datos ni claves                  |
| Clave del asistente | Sin clave / con clave | `create`                         | Una nueva; la anterior deja de valer |
| Clave del asistente | Con clave             | `revoke`, «Revocar todo»         | Sin clave                            |

## 6. Escritores a la vez

| Dato                            | Escriben                          | Qué pasa si coinciden                                                        |
| ------------------------------- | --------------------------------- | ---------------------------------------------------------------------------- |
| `settings`                      | Dispositivos, asistente, servidor | Se mezcla por clave y por elemento (S1)                                      |
| `tasks`, `activities`, `places` | Dispositivos, asistente, servidor | Cada uno escribe solo las filas que cambió; en la misma fila queda la última |
| `plan_blocks`                   | Todos                             | Se juntan los dos planes; el refresco siguiente los separa (P1)              |
| `check_ins`                     | Todos                             | Se suman; vale el más nuevo de cada bloque                                   |
| `calendar_events`               | Las sincronizaciones              | Misma clave, misma fila                                                      |
| Eventos de «Plan» en Google     | Las sincronizaciones              | Pueden repetirse hasta la próxima (G1)                                       |

## 7. Riesgos conocidos

Se vieron leyendo el código. No se reprodujeron, o son una decisión.

- **La misma tarea editada en dos dispositivos**: queda entera la última que se guardó, aunque hayan cambiado campos distintos. Con un dispositivo sin conexión, «la última» puede ser un cambio de hace días.
- **Un turno vencido**: si una sincronización tarda más de 5 minutos, empieza otra, y al terminar la primera libera el turno de la segunda. Las dos se pueden repetir sin daño.
- **Una notificación se manda como mucho una vez**: se marca antes de mandarla. Si el envío falla, no se reintenta.
- **Un evento movido más allá de los 28 días** que trae Google se ve como borrado: su evaluación se archiva y vuelve cuando el evento entra en la ventana.
- **Una semana del historial pedida antes de un borrado** y recibida después puede mostrar un bloque borrado hasta la próxima carga entera.
