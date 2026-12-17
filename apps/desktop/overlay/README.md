# apps/desktop/overlay

Transparent, click-through Windows overlay for pointers, arrows, boxes, labels and the visible action ring. Each annotation refers to a captured frame ID and the current window geometry. Clear temporary annotations on completion, navigation or Stop. Rendering lives here; app editing stays in separate tools.

## Implementation status

The overlay is planned in [#30](https://github.com/himanshu231204/bitbot/issues/30). The first end-to-end guidance check uses the VS Code Terminal menu in [#34](https://github.com/himanshu231204/bitbot/issues/34), with stale-frame rejection tracked in [#33](https://github.com/himanshu231204/bitbot/issues/33). [#78](https://github.com/himanshu231204/bitbot/issues/78) tracks the separate native click acceptance test, including post-click verification and Stop.
