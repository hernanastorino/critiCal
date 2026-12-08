// Errors from outside providers (ORS, Nominatim…): short names, never the response body
// (a Cloudflare 502 comes with a whole HTML page).

/** `ors_502` for a failed answer; `provider_gone:ors` when the endpoint was retired (410). */
export function providerError(name: string, res: Response): Error {
  return new Error(res.status === 410 ? `provider_gone:${name}` : `${name}_${res.status}`);
}

/** The JSON of an answer that must be JSON: an HTML page or garbage becomes `ors_bad_body`. */
export async function providerJson<T>(name: string, res: Response): Promise<T> {
  try {
    return (await res.json()) as T;
  } catch (e) {
    throw new Error(`${name}_bad_body`, { cause: e });
  }
}

const MESSAGE_MAX = 300;
const HTML_PAGE = /<!doctype html|<html[\s>]/i;

/**
 * A short message for any error: Supabase behind Cloudflare (a 522) puts a whole HTML page
 * in `message`; it becomes `html_response: <title>`. Anything else is capped.
 */
export function shortMessage(message: string): string {
  if (!HTML_PAGE.test(message)) return message.slice(0, MESSAGE_MAX);
  const title = /<title[^>]*>([^<]*)<\/title>/i.exec(message)?.[1]?.replace(/\s+/g, " ").trim();
  return `html_response${title ? `: ${title}` : ""}`.slice(0, MESSAGE_MAX);
}
