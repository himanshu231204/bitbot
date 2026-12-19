# Windows UI Automation reader (#31)

BitBot needs compact, fresh foreground-window observations to guide users before it can perform native actions. Keep Electron main as the trusted boundary; no worker or renderer access to UI Automation. Implement independently of the unmerged #93 tool contract so #94 can remain untouched.

## Approaches
- Python inside the agent worker: easy UIA libraries but breaks trusted-main ownership. Reject.
- Node native addon: fast, but introduces native compilation and Electron ABI packaging. Defer.
- Separate read-only Windows PowerShell host using built-in .NET UIAutomationClient: no new dependency; bounded process, isolated from main's event loop, portable tests at the main-side boundary. Choose for this first slice.

## Design
A fixed host script enumerates only bounded visible actionable controls in the foreground window, excluding password/edit fields and values. It returns runtime identity, physical-screen rectangles, HWND, process ID and DPI. Main validates untrusted host output, creates opaque snapshot-local references, and can resolve a reference only by taking a fresh snapshot of the same window and matching the runtime identity. New capture, invalidation, cancellation or a newer resolution rejects pending/stale results. Capped labels are observation-only, not resolvable identities. UIA bounds are physical pixels; DPI is the target-window awareness value, not a monitor scale. Forge unpacks the fixed host script so external PowerShell receives a real filesystem path. Unsupported platforms and inaccessible surfaces fail closed. The host is read-only and does not accept model input. A future caller must enforce current task and screen-sharing consent, and exclude BitBot's own windows before exposing a summary to the model.

## Non-goals
This is the standalone #31 foundation, not a completed milestone: #93 must land before wiring into the ADK `read_screen` tool. Focus/structure event subscription, native Windows 11 checks, overlays and native actions are follow-ups. No copied Vani code, no raw observation logging, no new provider or API key.
