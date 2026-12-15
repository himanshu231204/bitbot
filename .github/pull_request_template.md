## What this changes

<!-- What a user or contributor would notice, in a few sentences. Link the issue it closes, if any: "Closes #123". -->

## How

<!-- A short description of the approach. Mention any contract, dependency or CI change. -->

## Setup and test commands

```bash
npm ci
python -m pip install -r workers/agent/requirements-live.txt -r workers/agent/requirements-dev.txt
npm test
python -m unittest discover -s tests/contracts -p "test_*.py"
cd workers/agent && python -m unittest discover -s tests -t .
```

## What ran

- OS: <!-- e.g. Windows 11 23H2, Ubuntu 24.04 -->
- Results: <!-- which commands passed -->
- Windows hardware checks still needed: <!-- mic, speaker, cursor, multi-monitor, DPI, or "none" -->
- Measured latency (if any), kept apart from targets: <!-- or "n/a" -->

## Open Code Review

<!-- Required. Run `npm run review` (or `npm run review -- --delegate`) on your branch and paste the block it prints below, replacing the placeholder. CI fails until this is filled in. Optional until you have a commit in BitBot (usually your first merged pull request), and on pull requests labelled `good first issue`. See CONTRIBUTING.md. -->

- [ ] I ran Open Code Review on this branch and dealt with its findings

<!-- ocr-summary:start -->
- Mode: <native or delegate>
- OCR version: <from the block>
- Range: <from the block>
- Findings: <from the block>
- What I did about them: <fixed, or why not>
<!-- ocr-summary:end -->

## Checklist

- [ ] Tests pass locally
- [ ] Contract changes include schema updates and fixtures for both Node and Python
- [ ] README or folder README updated if an interface or decision changed
- [ ] CHANGELOG.md updated under `## [Unreleased]` (or not needed for this change)
- [ ] No recordings, real account data, API keys or `.env` files committed
- [ ] AI assistance disclosed below, if used

## AI assistance

<!-- Did an AI tool help write this? Which one? "None" is fine. -->
