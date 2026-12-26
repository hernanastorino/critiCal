# critiCal — trabajo pendiente y cómo seguirlo

Este archivo es para que cualquier agente, sin más contexto que el repo, retome el trabajo.
La fuente de verdad del producto es [`SPEC.md`](SPEC.md) (sobre todo §14–§18); la operación, [`OPERATIONS.md`](OPERATIONS.md); los estados de cada cosa y sus invariantes, [`ESTADOS.md`](ESTADOS.md).
Mantené este archivo al día: al empezar, al abrir o mergear un PR, y antes de cortar.

**Que quede corto**: acá va solo lo pendiente, lo que está en curso y lo que está en validación. Un tema se **borra** de este archivo (no se pasa a «hecho») cuando cumple todo esto: PR con todos los checks en verde, mergeado a `main`, vuelta limpia del agente atacante y prueba en producción sin problemas. Lo que se hizo queda en la SPEC (✅) y en el historial de git.

## Estado actual (2026-12-09)

- `main` = #391, con el Deploy en verde. Sin PRs abiertos (salvo el de este archivo) y sin hijas vivas.
- #377: `bajas49` fallaba los lunes antes de las 07:00 (la demo todavía no tiene registros ni plan).
- #378: **nada antes de ahora se mueve en el plan** (`keepPast`, SPEC §5 «El pasado no se recalcula»). Causa encontrada: aceptar un «reacomodo» horas después ponía el plan de cuando se propuso. Excepción: los eventos de los calendarios externos. La vuelta 52.ª lo atacó y salió limpia (0 Altas, 0 Medias).
- #381: «Gym: esta semana entra 0 de 3» era correcto (en la Demo de pruebas del martes no queda lugar para Gym); solo se agregaron tests.
- #382: dev-deps con Vite 8.4; el segundo `vite preview` del e2e pasa `--bypass-lock`. Reemplazó a #379 (Dependabot no lo rehízo).
- #383: un 522 de Cloudflare delante de Supabase llegaba a Better Stack como HTML entero; ahora sale `html_response: <título>` y todo mensaje se corta a 300 caracteres.
- Dependabot #374 y #375 mergeados. El usuario verificó «Minutos en auto» y rotó el token de Better Stack.
- Bajas de la 52.ª arregladas: #385 («Eso ya pasó.» al arrastrar o mover con flechas a una hora pasada), #386 (la Demo de pruebas deja Gym también el jueves 17–20; en vitest alcanzaba, en la app real no) y #388 (Gym también el domingo 17–20: al abrir, los traslados de ómnibus le comían el hueco del jueves; test por el camino real y e2e con `page.clock`) y #387 (los bloques chicos de la Semana se pueden tocar a 375 px; el área táctil no invade al vecino, cálculo lineal).
- Vuelta 53 (2026-12-09, sobre #385–#388): 0 Altas, 0 Medias, 6 Bajas. Arregladas: #392 (Modo edición: comidas y bloques pasados o en curso, con flechas o arrastre, dicen «Eso ya pasó.»; soltar a hora pasada no salta; el choque contra lo en curso lo dice) y #391 (eventos libres en carril partido se pueden tocar; Silos avisa al guardar si vence antes de entrar). La Baja 5 queda anotada en §5.
- #390: las actividades archivadas pasan de Silos a Ajustes → Mi tiempo → «Archivadas (N)» (decisión del usuario, 2026-12-09). La casa se marca a mano, nunca por el nombre del lugar.
- Próximo: otra vuelta del atacante cuando se junten 2–3 PRs de producto.

- **Límites de uso**: al 90 % del límite de 5 h, dejar este archivo al día y cortar; al 90 % del semanal, frenar y avisar (se renueva a las 10:00 de Uruguay, UTC−3). En una sesión principal larga, antes de llenar el contexto (~60 %), dejar este archivo al día y abrir una sesión nueva.

## Trampas conocidas

- **Vercel Hobby: 100 deploys por 24 h móviles.** Cada push a un PR = 1 preview; cada merge a `main` = 2. Con 5+ hijas a la vez se llena enseguida: pushear poco, juntar arreglos, de a uno. Si se agota, relanzar el Deploy de `main` (`gh workflow run Deploy --ref main`) una vez por hora, no en loop. Si `preview` falla solo por cupo, el Deploy de `main` hace de preview.
- **Límite de la API de GitHub**: no consultar el CI con `gh` en bucle. Esperar con `sleep 600` y hacer una sola consulta, como mucho 4 veces.
- **Codacy no corre en local** (lo que marca queda comentado en el PR, ver `codacy.yml`); revisar a mano antes de cada push: nada de `x as HTMLElement` en tests; `.at(0)` + guard en vez de `[0]`; sin `?.`/`?? ""` innecesarios; sin `obj[variable]` con clave dinámica (Map o `.find`); sin `new RegExp` con datos; sin `() => {}` (usar `vi.fn()`); sin HTML dentro de `expect`; complejidad ≤ 10 por función; sin parámetros sin usar ni promesas sin manejar. Pasarlo también en el brief de cada hija.
  - Marca parámetros con nombre en tipos propios aunque empiecen con `_`: usar `Dispatch<T>`. Las firmas de método dan `unbound-method`.
  - Puede trabarse con un issue de un commit viejo que ya no existe: squash a una rama nueva y PR nuevo.
- **`package-lock.json`**: las hijas no lo commitean; rompe el preview de Vercel (el repo usa Bun).
- **Sin force push** (el clasificador lo bloquea): rama nueva desde `origin/main` + PR nuevo.
- **Sin `git stash`**: es compartido entre worktrees (una hija se llevó el de otra). Usar un commit WIP.
- **Worktrees**: nunca enlazar `node_modules` con un symlink entre worktrees (borrar uno borró código de otro). Cada worktree hace su instalación.
- **La Mac no tiene `bun`**: los chequeos con `npx` y el e2e con `npx vite build` + `vite preview` en un puerto propio (no 4173 ni 5190). El dev server: `node node_modules/vite/bin/vite.js apps/web --port <puerto> --strictPort`.
- **Merges en tanda**: git puede mergear sin conflicto dos PRs que declaran lo mismo y romper `main`. Tras varios merges seguidos, mirar el CI de `main` antes del siguiente.
- **Tests con fecha fija no alcanzan**: la demo en producción corre con la fecha real (`fechaReal.test.ts` prueba 5 fechas). No aceptar cambios que suban el tiempo del plan sin medir los tests de la demo con coverage.
- **Revisar Better Stack seguido**: un proveedor externo puede retirar su API (ORS, 24/11) y la app cae a estimaciones sin avisar.
- **Test flaky**: `dataSafety` doble toque → `gh run rerun --failed`, no pushear.
- Una hija no puede activar Auto-fix (lo bloquea el clasificador). Solo se abren hijas en un turno iniciado por un mensaje del usuario.

## Errores: Better Stack, no Sentry (desde el 2026-11-18)

Los errores van a **Better Stack Errors** (equipo `t637956`, aplicación «critiCal», id `2842817`), que acepta el SDK de Sentry: la variable sigue llamándose `VITE_SENTRY_DSN` y el código no cambió. Donde otros textos dicen «Sentry», leé Better Stack. El usuario guardó un token de lectura (Telemetry) en `~/.config/critical/betterstack-token`, solo en su Mac y nunca en el repo. Encabezado: `Authorization: Bearer $(cat ~/.config/critical/betterstack-token)`; no se imprime nunca. Aplicaciones: `GET https://errors.betterstack.com/api/v3/applications` (critiCal = 2842817). Errores: `GET https://errors.betterstack.com/api/v2/applications/2842817/errors?state=all&from=<ISO>&per_page=100`.

Vigilar: un error nuevo se clasifica (seguridad primero: sesión o tokens filtrados, RLS o permisos, XSS o CSP, datos de otro usuario; bug nuestro: se arregla con un PR y test; ruido ajeno: se resuelve con el motivo). Nunca aprobar entornos de producción, cambiar secretos de Vercel o Supabase, cargar credenciales ni tocar la barra de pestañas al arreglar un error. (Esto es solo para la vigilancia de errores: el rediseño Liquid Glass sí cambia la barra a flotante de vidrio, decidido por el usuario el 2026-12-15, SPEC §19.)

## Cómo correr todo en local

- `supabase start` y, para el seed de la cuenta de prueba, `supabase db reset` (borra la base local).
- `apps/web/.env.local` del worktree (ignorado por git), con las claves de `supabase status` y `VITE_FAKE_PROVIDERS=1` (ver `.env.example`; ahí están el email y la contraseña de la cuenta de prueba). Con `VITE_FAKE_PROVIDERS=1`, Google, iCloud, los mapas y Gemini responden datos inventados (`apps/web/api/_lib/fake-providers.ts`).
- Los E2E (CI, preview y Deploy) corren dentro de la imagen oficial de Playwright; ahí no hay `unzip` ni `gh`. El E2E contra staging va en `staging-e2e`.
- Vitest ignora `apps/web/.env.local` (`test.env` en `vite.config.ts`). El bash de macOS no tiene arrays asociativos. Auto-fix de PRs no está disponible en corridas programadas.

## 1. En curso

| Qué                                             | Estado                                                                                                                    | Qué falta                                                           |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Ciclo del agente atacante sobre `main`          | 54.ª (2026-12-09): Media y Bajas arregladas en #395 y #396                                                                | Otra vuelta cuando se junten 2–3 PRs (§5).                          |
| Máquinas de estado ([`ESTADOS.md`](ESTADOS.md)) | 2026-12-25: diez fallas arregladas (#437 a #440), con una migración (`as_weekday`)                                        | Mergear el PR y probar en producción con dos dispositivos a la vez. |
| Rediseño Liquid Glass (SPEC §19)                | 2026-12-15: apariencia completa detrás del interruptor de Ajustes › Apariencia (`glass.css`, `ui.ts`), arranca en Clásica | Probarla en producción en el iPhone y pulir lo que se vea raro.     |

Si en esta tabla hay un PR con checks corriendo, esperá y seguilo; no empieces otro tema.

### 1.1 Preguntas abiertas

Nada abierto. El usuario decidió el 2026-12-15 lo del rediseño Liquid Glass: barra de pestañas flotante, paleta de la maqueta y modo oscuro con vidrio (SPEC §19). Lo único que queda por preguntar ahí son textos o flujos nuevos de la maqueta, uno por uno.

(El usuario aprobó los textos de los avisos como están, 2026-11-28.)

## 5. Pendientes (en este orden)

- **Rediseño Liquid Glass** (SPEC §19): hecho detrás del interruptor de Ajustes › Apariencia. Lo que se vea raro con el vidrio se pule en PRs chicos sobre `apps/web/src/glass.css`; la apariencia clásica no se toca.

0. **Visto en producción después de #396 (2026-12-09 18:25, Demo de pruebas)**: archivar Gym mientras «Gym, mié 17:00 a 18:30» está en curso y después recuperarlo deja todo el plan igual menos ese bloque, que no vuelve. Lo pasado no vuelve por `keepPast`, pero el archivado se lo llevó entero, incluida la parte ya pasada. Además, el botón de deshacer del encabezado dice «Deshacer: guardar Gym» para un archivado. Ver en la próxima vuelta.
1. **Baja 5 de la 53.ª (solo anotada)**: deshacer un «Reacomodar» aceptado horas después deja el bloque en curso con otro nivel («justo de tiempo» → «crítico»); no cambia horas y probablemente sea el nivel correcto con el evento puesto.

No probado en la 52.ª (para la próxima vuelta): un «reacomodo» real (no apareció en la demo; lo cubre `nadaAntesDeAhora.test.ts`), un cambio de un evento externo en el pasado, `keepPast` en el servidor, toque real con el dedo, cruce de medianoche con la app abierta.

## 6. En validación

Probado en producción por Claude (2026-11-28, Playwright WebKit 375×812 con toque, <https://critical-cal.vercel.app/?demo=pruebas>, consola sin errores), pendiente de que cumplan los criterios de arriba:

- #360: las opciones de «No llegás a todo» prometen lo que cumplen (elegir «No hacer» deja solo «Llegás a los mínimos, no a todo»); ninguna dice «menos ,».
- #361 y #365: un borrador de lugar sigue después de recargar (`critical.drafts:demo`, la hoja vuelve abierta con el nombre). Lo de la base (revertir todo, «ya no existe») no se ve en la demo.
- #364: la demo carga en ~1,5 s, sin trabarse.
- #366: al abrir una hoja el foco queda en la hoja; «Anotaste 3h. Marcá las partes que terminaste…» al guardar avance sin partes; con 3 rutinas nuevas sale «Una rutina nueva le saca tiempo»; el service worker queda activo.
- #362 y #363 son de tests y de base: no hay nada que ver en la demo.
- #368: Descargar el respaldo y volverlo a cargar, en la Demo de pruebas y en la demo normal, carga sin error («Importé 8 tareas y 14 eventos» / «Importé 4 tareas y 9 eventos»). Con `"color":"red"` en una materia carga y avisa «Quedó afuera: colores de materias que no eran válidos (1)». El archivo se llama `critical-respaldo-2026-11-28.json` (fecha de Montevideo, a las 23:42 locales, ya 29/11 en UTC). Consola sin errores. No probado: reversión rechazada y topes (cubiertos por tests en CI).
- Better Stack: revisado el 2026-12-08 (ver «Estado actual»).
- #382 y #383 (2026-12-08, producción): la app carga sin errores en la consola. #381 es solo de tests.
- #385 y #387 (2026-12-08 21:25, producción, 375×812, Demo de pruebas recién cargada): tocar «Parcial Cálculo II, mar 16:30» (30 min, 11 px de alto) abre ese bloque; en Modo edición, flecha abajo sobre ese bloque ya pasado muestra «Eso ya pasó.». Consola sin errores.
- #388 (2026-12-08 22:44, producción, 375×812, Demo de pruebas recién cargada): «Gym: esta semana entra 1 de 3» y «Gym, dom 17:00 a 18:30» en la Semana. Consola sin errores.
- #390, #391 y #392 (2026-12-09 13:48, producción, 375×812, Demo de pruebas recién cargada): Ajustes → «Archivadas, 0» abre «No archivaste ninguna actividad…»; el centro de «Escuchar podcast, mié 18:00» abre ese evento; en Modo edición, flecha abajo en el Desayuno de hoy dice «Eso ya pasó.». Consola sin errores.
- #395 y #396 (2026-12-09 18:25, producción, 375×812, Demo de pruebas recién cargada): Ajustes → Rutinas → Gym → Editar → Archivar y después Ajustes → Archivadas → «Recuperar Gym» dejan los 70 bloques iguales, menos el Gym que estaba en curso (ver §5.0). Consola sin errores.
- #378 (2026-12-08, en producción, 375×812, Demo de pruebas, martes 16:19): «No hecho» en Informe Lab Física de las 14:00 desde la Bandeja; los bloques del lunes y del martes hasta ahora quedan idénticos y nada nuevo aparece antes de ahora. Consola sin errores.
