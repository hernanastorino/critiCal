// The tools an assistant sees over `/api/mcp`: names, what they take and how to use them.
import {
  type Args,
  KINDS,
  logStudy,
  newSubject,
  reopen,
  saveEvaluation,
  undo,
  weeklyStudy,
} from "./agent.js";
import type { AppData } from "./model.js";

const str = (description: string) => ({ type: "string", description });
const num = (description: string) => ({ type: "number", description });
const listOf = (items: object, description: string) => ({ type: "array", items, description });
const object = (properties: object, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

export interface Tool {
  description: string;
  inputSchema: object;
  /** Absent: it only reads. */
  change?: (data: AppData, args: Args, now: number) => AppData;
}

const tools: Record<string, Tool> = {
  resumen: {
    description:
      "Lo que hay en critiCal: materias con su estudio semanal, evaluaciones con sus temas (ids, minutos, hechos), rutinas, bloques sin confirmar y el plan de los próximos días. Llamala antes de cambiar algo.",
    inputSchema: object({ dias: num("Días de plan a mostrar, 1 a 14 (por defecto 7)") }),
  },
  crear_materia: {
    description: "Crea una materia que no existe.",
    inputSchema: object({ nombre: str("Nombre de la materia") }, ["nombre"]),
    change: newSubject,
  },
  guardar_evaluacion: {
    description:
      "Crea un parcial, entrega o presentación, o edita uno con su id. Los temas que mandás se agregan o actualizan (por id o por nombre); los que no mandás quedan como están. Al editar, mandá solo lo que cambia.",
    inputSchema: object({
      id: str("Solo para editar"),
      materia: str("Nombre o id; obligatoria al crear"),
      titulo: str("Ej.: Parcial 1; obligatorio al crear"),
      tipo: { type: "string", enum: KINDS, description: "Obligatorio al crear" },
      fecha: str("AAAA-MM-DD; obligatoria al crear"),
      hora: str("HH:MM; por defecto 08:00, o 23:59 si es entrega"),
      minutos: num("Total estimado, solo si no tiene temas"),
      minimo_minutos: num("Lo mínimo que hay que hacer sí o sí"),
      temas: listOf(
        object({
          id: str("Para editar uno que ya está"),
          titulo: str("Nombre del tema"),
          minutos: num("Estudio estimado del tema"),
          peso: num("Cuánto pesa en la evaluación, 0 a 100"),
        }),
        "En el orden en que se dictan",
      ),
      quitar_temas: listOf({ type: "string" }, "Ids de temas sin hacer que se sacan"),
    }),
    change: saveEvaluation,
  },
  estudio_semanal: {
    description:
      "Fija cuántos minutos por semana se estudia una materia, como una rutina. 0 lo apaga. critiCal elige los días y horas.",
    inputSchema: object({ materia: str("Nombre o id"), minutos_por_semana: num("0 a 10080") }, [
      "materia",
      "minutos_por_semana",
    ]),
    change: weeklyStudy,
  },
  registrar_estudio: {
    description:
      "Anota sesiones de estudio ya hechas. Si coincide con un bloque de «sin_confirmar» usá su bloque_id, así no cuenta dos veces. Con «materia» los minutos van al estudio semanal, y los temas igual quedan hechos en su parcial.",
    inputSchema: object(
      {
        sesiones: listOf(
          object({
            bloque_id: str("Un bloque del plan que ya empezó (0 minutos: no lo hizo)"),
            evaluacion_id: str("Estudio para esa evaluación"),
            materia: str("Estudio semanal de la materia (nombre o id)"),
            minutos: num("Minutos dedicados; con bloque_id, por defecto el bloque entero"),
            temas_hechos: listOf({ type: "string" }, "Ids de temas terminados"),
            temas_avance: listOf(
              object(
                { id: str("Id del tema"), porcentaje: num("Qué parte de lo que faltaba, 1 a 100") },
                ["id", "porcentaje"],
              ),
              "Temas a medias: el resto queda para estudiar",
            ),
          }),
          "Una por sesión, en orden; cada una con bloque_id, evaluacion_id o materia (uno solo)",
        ),
      },
      ["sesiones"],
    ),
    change: logStudy,
  },
  reabrir_temas: {
    description: "Vuelve a poner como no hechos temas marcados por error.",
    inputSchema: object({ temas: listOf({ type: "string" }, "Ids de temas") }, ["temas"]),
    change: reopen,
  },
  deshacer: {
    description: "Deshace el último cambio, el que resumen muestra en «ultimo_cambio».",
    inputSchema: object({ cambio: str("El texto exacto de «ultimo_cambio»") }, ["cambio"]),
    change: undo,
  },
};

export const TOOLS = new Map(Object.entries(tools));

export const INSTRUCTIONS = `critiCal organiza el estudio de la persona: ella (o vos) carga materias, evaluaciones con temas y minutos semanales, y critiCal decide solo los días y las horas. No armes horarios vos.

Organizar el semestre o sumar material nuevo:
1. Leé resumen y el material publicado de cada materia (por ejemplo con el MCP de Moodle).
2. Andá materia por materia. Proponé los temas en el orden en que se dictan, a qué evaluación van y cuánto lleva cada uno; preguntá cuánto tiempo quiere dedicarle por semana. No inventes fechas ni temas: si falta algo, preguntá.
3. Guardá recién con su OK. Si el material nuevo ya está cubierto por un tema cargado, no lo repitas.
Las estimaciones son un punto de partida: ajustalas cuando diga que algo le costó más o tiene menos tiempo.

Estudio de la semana: el tema a sugerir es el primero sin hacer entre los que ya se dictaron. Se estudia con el tiempo del estudio semanal, aunque el tema figure en el parcial.

Hacé los cambios de a uno, sin llamadas en paralelo; si una falla, mirá resumen antes de repetirla.

Cuando cuente qué estudió, separalo en sesiones, resolvé los ids con resumen y usá registrar_estudio una sola vez. Si no queda claro qué tema o cuántos minutos, preguntá antes de anotar.

Si entra_todo es falso, decilo: hay mínimos que no entran y eso se resuelve en la Bandeja de la app.`;
