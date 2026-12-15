// Shared by scripts/ocr-review.mjs (writes the block) and
// .github/scripts/check-ocr-summary.mjs (checks it in pull requests).
export const START = "<!-- ocr-summary:start -->";
export const END = "<!-- ocr-summary:end -->";
export const CHECKBOX = /^\s*[-*]\s*\[[xX]\]\s*I ran Open Code Review/m;
const SEVERITIES = ["critical", "high", "medium", "low"];

export function summarizeResult(result) {
  const comments = Array.isArray(result?.comments) ? result.comments : [];
  const counts = Object.fromEntries(SEVERITIES.map((s) => [s, 0]));
  for (const c of comments) {
    const s = SEVERITIES.includes(c.severity) ? c.severity : "low";
    counts[s] += 1;
  }
  const top = comments
    .filter((c) => c.severity === "critical" || c.severity === "high")
    .map((c) => ({
      severity: c.severity,
      path: c.path,
      line: c.start_line,
      text: String(c.content || "").split("\n")[0].slice(0, 120),
    }));
  return { counts, top };
}

export function formatSummary({ mode, ocrVersion, base, head, dirty, counts }) {
  const findings = counts
    ? SEVERITIES.map((s) => `${counts[s]} ${s}`).join(", ")
    : "<fill in from your agent's report, e.g. 0 critical, 1 high, 2 medium, 0 low>";
  return [
    START,
    `- Mode: ${mode}`,
    `- OCR version: ${ocrVersion}`,
    `- Range: ${base}..${head}${dirty ? " (uncommitted changes not reviewed)" : ""}`,
    `- Findings: ${findings}`,
    `- What I did about them: <fixed, or why not>`,
    END,
    "",
  ].join("\n");
}

// Returns a list of problems with a pull request body; empty means it passes.
export function checkBody(body) {
  const text = String(body || "").replace(/\r\n/g, "\n");
  const problems = [];
  if (!CHECKBOX.test(text)) {
    problems.push('Tick the box "I ran Open Code Review on this branch" in the pull request description.');
  }
  const start = text.indexOf(START);
  const end = text.indexOf(END);
  if (start === -1 || end === -1 || end < start) {
    problems.push("Paste the summary block from `npm run review` into the Open Code Review section.");
    return problems;
  }
  const block = text.slice(start + START.length, end);
  // [ \t] and not \s, so a blank field cannot swallow the next line.
  const field = (name) =>
    (block.match(new RegExp(`^[ \\t]*-[ \\t]*${name}:[ \\t]*(.*)$`, "m")) || [])[1]?.trim() || "";
  for (const name of ["Mode", "OCR version", "Range", "Findings", "What I did about them"]) {
    const value = field(name);
    if (!value || /^<.*>$/.test(value)) problems.push(`Fill in "${name}" in the Open Code Review summary.`);
  }
  const mode = field("Mode");
  if (mode && !/^<.*>$/.test(mode) && !/^(native|delegate)\b/.test(mode)) problems.push('"Mode" must be native or delegate.');
  return problems;
}

// Until an author has a commit in the repository, and on any pull request a
// maintainer labels `good first issue`, the local review is optional: setting
// up OCR is too much for a first change. GitHub reports authors with no commits
// in the repository as FIRST_TIME_CONTRIBUTOR (or FIRST_TIMER on GitHub as a
// whole). Returns why it is exempt, or null when the summary is required.
export const EXEMPT_ASSOCIATIONS = ["FIRST_TIMER", "FIRST_TIME_CONTRIBUTOR"];
export const EXEMPT_LABEL = "good first issue";

export function exemptReason(pullRequest) {
  if (EXEMPT_ASSOCIATIONS.includes(pullRequest?.author_association)) {
    return "The author has no commit in this repository yet, so the local review is optional.";
  }
  const labels = (pullRequest?.labels || []).map((l) => String(l?.name || "").toLowerCase());
  if (labels.includes(EXEMPT_LABEL)) {
    return `The pull request is labelled "${EXEMPT_LABEL}", so the local review is optional.`;
  }
  return null;
}
