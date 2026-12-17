// Checks a pull request title. Pull requests are squash-merged, so the title
// becomes the commit message on main and must follow Conventional Commits:
//   type(scope)!: summary     e.g. "fix(worker): drop late replies after Stop"
// GitHub's own 'Revert "…"' titles are accepted too.
// Used by .github/workflows/pr-title.yml; pure, so tests/repo can check it.
export const TYPES = [
  "feat",
  "fix",
  "docs",
  "test",
  "refactor",
  "perf",
  "build",
  "ci",
  "chore",
  "style",
  "revert",
];

const PATTERN = /^([a-z]+)(\(([a-z0-9][a-z0-9 ._/-]*)\))?(!)?: (\S.*)$/;

// Returns a list of problems; an empty list means the title is fine.
export function checkTitle(title) {
  const text = (title ?? "").trim();
  if (!text) return ["The title is empty."];
  // GitHub's Revert button titles the PR 'Revert "<original title>"'.
  if (/^Revert ".+"$/.test(text)) return [];
  const match = PATTERN.exec(text);
  if (!match) {
    return [
      `"${text}" doesn't follow Conventional Commits. Use "type(scope): summary", for example "fix(worker): drop late replies after Stop". The scope is optional.`,
    ];
  }
  const [, type, , , , summary] = match;
  const problems = [];
  if (!TYPES.includes(type))
    problems.push(`"${type}" isn't a known type. Use one of: ${TYPES.join(", ")}.`);
  if (summary.endsWith(".")) problems.push("Leave the full stop off the end of the summary.");
  if (text.length > 100) problems.push("Keep the title to 100 characters or fewer.");
  return problems;
}
