# Maintaining BitBot

How maintainers handle issues, pull requests and releases. Contributors don't need this; [CONTRIBUTING.md](CONTRIBUTING.md) covers their side. It's written for a small team, today one maintainer, and the automation does the repetitive parts so the routine fits in a few short sessions a week.

## What the automation does

| What | Where | When |
| --- | --- | --- |
| Tests on Ubuntu and Windows, pre-commit, secret scan | `ci.yml` | Every PR and push to `main` |
| Open Code Review summary in the PR description | `ocr-summary.yml` | Every non-draft PR (first PRs and `good first issue` exempt) |
| AI review with Open Code Review | `ocr-review.yml` | PRs from branches in this repo, or `/open-code-review` from a maintainer |
| Conventional Commit PR title | `pr-title.yml` | Every PR |
| `area: …` and `documentation` labels from changed files | `labeler.yml` + `.github/labeler.yml` | PR opened or updated |
| Welcome comment on a first issue or PR | `welcome.yml` | First issue or PR from someone |
| `/claim`, `/release`, `/assign @login` on issues | `issue-claim.yml` | Issue comments |
| Labels kept in step with `.github/labels.json` | `labels.yml` | Push to `main` that changes the file |
| Stale and close, only for `status: waiting on author` | `stale.yml` | Daily |
| Weekly grouped dependency updates | `.github/dependabot.yml` | Mondays |
| Release assets, notes from the changelog, contracts package | `release.yml` | Publishing a GitHub release |

CodeRabbit and Copilot also leave automated reviews on pull requests.

## Triage: new issues and PRs

Aim to give every new issue and PR a first human reply within a week, even if it's only "thanks, I'll look at this on Friday". A fast first reply matters more to a new contributor than a fast merge.

Saved searches worth bookmarking:

- New issues: `is:open is:issue label:"status: needs triage"`
- PRs waiting on you: `is:open is:pr -is:draft -label:"status: waiting on author" -label:"status: blocked"`
- PRs with no review yet: `is:open is:pr -is:draft review:none`

For each new issue:

1. Is it a security problem? Ask the reporter to use private vulnerability reporting (SECURITY.md), and hide or lock the issue if it already shows details.
2. Duplicate or out of scope? Close it with a link or a one-line reason, and `duplicate` or `wontfix`.
3. Missing details? Ask one clear question and add `status: waiting on author`.
4. Otherwise add `area: …`, `size: S/M/L`, any `needs: …`, the milestone if it fits the roadmap, and `good first issue` or `help wanted` if someone outside could pick it up. Remove `status: needs triage`.

## Reviewing a pull request

1. **Read the automated reviews first.** CI, the OCR summary, Open Code Review, CodeRabbit and Copilot catch most mechanical problems. Don't repeat their comments; say which ones must be fixed.
2. **Check the shape before the lines.** Is there an agreed issue for anything bigger than a small fix? Is it one change? Does it follow the ground rules in CONTRIBUTING.md: Electron main in charge, contracts first, no private data, docs kept true?
3. **Check the PR template.** Exact test commands, what ran on which OS, Windows hardware checks still needed, changelog line, AI assistance noted.
4. **Review the code.** Ask for changes in plain words, and mark small suggestions as optional (`nit:`). One review with everything is kinder than five rounds.
5. **Set the state.** Changes needed: request changes and add `status: waiting on author`. Waiting on something else: `status: blocked` with a link to what it waits on. Ready: approve and merge.

When a PR is close but the author has gone quiet, it's fine to push a small fix to their branch (if they allowed edits from maintainers) or to finish it in a new PR that credits them with a `Co-authored-by:` line.

## Merging

- **Squash-merge only.** The PR title becomes the commit message on `main`, so check it reads well in the changelog.
- Merge when the required checks are green and the review is done. Don't merge your own PR without a check from someone else when a co-maintainer is around; while there is one maintainer, the required checks and automated reviews are the second pair of eyes.
- Delete the branch after merging (the repository does it automatically once that setting is on).
- If a PR changes behaviour people will notice, make sure CHANGELOG.md has its line under `## [Unreleased]`.

## Dependency updates

Dependabot opens one grouped PR per ecosystem each Monday (npm, the worker's pip requirements, GitHub Actions). Merge it when CI is green. For a major version bump, read the release notes and check the change by hand. Add a changelog line only when an update changes something users see.

## Stale items

Only items labelled `status: waiting on author` can go stale: marked after 3 weeks without activity, closed a week later. Roadmap issues and PRs waiting on a maintainer are never closed by the bot. Add `pinned` to keep an item open whatever happens. If someone replies after an item is marked stale, the bot moves it back to `status: needs triage`. A reply before then leaves the labels alone, so swap `status: waiting on author` for `status: needs triage` yourself when you see it.

## Labels

`.github/labels.json` is the list of labels. Add or change a label there in a PR; when it merges, `labels.yml` creates or updates the label on GitHub. It never deletes a label: delete one by hand in the GitHub settings after removing it from the file. `tests/repo/labels.test.mjs` checks that every label the automation uses is in the file.

## Releases

Follow "Versioning and releases" in CONTRIBUTING.md: move the Unreleased entries under a new version, bump the four manifests, merge, then publish a GitHub release with tag `vX.Y.Z` on `main`. The workflow then uploads `BitBot-Setup.exe` and `SHA256SUMS.txt`. The installer is unsigned until the steps in [docs/signing.md](docs/signing.md) are done, so say so in the notes.

## Security reports

Reports come in privately through GitHub's private vulnerability reporting. Reply within 7 days (SECURITY.md promises this), fix in a private fork from the advisory, and publish the advisory with credit when the fix is released.

## Adding a maintainer

Invite them with the Maintain role, add them to `.github/CODEOWNERS` for the areas they look after, and list them in this file. Once there are two maintainers, turn on "require one approval" in the `main` ruleset so every PR gets a second pair of eyes.

Maintainers today: [@himanshu231204](https://github.com/himanshu231204).
