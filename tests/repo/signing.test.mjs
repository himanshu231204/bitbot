// Release signing (#54): when it is on, what signtool is asked to do, and that
// the release workflow verifies before it uploads. No certificate is used.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const script = join(root, "apps/desktop/scripts/signing.cjs");
const require = createRequire(import.meta.url);
const { plan, windowsSignOptions } = require(script);

const configured = {
  AZURE_CLIENT_ID: "client",
  AZURE_TENANT_ID: "tenant",
  AZURE_SUBSCRIPTION_ID: "subscription",
  ARTIFACT_SIGNING_ENDPOINT: "https://example.codesigning.azure.net/",
  ARTIFACT_SIGNING_ACCOUNT: "account",
  ARTIFACT_SIGNING_PROFILE: "profile",
  RUNNER_TEMP: "/runner/temp",
};

test("nothing configured means an unsigned build", () => {
  assert.equal(plan({ RUNNER_TEMP: "/runner/temp" }), null);
  // An unset repository variable reaches the step as an empty string.
  const empty = Object.fromEntries(Object.keys(configured).map((name) => [name, ""]));
  assert.equal(plan({ ...empty, RUNNER_TEMP: "/runner/temp" }), null);
});

test("a partly configured signing setup fails and names what is missing", () => {
  for (const name of Object.keys(configured).filter((n) => n !== "RUNNER_TEMP")) {
    assert.throws(() => plan({ ...configured, [name]: "" }), new RegExp(name));
  }
});

test("a full configuration gives the dlib metadata and only the Azure CLI login", () => {
  const { metadata, env } = plan(configured);
  assert.equal(metadata.Endpoint, configured.ARTIFACT_SIGNING_ENDPOINT);
  assert.equal(metadata.CodeSigningAccountName, "account");
  assert.equal(metadata.CertificateProfileName, "profile");
  assert.ok(metadata.ExcludeCredentials.includes("EnvironmentCredential"));
  assert.ok(!metadata.ExcludeCredentials.includes("AzureCliCredential"));
  assert.match(env.BITBOT_SIGN_DLIB, /Azure\.CodeSigning\.Dlib\.dll$/);
  assert.match(env.BITBOT_SIGN_METADATA, /\.json$/);
});

test("the workflow command writes the step output, environment and metadata", () => {
  const dir = mkdtempSync(join(tmpdir(), "bitbot-signing-"));
  try {
    const output = join(dir, "output");
    const githubEnv = join(dir, "env");
    writeFileSync(output, "");
    writeFileSync(githubEnv, "");
    const run = (values) =>
      spawnSync(process.execPath, [script], {
        env: { ...values, RUNNER_TEMP: dir, GITHUB_OUTPUT: output, GITHUB_ENV: githubEnv },
        encoding: "utf8",
      });

    assert.equal(run({}).status, 0);
    assert.equal(readFileSync(output, "utf8"), "sign=false\n");
    assert.equal(readFileSync(githubEnv, "utf8"), "");

    writeFileSync(output, "");
    const partial = run({ AZURE_CLIENT_ID: "client" });
    assert.equal(partial.status, 1);
    assert.match(partial.stderr, /ARTIFACT_SIGNING_PROFILE/);
    assert.equal(readFileSync(output, "utf8"), "");

    const full = { ...configured };
    delete full.RUNNER_TEMP;
    assert.equal(run(full).status, 0);
    assert.equal(readFileSync(output, "utf8"), "sign=true\n");
    const written = readFileSync(githubEnv, "utf8");
    const metadata = written.match(/^BITBOT_SIGN_METADATA=(.+)$/m)[1];
    assert.match(written, /^BITBOT_SIGN_DLIB=.+Azure\.CodeSigning\.Dlib\.dll$/m);
    assert.equal(JSON.parse(readFileSync(metadata, "utf8")).CertificateProfileName, "profile");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("signing options need both settings and survive the trip to Squirrel", () => {
  assert.equal(windowsSignOptions({}), undefined);
  assert.throws(() => windowsSignOptions({ BITBOT_SIGN_DLIB: "d.dll" }), /BITBOT_SIGN_METADATA/);
  assert.throws(() => windowsSignOptions({ BITBOT_SIGN_METADATA: "m.json" }), /BITBOT_SIGN_DLIB/);

  const options = windowsSignOptions({
    BITBOT_SIGN_DLIB: "C:\\a b\\dlib.dll",
    BITBOT_SIGN_METADATA: "C:\\a b\\m.json",
  });
  assert.deepEqual(options.hashes, ["sha256"]); // the service has no SHA-1
  // electron-winstaller hands these to its signtool stand-in as JSON.
  assert.deepEqual(JSON.parse(JSON.stringify(options)), options);
});

// Runs a real @electron/windows-sign with Node standing in for signtool: Node
// gets "sign" as its first argument, so it runs the recorder of that name.
function signtoolArgs(resolvedFrom, options) {
  const dir = mkdtempSync(join(tmpdir(), "bitbot-signtool-"));
  try {
    writeFileSync(
      join(dir, "sign"),
      `require("fs").writeFileSync("args.json", JSON.stringify(process.argv.slice(2)));`,
    );
    const call = `
      const { createRequire } = require("node:module");
      const { pathToFileURL } = require("node:url");
      const from = createRequire(${JSON.stringify(join(root, resolvedFrom))});
      const options = ${JSON.stringify({ ...options, signToolPath: process.execPath })};
      import(pathToFileURL(from.resolve("@electron/windows-sign")))
        .then((m) => (m.sign || m.default.sign)({ ...options, files: ["a.exe"] }));`;
    execFileSync(process.execPath, ["-e", call], { cwd: dir });
    return JSON.parse(readFileSync(join(dir, "args.json"), "utf8"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Packager loads the hoisted package. Squirrel's signing runs from
// electron-winstaller/vendor, which finds that package's older nested copy.
for (const [stage, from] of [
  ["the app", "node_modules/@electron/packager/package.json"],
  ["the installer", "node_modules/electron-winstaller/vendor/receiver.mjs"],
]) {
  test(`signing ${stage} asks signtool for the dlib and an RFC 3161 timestamp`, () => {
    const args = signtoolArgs(
      from,
      windowsSignOptions({
        BITBOT_SIGN_DLIB: "C:\\a b\\dlib.dll",
        BITBOT_SIGN_METADATA: "C:\\a b\\m.json",
      }),
    );
    const after = (flag) => args[args.indexOf(flag) + 1];
    assert.equal(after("/dlib"), "C:\\a b\\dlib.dll");
    assert.equal(after("/dmdf"), "C:\\a b\\m.json");
    assert.equal(after("/tr"), "http://timestamp.acs.microsoft.com");
    assert.equal(after("/td"), "sha256");
    assert.equal(after("/fd"), "sha256");
    assert.equal(args.at(-1), "a.exe");
    for (const flag of ["/f", "/p", "/a", "/as", "/t"]) assert.ok(!args.includes(flag), flag);
  });
}

// The dlib needs signtool 10.0.22621.755 or later. electron-winstaller's own
// copies are older, so both stages must be pointed at a new enough one.
test("both stages use a signtool that can load the dlib", () => {
  const { signToolPath } = windowsSignOptions({
    BITBOT_SIGN_DLIB: "d.dll",
    BITBOT_SIGN_METADATA: "m.json",
  });
  const exe = readFileSync(signToolPath);
  // VS_FIXEDFILEINFO: signature, structure version, then the file version.
  const info = exe.indexOf(Buffer.from([0xbd, 0x04, 0xef, 0xfe]));
  assert.ok(info > 0, "no version resource");
  const [major, minor, build, revision] = [10, 8, 14, 12].map((at) => exe.readUInt16LE(info + at));
  assert.deepEqual([major, minor], [10, 0]);
  assert.ok(build > 22621 || (build === 22621 && revision >= 755), `${build}.${revision}`);
});

test("Forge signs both the app and the installer, or neither", () => {
  const load = (extra) =>
    JSON.parse(
      execFileSync(
        process.execPath,
        [
          "-e",
          `const c = require("./apps/desktop/forge.config.js");
           const squirrel = c.makers.find((m) => m.name.endsWith("maker-squirrel"));
           console.log(JSON.stringify([c.packagerConfig.windowsSign ?? null,
             squirrel.config.windowsSign ?? null]));`,
        ],
        { cwd: root, env: { PATH: process.env.PATH, ...extra }, encoding: "utf8" },
      ),
    );
  assert.deepEqual(load({}), [null, null]);
  const [app, installer] = load({ BITBOT_SIGN_DLIB: "d.dll", BITBOT_SIGN_METADATA: "m.json" });
  assert.ok(app);
  assert.deepEqual(installer, app);
});

// The installer job's steps, in order, as their source text.
function installerSteps() {
  // A Windows checkout may have CRLF line endings.
  const workflow = readFileSync(join(root, ".github/workflows/release.yml"), "utf8").replaceAll(
    "\r\n",
    "\n",
  );
  const job = workflow.slice(workflow.indexOf("\n  windows-installer:"));
  return job.split(/^ {6}- /m).slice(1);
}
const step = (steps, pattern) => {
  const found = steps.filter((s) => pattern.test(s));
  assert.equal(found.length, 1, String(pattern));
  return found[0];
};

test("the release verifies signatures after the build and before any upload", () => {
  const steps = installerSteps();
  const decide = step(steps, /signing\.cjs/);
  const build = step(steps, /npm run make/);
  const verify = step(steps, /verify-signatures\.ps1/);
  const upload = step(steps, /gh release upload/);
  assert.ok(steps.indexOf(decide) < steps.indexOf(build));
  assert.ok(steps.indexOf(build) < steps.indexOf(verify));
  assert.ok(steps.indexOf(verify) < steps.indexOf(upload));

  // Only published releases sign; a configured release must pass verification.
  assert.match(decide, /if: github\.event_name == 'release'/);
  assert.match(verify, /if: steps\.signing\.outputs\.sign == 'true'/);
  for (const s of steps) assert.doesNotMatch(s, /continue-on-error|always\(\)/);
  assert.match(upload, /if: github\.event_name == 'release'\n/);
});

test("signing signs in with OIDC, so the workflow holds no signing secret", () => {
  const steps = installerSteps();
  const login = step(steps, /uses: azure\/login@v3/);
  assert.match(login, /if: steps\.signing\.outputs\.sign == 'true'/);
  assert.doesNotMatch(steps.join(""), /secrets\./);
});
