# assets

Shared BitBot artwork.

| File | Use |
| --- | --- |
| `bitbot-logo.png` | Source artwork (the mascot). Edit this, not the generated icons |
| `icons/bitbot.ico` | Windows app and installer icon, with 16, 24, 32, 48, 64, 128 and 256 px images |
| `icons/bitbot-<size>.png` | PNG icons at 16–512 px, for the bar, Linux builds and docs |
| `make_icons.py` | Regenerates `icons/` from the logo |
| `social-preview.png` | 1280x640 GitHub social preview card (mascot, name and tagline on the bar's black and mint) |
| `make_social_preview.py` | Regenerates `social-preview.png` from the logo |
| `readme-header.svg` | Centred header at the top of the main README (mascot, name and tagline; text as outlines, mascot embedded, no external files) |
| `make_readme_header.py` | Regenerates `readme-header.svg` from the logo |
| `screenshots/` | Real pictures of the app in its demo session, for the README and the site |
| `architecture.svg` | Legacy static architecture diagram (the main README now renders a Mermaid diagram instead) |
| `make_architecture.py` | Regenerates `architecture.svg`; standard library only |

To regenerate the icons after changing the logo:

```bash
python -m pip install pillow
python assets/make_icons.py
```

The desktop build copies `bitbot.ico`, `bitbot-64.png` and `bitbot-256.png` into `apps/desktop/dist/assets`.

To regenerate the social preview after changing the logo or its wording:

```bash
python -m pip install pillow
python assets/make_social_preview.py
```

The script uses Segoe UI where it is installed, then Inter, then DejaVu Sans. GitHub has no API for the social preview, so a maintainer uploads `social-preview.png` under the repository's **Settings → General → Social preview**.

To regenerate the README header after changing the logo or its wording:

```bash
python -m pip install pillow fonttools
python assets/make_readme_header.py
```

It needs the [Inter](https://rsms.me/inter/) font installed and falls back to DejaVu Sans. The text is turned into outlines, so the SVG looks the same in every browser.

To regenerate the README architecture diagram (`architecture.svg`) after changing it:

```bash
python assets/make_architecture.py
```
