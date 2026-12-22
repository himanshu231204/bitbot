// Release code signing with Azure Artifact Signing (docs/signing.md).
// The workflow runs this file to decide whether to sign; forge.config.js uses
// windowsSignOptions(). Nothing here holds a key: signtool asks the service to
// sign, using the Azure CLI login that the workflow makes with OIDC.
const { appendFileSync, writeFileSync } = require("node:fs");
const path = require("node:path");

// electron-winstaller runs an older @electron/windows-sign whose signtool cannot
// load the dlib, so both stages use this one.
const SIGNTOOL = path.resolve(
  __dirname,
  "../../../node_modules/@electron/windows-sign/vendor/signtool.exe",
);

// Repository or environment variables. All of them, or none.
const SETTINGS = [
  "AZURE_CLIENT_ID",
  "AZURE_TENANT_ID",
  "AZURE_SUBSCRIPTION_ID",
  "ARTIFACT_SIGNING_ENDPOINT",
  "ARTIFACT_SIGNING_ACCOUNT",
  "ARTIFACT_SIGNING_PROFILE",
];

// null when signing is not configured; throws when it is only partly configured,
// so a typo can't publish an unsigned installer.
function plan(env) {
  const missing = SETTINGS.filter((name) => !env[name]);
  if (missing.length === SETTINGS.length) return null;
  if (missing.length) throw new Error(`Signing is partly configured. Set ${missing.join(", ")}.`);
  return {
    metadata: {
      Endpoint: env.ARTIFACT_SIGNING_ENDPOINT,
      CodeSigningAccountName: env.ARTIFACT_SIGNING_ACCOUNT,
      CertificateProfileName: env.ARTIFACT_SIGNING_PROFILE,
      // Leaves only AzureCliCredential.
      ExcludeCredentials: [
        "EnvironmentCredential",
        "WorkloadIdentityCredential",
        "ManagedIdentityCredential",
        "SharedTokenCacheCredential",
        "VisualStudioCredential",
        "VisualStudioCodeCredential",
        "AzurePowerShellCredential",
        "AzureDeveloperCliCredential",
        "InteractiveBrowserCredential",
      ],
    },
    env: {
      BITBOT_SIGN_DLIB: path.join(
        env.RUNNER_TEMP,
        "Microsoft.ArtifactSigning.Client/bin/x64/Azure.CodeSigning.Dlib.dll",
      ),
      BITBOT_SIGN_METADATA: path.join(env.RUNNER_TEMP, "artifact-signing.json"),
    },
  };
}

// @electron/windows-sign options for Packager and Squirrel, or undefined for an
// unsigned build.
function windowsSignOptions(env) {
  const dlib = env.BITBOT_SIGN_DLIB;
  const metadata = env.BITBOT_SIGN_METADATA;
  if (!dlib && !metadata) return undefined;
  if (!dlib) throw new Error("BITBOT_SIGN_METADATA is set without BITBOT_SIGN_DLIB.");
  if (!metadata) throw new Error("BITBOT_SIGN_DLIB is set without BITBOT_SIGN_METADATA.");
  return {
    signToolPath: SIGNTOOL,
    signWithParams: ["/dlib", dlib, "/dmdf", metadata],
    timestampServer: "http://timestamp.acs.microsoft.com",
    hashes: ["sha256"],
  };
}

module.exports = { plan, windowsSignOptions };

if (require.main === module) {
  const result = plan(process.env);
  if (result) {
    writeFileSync(result.env.BITBOT_SIGN_METADATA, JSON.stringify(result.metadata, null, 2));
    for (const [name, value] of Object.entries(result.env)) {
      appendFileSync(process.env.GITHUB_ENV, `${name}=${value}\n`);
    }
  }
  appendFileSync(process.env.GITHUB_OUTPUT, `sign=${Boolean(result)}\n`);
  console.log(result ? "Signing is configured." : "Signing is not configured: unsigned build.");
}
