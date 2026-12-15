// Make a publishable copy of packages/contracts for GitHub Packages.
//   node .github/scripts/prepare-npm-package.mjs <out-dir>
// GitHub's npm registry only accepts packages scoped to the repository
// owner, so the copy is published as @himanshu231204/bitbot-contracts.
// Inside the monorepo the workspace keeps its short name, @bitbot/contracts.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const out = process.argv[2];
if (!out) {
  console.error("usage: prepare-npm-package.mjs <out-dir>");
  process.exit(2);
}
const root = fileURLToPath(new URL("../../", import.meta.url));
const src = join(root, "packages/contracts");
mkdirSync(out, { recursive: true });
for (const item of ["schema", "src"]) cpSync(join(src, item), join(out, item), { recursive: true });
cpSync(join(root, "LICENSE"), join(out, "LICENSE"));

const pkg = JSON.parse(readFileSync(join(src, "package.json"), "utf8"));
delete pkg.private;
pkg.name = "@himanshu231204/bitbot-contracts";
pkg.repository = {
  type: "git",
  url: "git+https://github.com/himanshu231204/bitbot.git",
  directory: "packages/contracts",
};
pkg.homepage = "https://github.com/himanshu231204/bitbot#readme";
pkg.files = ["schema", "src", "LICENSE"];
pkg.publishConfig = { registry: "https://npm.pkg.github.com" };
writeFileSync(join(out, "package.json"), JSON.stringify(pkg, null, 2) + "\n");
writeFileSync(
  join(out, "README.md"),
  `# @himanshu231204/bitbot-contracts\n\nVersioned JSON Schemas for BitBot's desktop-worker messages, diagrams and connector manifests, plus \`validateMessage\` and \`diagramProblems\` for Node.\n\n\`\`\`js\nimport { validateMessage } from "@himanshu231204/bitbot-contracts";\n\`\`\`\n\nSource and docs: https://github.com/himanshu231204/bitbot\n`,
);
console.log(`prepared ${pkg.name}@${pkg.version} in ${out}`);
