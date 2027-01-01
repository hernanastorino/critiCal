import * as fc from "fast-check";
import { expect, vi } from "vitest";

// Property tests draw the same cases on every run, so a red CI always means the change under
// test. To look for new cases: `FC_SEED=random bun run test`, or a seed from a failure report.
const wanted = process.env.FC_SEED ?? "20261226";

if (wanted !== "random") fc.configureGlobal({ ...fc.readConfigureGlobal(), seed: Number(wanted) });

// Properties run each test about a hundred times, too slow for vitest's 5 s on a busy CI machine.
const file = expect.getState().testPath ?? "";
if (/propiedades|properties/i.test(file)) vi.setConfig({ testTimeout: 180_000 });
