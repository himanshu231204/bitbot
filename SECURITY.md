# Security policy

BitBot can see the screen, hear the microphone and control apps on a user's computer. Security problems are taken seriously, and we ask you to report them privately.

## Supported versions

BitBot has no release yet. Security fixes go to the `main` branch. Once releases start, this section will list which versions receive fixes.

## Reporting a vulnerability

Please **do not open a public issue** for a security problem.

Report it privately through GitHub's [private vulnerability reporting](https://github.com/himanshu231204/bitbot/security/advisories/new) for this repository (the **Security** tab, then **Report a vulnerability**).

Include, where you can:

- what the problem is and what an attacker could do with it,
- the steps or a minimal proof of concept to reproduce it,
- the commit or version you tested, and your Windows version,
- any idea you have for a fix.

Please leave out real personal data, credentials and recordings.

## What to expect

- We aim to acknowledge a report within 7 days.
- We'll keep you updated while we investigate and fix it.
- We'll credit you in the advisory when the fix is published, unless you'd rather stay anonymous.

## Areas of particular interest

- An action dispatched without the user's approval, or after Stop or takeover.
- Text on a webpage, email or document being able to approve an action or change the task.
- Screen or audio data being stored on disk, written to logs or sent somewhere other than the provider the user chose.
- API keys or OAuth tokens leaking into prompts, logs, the renderer or crash reports.
- A connector or MCP server gaining more permissions than the user granted.
