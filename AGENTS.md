# Working on BitBot Desktop

Read the [README](README.md) for product decisions and the [implementation handoff](README.md#implementation-handoff) for the first change. Use the same milestone and acceptance cases across Claude and Codex sessions.

Keep Electron main responsible for authorization, cancellation and desktop dispatch. Treat worker output as a proposal. Validate it against the active task and target before applying it. Put synthetic inputs in tests and keep private recordings, account data and credentials out of the repository.

In each implementation PR, give the exact setup and test commands, report what ran and on which OS, and identify any remaining hardware checks. Keep measured latency separate from targets. Update the README when an interface or product decision changes.
