# apps/desktop/overlay

Transparent, click-through Windows overlay for pointers, arrows, boxes, labels and the visible action ring. Each annotation refers to a captured frame ID and the current window geometry. Clear temporary annotations on completion, navigation or Stop. Rendering lives here; app editing stays in separate tools.

## Implementation status

Landed (#30): `show_annotation` re-resolves the control in Electron main against a fresh UI Automation read (`UiaReader.resolve`) and only then shows a red ring with the label in this click-through window; a stale or replaced control shows nothing and drops the snapshot. `clear_annotations` hides the ring, and main clears it on Stop, new task, completion, pause and session end. The ring page is built locally as a data URL — no remote content.

Still open: the first end-to-end guidance check uses the VS Code Terminal menu in [#34](https://github.com/himanshu231204/bitbot/issues/34), with stale-frame rejection tracked in [#33](https://github.com/himanshu231204/bitbot/issues/33). [#78](https://github.com/himanshu231204/bitbot/issues/78) tracks the separate native click acceptance test, including post-click verification and Stop. Multi-monitor ring placement at non-100% DPI scaling still needs a hardware check.
