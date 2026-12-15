# apps/desktop/renderer

Implement the voice bar, editable diagram canvas and visible action feedback. Subscribe to task events through preload and send user edits or Stop requests through the same bridge.

Rules and the IPC how-to: [docs/m1/architecture.md](../../../docs/m1/architecture.md).

The bar is React, built by Vite (`vite.config.mts`) with Tailwind CSS and shadcn/ui components in `src/components/ui`. Theme tokens are in `src/styles.css`. See [docs/m1/ui-stack.md](../../../docs/m1/ui-stack.md) before adding a UI library or component.
