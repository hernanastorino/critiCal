# critiCal — trabajo pendiente y cómo seguirlo

Este archivo es para que cualquier agente, sin más contexto que el repo, retome el trabajo.
La fuente de verdad del producto es [`SPEC.md`](SPEC.md) (sobre todo §14–§18); la operación, [`OPERATIONS.md`](OPERATIONS.md).
Mantené este archivo al día: al empezar, al abrir o mergear un PR, y antes de cortar.

**Que quede corto**: acá va solo lo pendiente, lo que está en curso y lo que está en validación. Un tema se **borra** de este archivo (no se pasa a «hecho») cuando cumple todo esto: PR con todos los checks en verde, mergeado a `main`, vuelta limpia del agente atacante y prueba en producción sin problemas. Lo que se hizo queda en la SPEC (✅) y en el historial de git.

## Estado actual (2026-11-29)

- `main` = #370, con el Deploy en verde. Sin PRs abiertos (salvo el de este archivo), sin hijas vivas.
- Ciclo del atacante: vueltas 48.ª, 49.ª y 51.ª limpias; la 51.ª fue con la cuenta local y Supabase local.
- Todo lo mergeado hasta #368 está probado en producción por Claude (§6). El usuario lo validó con su iPhone y su cuenta real: Primeros pasos con cuenta nueva, Respaldo de una cuenta a otra y teclado de horas (2026-11-28); zoom bloqueado, importar respaldo sin duplicar y script del widget (2026-11-25).
- **Better Stack ya se lee por API** (ver «Errores»). Revisión del 2026-11-29 (desde el 20/11):
  - `ors_410`: OpenRouteService retiró `api.openrouteservice.org` el 24/11. Arreglado en #370, que pasa a `api.heigit.org/openrouteservice`.
  - Un 502 de Cloudflare llegó con el HTML crudo: ahora los errores de proveedor son cortos, como `ors_502`, y un endpoint retirado sale como `provider_gone:<nombre>` (#370).
  - `sw.js load failed`: se agregó reintento y reporte en #366.
  - `otp_expired`: ruido, son links viejos.
  - Desde el deploy de #370, 0 errores.
- Próximo: lo de §5. Después, otra vuelta del atacante cuando se junten 2–3 PRs.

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

1. **Verificar con tu cuenta real que «Minutos en auto» se calcule después de #370** (Ajustes › Lugares y traslados). Si en Better Stack sale `ors_401` o `ors_403`, HeiGIT pide otro formato de autenticación.
2. **Rotar el token de Better Stack**, que quedó en una conversación.

## 6. En validación

Probado en producción por Claude (2026-11-28, Playwright WebKit 375×812 con toque, <https://critical-cal.vercel.app/?demo=pruebas>, consola sin errores), pendiente de que cumplan los criterios de arriba:

- #360: las opciones de «No llegás a todo» prometen lo que cumplen (elegir «No hacer» deja solo «Llegás a los mínimos, no a todo»); ninguna dice «menos ,».
- #361 y #365: un borrador de lugar sigue después de recargar (`critical.drafts:demo`, la hoja vuelve abierta con el nombre). Lo de la base (revertir todo, «ya no existe») no se ve en la demo.
- #364: la demo carga en ~1,5 s, sin trabarse.
- #366: al abrir una hoja el foco queda en la hoja; «Anotaste 3h. Marcá las partes que terminaste…» al guardar avance sin partes; con 3 rutinas nuevas sale «Una rutina nueva le saca tiempo»; el service worker queda activo.
- #362 y #363 son de tests y de base: no hay nada que ver en la demo.
- #368: Descargar el respaldo y volverlo a cargar, en la Demo de pruebas y en la demo normal, carga sin error («Importé 8 tareas y 14 eventos» / «Importé 4 tareas y 9 eventos»). Con `"color":"red"` en una materia carga y avisa «Quedó afuera: colores de materias que no eran válidos (1)». El archivo se llama `critical-respaldo-2026-11-28.json` (fecha de Montevideo, a las 23:42 locales, ya 29/11 en UTC). Consola sin errores. No probado: reversión rechazada y topes (cubiertos por tests en CI).
- Better Stack: revisado el 2026-11-29 (ver «Estado actual»); 0 errores desde #370.
