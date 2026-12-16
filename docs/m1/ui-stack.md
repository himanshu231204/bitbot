# UI stack (M1)

BitBot's windows are built with open-source React tools only. The shortlist came from a directory of free React UI projects; this page records what we picked, why, and what we left out. Check a project's license file before copying anything new from it, and record it here.

## What we use

| Tool | Used for | License | Status |
| --- | --- | --- | --- |
| [React](https://react.dev) 19 | All renderer UI | MIT | In the scaffold |
| [Vite](https://vite.dev) 8 | Builds the renderer into `dist/renderer` | MIT | In the scaffold |
| [Tailwind CSS](https://tailwindcss.com) 4 | Styling, compiled to one CSS file | MIT | In the scaffold |
| [shadcn/ui](https://ui.shadcn.com) | Source components (Button, Input so far) copied into `renderer/src/components/ui`, built on Radix | MIT | In the scaffold |
| [Radix UI](https://www.radix-ui.com) (`radix-ui`) | Accessible primitives under shadcn/ui | MIT | In the scaffold |
| [lucide-react](https://lucide.dev) | Icons (shadcn/ui's default set) | ISC | In the scaffold |
| [tw-animate-css](https://github.com/Wombosvideo/tw-animate-css) | Enter and exit animations for shadcn/ui | MIT | In the scaffold |
| [prompt-kit](https://github.com/ibelick/prompt-kit) | Typed input and live transcript in the bar (#14) | MIT | Planned |
| [React Flow](https://reactflow.dev) (`@xyflow/react`) | The diagram canvas: draggable nodes, edges that stay attached (#15) | MIT | In the app (13.1.0). Not on the shortlist; picked because the canvas needs a graph editor |
| [Motion Primitives](https://motion-primitives.com) / [Motion](https://motion.dev) | Small cues: speaking indicator, sharing dot | MIT | Planned, optional |
| [Dice UI](https://github.com/sadmann7/diceui), [Origin UI](https://originui.com) | Extra controls when shadcn/ui lacks one (settings, sortable lists) | MIT | Use when needed |
| [Magic UI](https://magicui.design), [Fancy Components](https://github.com/danielpetho/fancy) | A future project website, not the app | MIT | Not in the app |

## Left out

| Tool | Why |
| --- | --- |
| React Bits, Animate UI | **MIT + Commons Clause**, which restricts selling the software. Not an open-source license; don't copy from them |
| Aceternity UI, 21st.dev | Mixed or per-component terms. Only use a component after checking its own license, and record it here |
| assistant-ui | MIT, but a full chat runtime. BitBot's state lives in Electron main, so prompt-kit's display components fit better |
| Intent UI | MIT, but built on React Aria. Mixing it with Radix gives two focus and keyboard systems |
| Tremor, tablecn, shadcn charts | Dashboards and tables. Possibly useful for M6 benchmarks, not M1 |
| Landing-page effects (spotlights, animated backgrounds) | Distracting in an always-on desktop bar |

## Rules for components

- **Copy, then own.** shadcn-style components are copied into `renderer/src/components/ui` and edited there. Pin exact versions of npm packages.
- **No inline `<style>` or remote assets.** The renderer's CSP allows scripts and styles only from the app itself. React's `style={…}` props are fine (they go through the DOM, not inline CSS). Libraries that inject `<style>` tags at run time are blocked; `npm run smoke` fails on any CSP violation.
- **Theme through tokens.** Colours live once in `renderer/src/styles.css` as shadcn/ui variables, set to the mascot's palette. Don't hard-code colours in components.
- **Accessible first.** Keep Radix's keyboard and ARIA behaviour; keep text contrast at 4.5:1 or more; respect `prefers-reduced-motion` (already handled globally in `styles.css`).
- **No network.** Components must not fetch fonts, icons or data. The renderer's `connect-src` is `'none'`.

## Adding a shadcn/ui component

The `shadcn` CLI may not work offline or behind a proxy. Either works:

```bash
cd apps/desktop/renderer
npx shadcn@latest add dialog
```

or copy the component's source from its page on ui.shadcn.com into `renderer/src/components/ui/`, change the `cn` import to `@/lib/utils`, and add the npm packages it imports with exact versions. Then run `npm run typecheck`, `npm test` and `npm run smoke` in `apps/desktop`.
