import { afterEach, describe, expect, it, vi } from "vitest";
import { shortMessage } from "./provider.js";
import { report } from "./report.js";

const PAGE =
  '<!DOCTYPE html>\n<html class="no-js ie6 oldie" lang="en-US">\n<head>\n<title>supabase.co | 522: Connection timed out</title>\n</head><body>' +
  "x".repeat(7000) +
  "</body></html>";

describe("shortMessage", () => {
  it("turns an HTML page into its title", () => {
    expect(shortMessage(PAGE)).toBe("html_response: supabase.co | 522: Connection timed out");
    expect(shortMessage("<html><body>hola</body></html>")).toBe("html_response");
  });

  it("caps long messages and keeps short ones", () => {
    expect(shortMessage("ors_502")).toBe("ors_502");
    expect(shortMessage("y".repeat(5000))).toHaveLength(300);
  });
});

describe("report with a proxy page as message", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sends the short message, from an Error or a Supabase-like object", async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    const env = { sentryDsn: "https://abc@o1.ingest.sentry.io/42" };
    await report(env, new Error(PAGE), "cron");
    await report(env, { message: PAGE }, "cron");
    for (const call of fetch.mock.calls) {
      const [, init] = call as unknown as [string, RequestInit];
      const body = String(init.body);
      expect(body.length).toBeLessThan(1500);
      const [, , event] = body.split("\n");
      expect(JSON.parse(event ?? "{}").exception.values[0].value).toBe(
        "html_response: supabase.co | 522: Connection timed out",
      );
    }
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
