# critiCal — trabajo pendiente y cómo seguirlo

Este archivo es para que cualquier agente, sin más contexto que el repo, retome el trabajo.
La fuente de verdad del producto es [`SPEC.md`](SPEC.md) (sobre todo §14–§18); la operación, [`OPERATIONS.md`](OPERATIONS.md).
Mantené este archivo al día: al empezar, al abrir o mergear un PR, y antes de cortar.

**Que quede corto**: acá va solo lo pendiente, lo que está en curso y lo que está en validación. Un tema se **borra** de este archivo (no se pasa a «hecho») cuando cumple todo esto: PR con todos los checks en verde, mergeado a `main`, vuelta limpia del agente atacante y prueba en producción sin problemas. Lo que se hizo queda en la SPEC (✅) y en el historial de git.

## Estado actual (2026-11-28)

- `main` = #358 + el PR de este archivo. Sin PRs abiertos (salvo ese), sin hijas vivas.
- Ciclo del atacante: las vueltas 48.ª y 49.ª salieron limpias (sin Altas ni Medias), dos seguidas.
- Todo lo mergeado hasta #358 está probado en producción por Claude. El usuario lo validó con su iPhone y su cuenta real: Primeros pasos con cuenta nueva, Respaldo de una cuenta a otra y teclado de horas (2026-11-28); zoom bloqueado, importar respaldo sin duplicar y script del widget (2026-11-25). No hay nada en validación (§6).
- Próximo: lo de §5, en ese orden. Después, otra vuelta del atacante cuando se junten 2–3 PRs.

## Retomar desde otra cuenta o sin memoria

Una cuenta nueva de Claude no ve la memoria local ni las sesiones de la anterior. Todo lo necesario está en el repo.

1. **Leé en este orden**: este archivo → `SPEC.md` §14–§18 → `OPERATIONS.md`.
2. **Mirá el estado real**: `gh pr list --state open`, `gh run list --branch main --limit 5` y Better Stack («Errores», abajo). Un error nuevo, sobre todo de seguridad, se arregla con un PR sin esperar a que lo pidan.
3. **Terminá lo que está en curso** (§1) antes de empezar algo nuevo. Un PR de otra sesión se continúa con `gh pr checkout <n>` en un worktree propio, mirando lo que marcó Codacy.
4. Las dudas de producto que la SPEC no resuelve van al usuario, todas juntas y con capturas (ver «Cómo trabajar»).

## Cómo trabajar (decidido por el usuario)

- **Idioma y tono**: español rioplatense («vos»). Respuestas cortas, estilo «decí menos»: primero la respuesta, frases de hasta unas 20 palabras, voz activa. Nunca omitir «no», «nunca» ni «solo». En alertas de seguridad o si el usuario está confundido, frases completas.
- **Preguntar antes de tocar código**: todas las dudas juntas al principio. Decisiones de producto que la SPEC no resuelve son preguntas, no supuestos. Toda pregunta lleva capturas de la Demo de pruebas a 375×812 y, si hay opciones, las dos lado a lado. Sin el usuario (de noche): anotarlas en §1.1 y seguir con lo que no dependa de ellas.
- **Todo pedido nuevo se anota primero en la SPEC.** Las decisiones del usuario van en la SPEC §18, con fecha.
- **Un PR por tema**, rama `claude/<tema>`, worktree propio (`git worktree add .claude/worktrees/<tema> -b claude/<tema> origin/main`). Auto-fix prendido en cada PR.
- **Tareas separadas → sesiones hijas** (Sonnet 5.5, esfuerzo medio, permisos Auto, en su worktree), con un brief autosuficiente: qué, sección de la SPEC, plan, criterios de aceptación y estas reglas. Las hijas no tocan este archivo ni `package-lock.json`. La sesión principal revisa, mergea de a uno y mantiene este archivo. El límite de uso es compartido: 2–3 hijas a la vez como mucho.
- **Validar antes de mergear** (cada merge a `main` despliega a staging y, si el E2E pasa, a producción):
  1. `npx biome check .`, `npx tsc -b`, `npx vitest run` (con coverage en CI: 80 %).
  2. Probar en el simulador de iPhone o, si no está, en WebKit 375×812: modo demo y, cuando aplique, la cuenta de prueba local (§5).
  3. **Agente atacante**: no bloquea el merge. Corre en segundo plano (subagente sin contexto técnico, solo la URL) contra `main` **en local**, una vez cada 2–3 PRs mergeados; **nunca** contra producción ni la preview. Altas y Medias se arreglan primero, en su propio PR; las Bajas van a §5. **Freno** (SPEC §17): Altas nuevas 3 vueltas seguidas, o la misma Alta que vuelve: parar y avisar con el detalle.
- **Merge** (squash, lo hace Claude): CI en verde, el check «Codacy Static Code Analysis» del **último** commit en verde (lo exige `main`; el detalle por la API: `https://app.codacy.com/api/v3/analysis/organizations/gh/hernanastorino/repositories/critiCal/pull-requests/N/issues?status=new`), **cero hilos abiertos** y vuelta limpia del atacante. Cada hilo se responde en una línea con la firma «_🤖 Addressed by [Claude Code](https://claude.com/claude-code)_» y se resuelve. CodeRabbit ya no se usa.
- **Después del merge**: esperar el Deploy de `main` (`staging` → `staging-e2e` → `production`), probar en <https://critical-cal.vercel.app/?demo=pruebas> a 375×812 (la PWA cachea: actualizar el service worker y recargar), mirar Better Stack y anotar en §6 con un PR **solo de docs**.
- **El testing lo hace Claude**: E2E (Playwright WebKit) y prueba en producción tras cada merge. Al usuario, solo lo que exige su iPhone o su cuenta real, en 2–3 pasos. Nada de iPhones en la nube pagos.
- **UI limpia, poco texto**: nada de notas que expliquen cómo funciona algo; que lo digan los botones. Ante una confusión, cambiar el control o el flujo antes que sumar texto.
- **Datos y cuentas**: nunca contraseñas ni cuentas reales de Google o iCloud; solo la cuenta de prueba local y datos inventados. El atacante nunca ataca producción.
- **Lo que no se toca sin pedido**: la barra de pestañas de abajo queda pegada al borde inferior (la app corre como PWA instalada).
- **Límites de uso**: al 90 % del límite de 5 h, dejar este archivo al día y cortar; al 90 % del semanal, frenar y avisar (se renueva a las 10:00 de Uruguay, UTC−3). En una sesión principal larga, antes de llenar el contexto (~60 %), dejar este archivo al día y abrir una sesión nueva.

## Trampas conocidas

- **Vercel Hobby: 100 deploys por 24 h móviles.** Cada push a un PR = 1 preview; cada merge a `main` = 2. Con 5+ hijas a la vez se llena enseguida: pushear poco, juntar arreglos, de a uno. Si se agota, relanzar el Deploy de `main` (`gh workflow run Deploy --ref main`) una vez por hora, no en loop. Si `preview` falla solo por cupo, el Deploy de `main` hace de preview.
- **Límite de la API de GitHub**: no consultar el CI con `gh` en bucle. Esperar con `sleep 600` y hacer una sola consulta, como mucho 4 veces.
- **Codacy no corre en local**; revisar a mano antes de cada push: nada de `x as HTMLElement` en tests; `.at(0)` + guard en vez de `[0]`; sin `?.`/`?? ""` innecesarios; sin `obj[variable]` con clave dinámica (Map o `.find`); sin `new RegExp` con datos; sin `() => {}` (usar `vi.fn()`); sin HTML dentro de `expect`; complejidad ≤ 10 por función; sin parámetros sin usar ni promesas sin manejar. Pasarlo también en el brief de cada hija.
  - Marca parámetros con nombre en tipos propios aunque empiecen con `_`: usar `Dispatch<T>`. Las firmas de método dan `unbound-method`.
  - Puede trabarse con un issue de un commit viejo que ya no existe: squash a una rama nueva y PR nuevo.
- **`package-lock.json`**: las hijas no lo commitean; rompe el preview de Vercel (el repo usa Bun).
- **Sin force push** (el clasificador lo bloquea): rama nueva desde `origin/main` + PR nuevo.
- **Sin `git stash`**: es compartido entre worktrees (una hija se llevó el de otra). Usar un commit WIP.
- **Worktrees**: nunca enlazar `node_modules` con un symlink entre worktrees (borrar uno borró código de otro). Cada worktree hace su instalación.
- **La Mac no tiene `bun`**: los chequeos con `npx` y el e2e con `npx vite build` + `vite preview` en un puerto propio (no 4173 ni 5190). El dev server: `node node_modules/vite/bin/vite.js apps/web --port <puerto> --strictPort`.
- **Merges en tanda**: git puede mergear sin conflicto dos PRs que declaran lo mismo y romper `main`. Tras varios merges seguidos, mirar el CI de `main` antes del siguiente.
- **Tests con fecha fija no alcanzan**: la demo en producción corre con la fecha real (`fechaReal.test.ts` prueba 5 fechas). No aceptar cambios que suban el tiempo del plan sin medir los tests de la demo con coverage.
- **Test flaky**: `dataSafety` doble toque → `gh run rerun --failed`, no pushear.
- Una hija no puede activar Auto-fix (lo bloquea el clasificador). Solo se abren hijas en un turno iniciado por un mensaje del usuario.

## Errores: Better Stack, no Sentry (desde el 2026-11-18)

Los errores van a **Better Stack Errors** (equipo `t637956`, aplicación «critiCal», id `2842817`), que acepta el SDK de Sentry: la variable sigue llamándose `VITE_SENTRY_DSN` y el código no cambió. Donde otros textos dicen «Sentry», leé Better Stack. Los issues se miran en `https://errors.betterstack.com/team/t637956/applications/2842817` (o con su API o su servidor MCP). El usuario ya permitió `errors.betterstack.com` en su DNS (2026-11-28); antes lo tapaba su bloqueador.

Vigilar: un error nuevo se clasifica (seguridad primero: sesión o tokens filtrados, RLS o permisos, XSS o CSP, datos de otro usuario; bug nuestro: se arregla con un PR y test; ruido ajeno: se resuelve con el motivo). Nunca aprobar entornos de producción, cambiar secretos de Vercel o Supabase, cargar credenciales ni tocar la barra de pestañas.

## Cómo correr todo en local

- `supabase start` y, para el seed de la cuenta de prueba, `supabase db reset` (borra la base local).
- `apps/web/.env.local` del worktree (ignorado por git), con las claves de `supabase status` y `VITE_FAKE_PROVIDERS=1` (ver `.env.example`; ahí están el email y la contraseña de la cuenta de prueba). Con `VITE_FAKE_PROVIDERS=1`, Google, iCloud, los mapas y Gemini responden datos inventados (`apps/web/api/_lib/fake-providers.ts`).
- Los E2E (CI, preview y Deploy) corren dentro de la imagen oficial de Playwright; ahí no hay `unzip` ni `gh`. El E2E contra staging va en `staging-e2e`.
- Vitest ignora `apps/web/.env.local` (`test.env` en `vite.config.ts`). El bash de macOS no tiene arrays asociativos. Auto-fix de PRs no está disponible en corridas programadas.

## 1. En curso

| Qué                                    | Estado                                               | Qué falta                                  |
| -------------------------------------- | ---------------------------------------------------- | ------------------------------------------ |
| Ciclo del agente atacante sobre `main` | 48.ª y 49.ª limpias (2026-11-28); Bajas en #356/#358 | Otra vuelta cuando se junten 2–3 PRs (§5). |

Si en esta tabla hay un PR con checks corriendo, esperá y seguilo; no empieces otro tema.

### 1.1 Revisar textos de avisos (pedido por el usuario)

El usuario va a revisar los textos de los avisos con Deshacer (#139 y siguientes). Los actuales, de `apps/web/src/components/useUndoable.ts` y `apps/web/src/friendly.ts`:

- «"X" ignorada» y «"X" planificada» (lo detectado en el calendario).
- «"X" juntada con Y», «"X" es una materia» / «"X" es una rutina» / «"X" es un evento suelto».
- «Todo sigue como estaba» (rechazar un cambio propuesto) y «La comida queda; saqué el bloque que tenía encima».
- «Listo, reacomodé el plan. Bien ahí.» (aceptar un cambio o una opción de la Bandeja).
- Otros avisos con Deshacer: «"X" borrado» (lugar), «Traslado de X olvidado», «X olvidada» (dirección), «Dirección borrada · los N min de traslado quedan en el evento y el plan los sigue contando», «X eliminada, con su silo» / «N eliminadas: …», «X eliminada, con lo registrado» / «X eliminada de hoy en adelante», «X en pausa» / «X salteada esta semana», «X archivada», «Soltaste N bloques · el plan los reacomodó», «Hoy se mezclan más materias.», «X: entrega cerrada. Bien ahí.», «Demo reiniciada».

Cuando el usuario dé los textos nuevos, se cambian en un PR y se actualiza la SPEC.

## 5. Pendientes (en este orden)

1. **Probar con la cuenta de prueba local** (Supabase en Docker) y **en la preview de un PR**, no solo en modo demo (SPEC §17). Sirve para lo que la demo no cubre: carga paginada con más de 1000 registros, pantalla de «sin conexión» con «Reintentar», Deshacer tras guardar contra la base.
2. **Borradores por dispositivo y validación contra la base** (decidido el 2026-11-28, SPEC §18 punto 21; trabajo de código para una hija). Un borrador de formulario vive en el dispositivo, no en la cuenta. Al seguir cualquier acción desde un borrador (guardar, elegir, aceptar), se valida contra la base (unicidad, reglas, esquema) antes de aplicarlo, como si fuera nuevo; si ya no vale, avisa y no pisa nada.
3. **Esperas fijas en los e2e**: quedan `waitForTimeout` en 7 archivos (`bajas-32b`, `bajas-46`, `bandeja-partes`, `helpers.ts`, `escape-formularios`, `medias-37`, `minimo-unico`). Cambiarlas por esperas a un estado visible.
4. **Bajas abiertas** (Demo de pruebas, 375×812; verificadas contra el código el 2026-11-28):
   - Al abrir una hoja el foco cae en el título (42.ª).
   - Silos reordena una tarea al primer lugar tras un Total grande (42.ª).
   - «Horas para lo detectado» con 2 h y mínimo 5 h marca solo «Mínimo» y deja `aria-invalid` vacío en «Horas» (41.ª).
   - 7 rutinas nuevas desplazan estudio (Parcial Física I 6h15 → 4h10) sin aviso en la Bandeja (41.ª).
   - Domingo 22:30, «entran 0h de 4h» aconseja «Bajá sus horas en Ajustes › Materias» (44.ª; texto en `friendly.ts`).
   - Un silo creado el sábado avisa «no entra» en su primera vista (44.ª).
   - Tras «Usar tiempo libre» la sección se va de la Bandeja, pero los silos dicen «entran 6h30 de 10h» (44.ª).
   - «Avance guardado: 3h» en una tarea con partes no baja «Faltan» (por diseño: cuenta por partes; el aviso confunde; `TaskDetail.tsx`) (43.ª).
   - `sw.js` no cargó una vez en la demo normal en producción (2026-11-28); no se reprodujo, mirar si reaparece.
5. **Motor** (baja prioridad): `minimumsFit` crece con el cuadrado de las tareas (800 tareas, 3 s; 2000, 36 s). El respaldo acepta hasta 800 (SPEC §18 punto 19).

## 6. En validación

Nada. Todo lo mergeado hasta #358 está probado en producción y validado por el usuario (ver «Estado actual»). Lo próximo que se mergee entra acá hasta cumplir los criterios de arriba.
