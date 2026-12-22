# Site page

A single static page about BitBot. It has no build step, cookies, trackers or outside files, and follows the [brand guide](../docs/brand.md).

Look at it locally from the repository root:

```bash
python -m http.server 8000 --directory site
```

Then open http://localhost:8000. To publish it, copy the contents of this folder to any static host. Nothing in this repository publishes it.

Keep its claims in step with [What works today](../README.md#what-works-today). `img/` holds copies of files from `assets/`, so the folder works on its own; `tests/repo/site.test.mjs` checks that they match.
