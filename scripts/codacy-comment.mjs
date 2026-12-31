// Posts Codacy's new issues on a PR (file, line, rule, message, suggested fix), because
// Codacy's own check and summary only give the count. Codacy's API answers GET requests
// about public repositories without a token.
// Usage: GITHUB_REPOSITORY=owner/repo GH_TOKEN=... [DRY_RUN=1] node scripts/codacy-comment.mjs <pr>
import { setTimeout as sleep } from "node:timers/promises";

const MARKER = "<!-- codacy-issues -->";
const MAX_SHOWN = 50;
const { GITHUB_REPOSITORY: repo, GH_TOKEN: token, HEAD_SHA: expectedSha, DRY_RUN } = process.env;
const pr = Number(process.argv[2]);
if (!repo || !Number.isInteger(pr) || pr <= 0) throw new Error("Need GITHUB_REPOSITORY and a PR");

const [owner, name] = repo.split("/");
const codacyPr = `https://api.codacy.com/api/v3/analysis/organizations/gh/${owner}/repositories/${name}/pull-requests/${pr}`;

async function request(url, init) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`${init?.method ?? "GET"} ${url}: ${res.status}`);
  return res.status === 204 ? null : res.json();
}

function github(path, method = "GET", payload = undefined) {
  return request(`https://api.github.com/repos/${repo}/${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
    body: payload && JSON.stringify(payload),
  });
}

// The check run can finish a little before the API serves that commit's result.
async function waitForAnalysis() {
  for (let attempt = 0; attempt < 10; attempt++) {
    const summary = await request(codacyPr);
    const sha = summary.pullRequest.headCommitSha;
    if (!summary.isAnalysing && (!expectedSha || sha === expectedSha)) return sha;
    await sleep(15_000);
  }
  return null;
}

async function newIssues() {
  const issues = [];
  let cursor = "";
  do {
    const query = new URLSearchParams({ status: "new", limit: "100", ...(cursor && { cursor }) });
    const page = await request(`${codacyPr}/issues?${query}`);
    issues.push(...page.data.filter((i) => i.deltaType === "Added").map((i) => i.commitIssue));
    cursor = page.pagination?.cursor ?? "";
  } while (cursor);
  return issues;
}

// Code and messages come from the PR: keep them inside code so they cannot mention
// anyone or add markup.
const inline = (text) =>
  `\`${String(text)
    .replace(/[`\r\n]+/g, " ")
    .trim()}\``;
const block = (text) => {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  return `${fence}\n${text}\n${fence}`;
};

function describe(issue) {
  const lines = [
    `**${inline(`${issue.filePath}:${issue.lineNumber}`)}** (${issue.patternInfo.category}, ${issue.patternInfo.severityLevel})`,
    `Regla: ${inline(issue.patternInfo.id)}`,
    `Mensaje: ${inline(issue.message)}`,
    `Código:\n${block(issue.lineText)}`,
  ];
  if (issue.suggestion) lines.push(`Sugerencia de Codacy:\n${block(issue.suggestion)}`);
  return lines.join("\n\n");
}

function render(issues, sha) {
  const commit = sha.slice(0, 7);
  if (issues.length === 0) return `${MARKER}\nCodacy: sin errores nuevos en ${commit}.`;
  const shown = issues.slice(0, MAX_SHOWN).map(describe);
  const hidden = issues.length - shown.length;
  if (hidden > 0) shown.push(`Hay ${hidden} más en Codacy.`);
  const title = `### Codacy: ${issues.length} por arreglar en ${commit}`;
  // GitHub rejects comments over 65,536 characters.
  return `${MARKER}\n${title}\n\n${shown.join("\n\n---\n\n")}`.slice(0, 65_000);
}

async function publish(body, hasIssues) {
  const comments = await github(`issues/${pr}/comments?per_page=100`);
  const previous = comments.filter(
    (c) => c.user.login === "github-actions[bot]" && c.body.startsWith(MARKER),
  );
  // Issues go in a fresh comment, since an edit notifies nobody. A clean result only
  // updates the comment that listed the issues.
  if (hasIssues) {
    await github(`issues/${pr}/comments`, "POST", { body });
    for (const c of previous) await github(`issues/comments/${c.id}`, "DELETE");
  } else {
    for (const c of previous) await github(`issues/comments/${c.id}`, "PATCH", { body });
  }
}

const sha = await waitForAnalysis();
if (sha) {
  const issues = await newIssues();
  const body = render(issues, sha);
  console.log(body);
  // The comment stops at MAX_SHOWN; the job log has every issue, one per line.
  for (const i of issues.slice(MAX_SHOWN))
    console.log(`${i.filePath}:${i.lineNumber} ${i.patternInfo.id} ${i.message}`);
  if (!DRY_RUN) await publish(body, issues.length > 0);
} else {
  // A newer push gets its own check run, and with it its own comment.
  console.log(`Codacy has no finished analysis of ${expectedSha ?? "this PR"}.`);
}
