import fc from "fast-check";

// Property tests draw the same cases on every run, so a red CI always means the change under
// test. To look for new cases: `FC_SEED=random bun run test`, or a seed from a failure report.
const wanted = process.env.FC_SEED ?? "20261226";

if (wanted !== "random") fc.configureGlobal({ ...fc.readConfigureGlobal(), seed: Number(wanted) });
