# critiCal — trabajo pendiente y cómo seguirlo

Este archivo es para que cualquier agente, sin más contexto que el repo, retome el trabajo.
La fuente de verdad del producto es [`SPEC.md`](SPEC.md) (sobre todo §14–§18); la operación, [`OPERATIONS.md`](OPERATIONS.md).
Mantené este archivo al día: al empezar, al abrir o mergear un PR, y antes de cortar.

**Que quede corto**: acá va solo lo pendiente, lo que está en curso y lo que está en validación. Un tema se **borra** de este archivo (no se pasa a «hecho») cuando cumple todo esto: PR con todos los checks en verde, mergeado a `main`, vuelta limpia del agente atacante y prueba en producción sin problemas. Lo que se hizo queda en la SPEC (✅) y en el historial de git.

## Estado actual (2026-12-08)

- `main` = #378, con el Deploy en verde. Abiertos: los PRs de Dependabot (#374, #375, #379) y el de este archivo; sin hijas vivas.
- #377: `bajas49` fallaba los lunes antes de las 07:00 (la demo todavía no tiene registros ni plan); rompía los PRs de Dependabot.
- #378: **nada antes de ahora se mueve en el plan** (`keepPast`, SPEC §5 «El pasado no se recalcula»). Lo pidió el usuario: un «No lo hice» de una rutina de ayer a la mañana cambió un bloque de ayer a la tarde. Causa encontrada: aceptar un «reacomodo» horas después ponía el plan de cuando se propuso. Excepción: los eventos de los calendarios externos.
- El usuario verificó con su cuenta real «Minutos en auto» después de #370 y rotó el token de Better Stack (2026-12-08).
- Better Stack desde el 29/11: `otp_expired` (ruido) y un HTML crudo de Cloudflare el 2/12 (1 vez, 0 usuarios; ver §5).
- Próximo: lo de §5.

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
- **Revisar Better Stack seguido**: un proveedor externo puede retirar su API (ORS, 24/11) y la app cae a estimaciones sin avisar.
- **Test flaky**: `dataSafety` doble toque → `gh run rerun --failed`, no pushear.
- Una hija no puede activar Auto-fix (lo bloquea el clasificador). Solo se abren hijas en un turno iniciado por un mensaje del usuario.

## Errores: Better Stack, no Sentry (desde el 2026-11-18)

Los errores van a **Better Stack Errors** (equipo `t637956`, aplicación «critiCal», id `2842817`), que acepta el SDK de Sentry: la variable sigue llamándose `VITE_SENTRY_DSN` y el código no cambió. Donde otros textos dicen «Sentry», leé Better Stack. El usuario guardó un token de lectura (Telemetry) en `~/.config/critical/betterstack-token`, solo en su Mac y nunca en el repo. Encabezado: `Authorization: Bearer $(cat ~/.config/critical/betterstack-token)`; no se imprime nunca. Aplicaciones: `GET https://errors.betterstack.com/api/v3/applications` (critiCal = 2842817). Errores: `GET https://errors.betterstack.com/api/v2/applications/2842817/errors?state=all&from=<ISO>&per_page=100`.

Vigilar: un error nuevo se clasifica (seguridad primero: sesión o tokens filtrados, RLS o permisos, XSS o CSP, datos de otro usuario; bug nuestro: se arregla con un PR y test; ruido ajeno: se resuelve con el motivo). Nunca aprobar entornos de producción, cambiar secretos de Vercel o Supabase, cargar credenciales ni tocar la barra de pestañas.

## Cómo correr todo en local

- `supabase start` y, para el seed de la cuenta de prueba, `supabase db reset` (borra la base local).
- `apps/web/.env.local` del worktree (ignorado por git), con las claves de `supabase status` y `VITE_FAKE_PROVIDERS=1` (ver `.env.example`; ahí están el email y la contraseña de la cuenta de prueba). Con `VITE_FAKE_PROVIDERS=1`, Google, iCloud, los mapas y Gemini responden datos inventados (`apps/web/api/_lib/fake-providers.ts`).
- Los E2E (CI, preview y Deploy) corren dentro de la imagen oficial de Playwright; ahí no hay `unzip` ni `gh`. El E2E contra staging va en `staging-e2e`.
- Vitest ignora `apps/web/.env.local` (`test.env` en `vite.config.ts`). El bash de macOS no tiene arrays asociativos. Auto-fix de PRs no está disponible en corridas programadas.

## 1. En curso

| Qué                                    | Estado                                      | Qué falta                                  |
| -------------------------------------- | ------------------------------------------- | ------------------------------------------ |
| Ciclo del agente atacante sobre `main` | 51.ª (2026-11-28): Bajas arregladas en #368 | Otra vuelta cuando se junten 2–3 PRs (§5). |

Si en esta tabla hay un PR con checks corriendo, esperá y seguilo; no empieces otro tema.

### 1.1 Preguntas abiertas

Nada abierto. (El usuario aprobó los textos de los avisos como están, 2026-11-28.)

## 5. Pendientes (en este orden)

1. **Vuelta 52.ª del atacante** sobre `main`, con foco en #378: contestar bloques de días anteriores, aceptar propuestas tarde, Deshacer. Mirar también que «Gym: esta semana entra 0 de 3» en la Bandeja coincida con lo que muestra la Semana (en la Demo de pruebas del martes 8/12 a las 16:00 se vio así).
2. **Error de proveedor con HTML crudo** (Better Stack `d4daeba3745281b18a9e2817`, 2/12): una página de Cloudflare llegó como mensaje entero. Buscar qué llamada no pasa por `providerError` (¿Supabase o el cron del servidor?) y acortarlo como en #370.

## 6. En validación

Probado en producción por Claude (2026-11-28, Playwright WebKit 375×812 con toque, <https://critical-cal.vercel.app/?demo=pruebas>, consola sin errores), pendiente de que cumplan los criterios de arriba:

- #360: las opciones de «No llegás a todo» prometen lo que cumplen (elegir «No hacer» deja solo «Llegás a los mínimos, no a todo»); ninguna dice «menos ,».
- #361 y #365: un borrador de lugar sigue después de recargar (`critical.drafts:demo`, la hoja vuelve abierta con el nombre). Lo de la base (revertir todo, «ya no existe») no se ve en la demo.
- #364: la demo carga en ~1,5 s, sin trabarse.
- #366: al abrir una hoja el foco queda en la hoja; «Anotaste 3h. Marcá las partes que terminaste…» al guardar avance sin partes; con 3 rutinas nuevas sale «Una rutina nueva le saca tiempo»; el service worker queda activo.
- #362 y #363 son de tests y de base: no hay nada que ver en la demo.
- #368: Descargar el respaldo y volverlo a cargar, en la Demo de pruebas y en la demo normal, carga sin error («Importé 8 tareas y 14 eventos» / «Importé 4 tareas y 9 eventos»). Con `"color":"red"` en una materia carga y avisa «Quedó afuera: colores de materias que no eran válidos (1)». El archivo se llama `critical-respaldo-2026-11-28.json` (fecha de Montevideo, a las 23:42 locales, ya 29/11 en UTC). Consola sin errores. No probado: reversión rechazada y topes (cubiertos por tests en CI).
- Better Stack: revisado el 2026-12-08 (ver «Estado actual»).
- #378 (2026-12-08, en producción, 375×812, Demo de pruebas, martes 16:19): «No hecho» en Informe Lab Física de las 14:00 desde la Bandeja; los bloques del lunes y del martes hasta ahora quedan idénticos y nada nuevo aparece antes de ahora. Consola sin errores.
