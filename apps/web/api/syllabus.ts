// Vercel function (Node): reads a syllabus PDF with Gemini (Google AI Studio free tier)
// and returns subjects, units and assessments for the app to preview. Nothing is
// stored here: the user confirms in the app.

import { clean, prompt, SCHEMA } from "../src/syllabus.js";
import { limiter } from "./_lib/rate.js";
import { report } from "./_lib/report.js";
import { authenticate, type Caller, type Env, json, readBody, readEnv } from "./_lib/server.js";

const API = "https://generativelanguage.googleapis.com/v1beta/models";
/** Stable Flash first, then the lighter model if it is busy or unavailable. */
const MODELS = ["gemini-3.6-flash", "gemini-3.5-flash-lite"];
/** Vercel accepts request bodies up to 4.5 MB; base64 adds a third. */
export const MAX_PDF_BYTES = 3_000_000;

/** Two models of up to 25 s each: the default 10 s of a Vercel function would cut them. */
export const maxDuration = 60;
/** How Vercel reads it for a plain Node function in `/api`. */
export const config = { maxDuration };

/** Readings per user: every one spends the shared Gemini quota (and costs time). */
export const reads = limiter(5, 40);
/** Saving a key calls Google to check it: few tries per user. */
export const keySets = limiter(5, 20);
/** Looking at or removing the key: cheap, but still bounded. */
export const keyCalls = limiter(30, 300);
/** The budget a key action spends: saving calls Google, the rest does not. */
const keyBudget = (action: unknown) => (action === "set_key" ? keySets : keyCalls);
/** The longest a call to Gemini may take before it is given up as busy. */
const GEMINI_TIMEOUT_MS = 25_000;

export function POST(req: Request): Promise<Response> {
  return handle(req, readEnv());
}

/**
 * Checks a Gemini key with a free call that lists the models it can use. Only a refusal
 * means a bad key; quota, outages and timeouts say nothing about it.
 */
async function validKey(key: string): Promise<boolean | "unavailable"> {
  try {
    const res = await fetch(`${API}?pageSize=1`, {
      headers: { "x-goog-api-key": key },
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) return true;
    return [400, 401, 403].includes(res.status) ? false : "unavailable";
  } catch {
    return "unavailable";
  }
}

/** The user's own key, or the app's when they have none. */
async function keyFor(caller: Caller, env: Env): Promise<{ key?: string; own: boolean }> {
  const { data, error } = await caller.admin.rpc("get_oauth_token", {
    p_user: caller.uid,
    p_provider: "gemini",
  });
  // Unreadable is not "has none": falling back would spend the app's quota.
  if (error) throw error;
  return typeof data === "string" && data
    ? { key: data, own: true }
    : { key: env.geminiKey, own: false };
}

/** Saves, removes or describes the user's own Gemini key. */
async function manageKey(caller: Caller, env: Env, body: Record<string, unknown>, now: number) {
  if (!keyBudget(body.action).take(caller.uid, now)) return tooMany();
  if (body.action === "key_status") {
    const { own } = await keyFor(caller, env);
    return json({ ok: true, own, fallback: !!env.geminiKey });
  }
  if (body.action === "clear_key") {
    const { error } = await caller.admin.rpc("delete_oauth_token", {
      p_user: caller.uid,
      p_provider: "gemini",
    });
    // Thrown so the handler reports it, as for a key that cannot be read.
    if (error) throw error;
    return json({ ok: true, own: false, fallback: !!env.geminiKey });
  }
  const key = typeof body.key === "string" ? body.key.trim() : "";
  // Key formats change (AIza…, AQ.…): only junk is turned away here; Gemini decides.
  if (!/^[\x21-\x7e]{10,300}$/.test(key)) return json({ ok: false, error: "invalid_key" }, 400);
  const valid = await validKey(key);
  if (valid === "unavailable") return json({ ok: false, error: "gemini_busy" }, 503);
  if (!valid) return json({ ok: false, error: "invalid_key" }, 400);
  const { error } = await caller.admin.rpc("store_oauth_token", {
    p_user: caller.uid,
    p_provider: "gemini",
    p_token: key,
  });
  if (error) throw error;
  return json({ ok: true, own: true, fallback: !!env.geminiKey });
}

const tooMany = () => {
  const res = json({ ok: false, error: "rate_limited" }, 429);
  res.headers.set("Retry-After", "60");
  return res;
};

const isKeyAction = (action: unknown) =>
  action === "set_key" || action === "clear_key" || action === "key_status";

const keyFailed = async (env: Env, e: unknown) => {
  await report(env, e, "gemini-key");
  return json({ ok: false, error: "key_failed" }, 500);
};

/** Why the PDF cannot be read, or null when it can. */
function pdfProblem(pdf: string): Response | null {
  if (!pdf) return json({ ok: false, error: "missing_pdf" }, 400);
  if ((pdf.length * 3) / 4 > MAX_PDF_BYTES) return json({ ok: false, error: "too_large" }, 413);
  // Checked before the budget: «%PDF» is "JVBE" in base64, and junk is no reading.
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(pdf) || !pdf.startsWith("JVBE")) {
    return json({ ok: false, error: "invalid_pdf" }, 400);
  }
  return null;
}

function geminiRequest(pdf: string, year: number): string {
  return JSON.stringify({
    contents: [
      {
        parts: [
          { inline_data: { mime_type: "application/pdf", data: pdf } },
          { text: prompt(year) },
        ],
      },
    ],
    generationConfig: {
      responseMimeType: "application/json",
      responseSchema: SCHEMA,
      temperature: 0.2,
    },
  });
}

/** The answer for a model that did reply. */
async function syllabusFrom(res: Response, model: string): Promise<Response> {
  // Upstream failure: a bad gateway for the app, with Gemini's own status in the body.
  if (!res.ok) return json({ ok: false, error: "gemini_error", status: res.status }, 502);
  const out = (await res.json()) as {
    candidates?: { content?: { parts?: { text?: string }[] } }[];
  };
  const raw = out.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // Unreadable answer: same as no answer.
  }
  const syllabus = clean(parsed);
  if (!syllabus) return json({ ok: false, error: "unreadable" });
  return json({ ok: true, model, syllabus });
}

/** Retired model, quota or overload: the next model is worth trying. */
const TRY_NEXT = [404, 429, 500, 503];

/** Sends the PDF to each model until one replies. */
async function askGemini(env: Env, key: string, uid: string, request: string): Promise<Response> {
  // A forced model is the only one tried: the PDF never goes to another model.
  const models = env.geminiModel ? [env.geminiModel] : MODELS;
  // True once Gemini may have worked on the PDF (a 429, an overload, a timeout): that
  // spends quota and time, so the budget is not given back however it ended.
  let spent = false;
  for (const model of models) {
    const res = await fetch(`${API}/${model}:generateContent`, {
      method: "POST",
      headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
      body: request,
      signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
    });
    // A forced model that does not exist will not start working by retrying.
    if (res.status === 404 && env.geminiModel) {
      reads.refund(uid);
      return json({ ok: false, error: "model_unavailable" }, 503);
    }
    if (!TRY_NEXT.includes(res.status)) return syllabusFrom(res, model);
    if (res.status !== 404) spent = true;
  }
  // Only models that do not exist cost nothing: any other failure used Gemini.
  if (!spent) reads.refund(uid);
  return json({ ok: false, error: "gemini_busy" }, 503);
}

async function readSyllabus(
  env: Env,
  key: string,
  uid: string,
  body: Record<string, unknown>,
  now: number,
): Promise<Response> {
  const pdf = typeof body.pdf === "string" ? body.pdf : "";
  const problem = pdfProblem(pdf);
  if (problem) return problem;
  if (!reads.take(uid, now)) return tooMany();
  const request = geminiRequest(pdf, new Date(now).getUTCFullYear());
  try {
    return await askGemini(env, key, uid, request);
  } catch (e) {
    // Gemini that does not answer in time is busy, not a failure of ours (and it spent).
    if (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")) {
      return json({ ok: false, error: "gemini_busy" }, 503);
    }
    console.error(e);
    await report(env, e, "syllabus");
    return json({ ok: false, error: "syllabus_failed" }, 500);
  }
}

export async function handle(req: Request, env: Env, now = Date.now()): Promise<Response> {
  const caller = await authenticate(req, env, []);
  if (caller instanceof Response) return caller;
  const body = await readBody(req);
  if (isKeyAction(body.action)) {
    try {
      return await manageKey(caller, env, body, now);
    } catch (e) {
      return keyFailed(env, e);
    }
  }
  let key: string | undefined;
  try {
    ({ key } = await keyFor(caller, env));
  } catch (e) {
    return keyFailed(env, e);
  }
  // Names only, never values: tells the operator which variable to set.
  if (!key) return json({ error: "server_not_configured", missing: ["geminiKey"] }, 503);
  return readSyllabus(env, key, caller.uid, body, now);
}
