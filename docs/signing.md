# Windows code signing

A published release signs the app, the bundled worker and `BitBot Setup.exe`
with [Azure Artifact Signing](https://learn.microsoft.com/en-us/azure/artifact-signing/)
(formerly Trusted Signing), once the maintainer has set it up. Until then, and
in every `workflow_dispatch` run, the installer is built unsigned and works as
before. CI for pull requests does not use this.

No certificate has been issued and no signed build has run yet. See
[What only a real run proves](#what-only-a-real-run-proves).

## Check eligibility first

Public Trust certificates are limited by country. The
[quickstart](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart)
lists organizations in the US, Canada, the EU, the UK, Australia, New Zealand,
Japan, South Korea, Singapore, Switzerland, Norway and Israel, and individual
developers **only in the US and Canada**. Read the current list before paying:
billing starts when the signing account is created.

If the maintainer is not eligible, do not set the variables. Releases stay
unsigned, and one of the other options below needs its own workflow change.

## Why this service

| Option | Cost | For | Against |
| --- | --- | --- | --- |
| [Azure Artifact Signing](https://azure.microsoft.com/en-us/pricing/details/artifact-signing/) (chosen) | US$9.99 a month, 5,000 signatures | Works through `signtool`, so it can sign while Squirrel builds the package. No key or secret to store. | Country limits. |
| [SignPath Foundation](https://signpath.org/terms.html) | Free for open source | No country list in its terms. | The publisher shown is SignPath Foundation. The project must apply and be accepted, publish a code signing policy, and approve every release by hand. It signs [uploaded artifacts](https://docs.signpath.io/trusted-build-systems/github), so it cannot sign `Update.exe` and the launch stub that Squirrel creates inside `Setup.exe` during the build. |
| Certificate from a public CA, with its cloud HSM or token | Set by the CA | Wider availability. | The key must stay in a [hardware module](https://cabforum.org/working-groups/code-signing/requirements/) (no `.pfx` in a repository secret), so CI needs the CA's cloud signing service and its credentials. Certificates last 460 days at most. |

A signature does not remove the SmartScreen warning at once. Reputation builds
up with downloads under the same publisher identity
([SmartScreen reputation](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation)).

## How the release signs

1. `apps/desktop/scripts/signing.cjs` checks the six variables below. None set:
   unsigned build. Some set: the job fails. All set: sign.
2. The job signs in to Azure with OpenID Connect and gets a signing token.
3. Electron Packager signs every program file and PowerShell script in the app
   folder, including `bitbot.exe` and `bitbot-worker.exe`, before Squirrel packs
   it. This includes Electron's and Python's libraries, so they carry the
   project's signature too.
4. Squirrel signs what it adds (`Update.exe`, the launch stub), then `Setup.exe`.
5. `.github/scripts/verify-signatures.ps1` requires a valid signature with a
   timestamp on `Setup.exe` and on every `.exe`, `.dll`, `.node` and `.ps1` in
   the package. If one fails, nothing is uploaded from this job.

The Python wheel and contracts package are uploaded by the earlier `release`
job and are not Authenticode-signed.

## Set up (maintainer, once)

1. In Azure, register `Microsoft.CodeSigning`, then create an Artifact Signing
   account, a **Public** identity validation and a **Public Trust** certificate
   profile ([quickstart](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart)).
2. Create a Microsoft Entra app registration with no client secret. Give it the
   **Artifact Signing Certificate Profile Signer**
   [role](https://learn.microsoft.com/en-us/azure/artifact-signing/tutorial-assign-roles)
   on the certificate profile, and nothing else.
3. Add a
   [federated credential](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-azure)
   to it for this repository's `release-signing` environment. The subject is
   `repo:himanshu231204/bitbot:environment:release-signing`, or the
   [immutable form with numeric IDs](https://github.com/Azure/login#immutable-subject-claims)
   if the repository uses it.
4. In GitHub, create the environment `release-signing`. Limit its deployment
   branches and tags to the tag pattern `v*`, and add a required reviewer.
   Without the limit, anyone who can push a branch can edit a workflow and sign
   with the project's identity.
5. Add these as **variables** of that environment. They are identifiers, not
   secrets.

   | Variable | Value |
   | --- | --- |
   | `AZURE_CLIENT_ID` | The app registration's client ID |
   | `AZURE_TENANT_ID` | The Entra tenant ID |
   | `AZURE_SUBSCRIPTION_ID` | The subscription ID |
   | `ARTIFACT_SIGNING_ENDPOINT` | The account's region URI, such as `https://eus.codesigning.azure.net` |
   | `ARTIFACT_SIGNING_ACCOUNT` | The signing account name |
   | `ARTIFACT_SIGNING_PROFILE` | The certificate profile name |

Do not add a certificate, key or client secret to the repository or to GitHub.

## Ownership, renewal and revocation

**Ownership.** The identity validation belongs to the maintainer (or their legal
entity), and its name is what Windows shows as the publisher. The private key
stays in Microsoft's hardware modules and cannot be exported. Keep the Azure
subscription and its Owner role with the maintainer, with multi-factor
authentication. Contributors never need access.

**Certificate renewal** is automatic: a new certificate every day, valid for 72
hours
([certificate management](https://learn.microsoft.com/en-us/azure/artifact-signing/concept-certificate-management)).
The timestamp is what keeps a signature valid after that, which is why
verification requires it.

**Identity validation renewal** is manual. Renew it from 60 days before it
expires; the review can take up to 20 business days, and signing stops if it
lapses
([renewal](https://learn.microsoft.com/en-us/azure/artifact-signing/how-to-renew-identity-validation)).

**Revocation.** If a release was signed that should not have been:

1. Remove the federated credential, so no new signing can happen.
2. In the Azure portal, open the certificate profile and
   [revoke the certificate](https://learn.microsoft.com/en-us/azure/artifact-signing/how-to-cert-revocation)
   by its thumbprint (`Get-AuthenticodeSignature` on the bad file shows it). This
   needs the Owner role, cannot be undone, and also invalidates other files
   signed with that certificate after the revocation time you choose.
3. Delete the release assets, contact Azure support for misuse, and publish a
   [security advisory](../SECURITY.md).

To stop signing without revoking, delete the six variables.

## What only a real run proves

The tests check the decision to sign, the `signtool` arguments for both stages
and the order of the workflow steps. They cannot run Windows or the service.
On the first signed release, check:

- The plug-in loads in the `signtool` bundled with `@electron/windows-sign`, and
  the Azure sign-in still works after the build.
- electron-winstaller's `signtool` stand-in builds and runs, so `Update.exe`,
  the launch stub and `Setup.exe` are signed.
- The verification step passes.
- On a clean Windows 11 machine: `Get-AuthenticodeSignature` on the downloaded
  `BitBot Setup.exe` is `Valid` with a timestamp; after install, the same holds
  for `Update.exe`, `bitbot.exe` and `bitbot-worker.exe` under
  `%LOCALAPPDATA%\bitbot`; the app starts and its desktop actions still work
  with the signed PowerShell scripts.
