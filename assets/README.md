# assets

Shared BitBot artwork.

| File | Use |
| --- | --- |
| `bitbot-logo.png` | Source artwork (the mascot). Edit this, not the generated icons |
| `icons/bitbot.ico` | Windows app and installer icon, with 16, 24, 32, 48, 64, 128 and 256 px images |
| `icons/bitbot-<size>.png` | PNG icons at 16–512 px, for the bar, Linux builds and docs |
| `make_icons.py` | Regenerates `icons/` from the logo |

To regenerate the icons after changing the logo:

```bash
python -m pip install pillow
python assets/make_icons.py
```

The desktop build copies `bitbot.ico`, `bitbot-64.png` and `bitbot-256.png` into `apps/desktop/dist/assets`.
