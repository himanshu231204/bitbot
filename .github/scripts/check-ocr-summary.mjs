// CI check: the pull request description must carry an Open Code Review
// summary. Reads the PR body from the event payload; needs no secrets.
// First pull requests and PRs labelled `good first issue` are exempt.
import { readFileSync } from "node:fs";
import { checkBody, exemptReason } from "../../scripts/ocr-summary.mjs";

const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
const exempt = exemptReason(event.pull_request);
if (exempt) {
  console.log(`::notice title=Open Code Review summary not required::${exempt}`);
  process.exit(0);
}
const problems = checkBody(event.pull_request?.body);
if (problems.length) {
  for (const p of problems) console.log(`::error title=Open Code Review summary missing::${p}`);
  console.log(
    "\nRun `npm run review` on your branch and edit the pull request description. See CONTRIBUTING.md.",
  );
  process.exit(1);
}
console.log("Open Code Review summary found.");
