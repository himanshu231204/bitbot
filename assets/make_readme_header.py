"""Build the README header, assets/readme-header.svg, from assets/bitbot-logo.png.

    python assets/make_readme_header.py

Needs Pillow and fontTools (python -m pip install pillow fonttools) and the
Inter font (https://rsms.me/inter/, falls back to DejaVu Sans). The text is
converted to outlines and the mascot is embedded as a PNG, so the SVG needs no
fonts, scripts or external files and renders the same on GitHub in every
browser. Colours come from the desktop bar (apps/desktop/renderer/src/styles.css).
Rerun after changing the logo or the wording and commit the result.
"""

import base64
import io
from pathlib import Path
from xml.sax.saxutils import escape

from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont
from PIL import Image

HERE = Path(__file__).resolve().parent
SOURCE = HERE / "bitbot-logo.png"
OUT = HERE / "readme-header.svg"

WIDTH, HEIGHT = 1200, 470
MASCOT = 196  # displayed size; embedded at 1.5x, sharp on high-DPI screens at README width

# Desktop bar palette (apps/desktop/renderer/src/styles.css)
BACKGROUND = "#000000"
FOREGROUND = "#e8f3ef"  # --foreground
MINT = "#6ef0b4"  # --primary
MUTED = "#9db3ab"  # --muted-foreground
BORDER = "#1f2a26"

EYEBROW = "OPEN SOURCE  ·  VOICE-FIRST  ·  WINDOWS"
TITLE = "BitBot"
TAGLINE = "Voice-first desktop assistant for Windows"
BODY = "Speak a goal. BitBot answers out loud, then points, draws or clicks for you."

FONTS = {
    "bold": ["Inter-Bold.otf", "Inter-Bold.ttf", "DejaVuSans-Bold.ttf"],
    "semibold": ["Inter-SemiBold.otf", "Inter-SemiBold.ttf", "DejaVuSans-Bold.ttf"],
    "regular": ["Inter-Regular.otf", "Inter-Regular.ttf", "DejaVuSans.ttf"],
}
FONT_DIRS = [
    Path("/usr/share/fonts/opentype/inter"),
    Path("/usr/share/fonts/truetype/inter"),
    Path("/usr/share/fonts/truetype/dejavu"),
    Path.home() / "AppData/Local/Microsoft/Windows/Fonts",
    Path("C:/Windows/Fonts"),
    Path.home() / "Library/Fonts",
    Path("/Library/Fonts"),
]


def load_font(weight: str) -> TTFont:
    for name in FONTS[weight]:
        for folder in FONT_DIRS:
            if (folder / name).exists():
                return TTFont(folder / name)
    raise SystemExit(f"no {weight} font found; install Inter or DejaVu Sans")


def text_path(font: TTFont, text: str, size: float, tracking: float = 0.0) -> tuple[str, float]:
    """Return an SVG path for one line of text drawn from x=0 on the baseline, and its width."""
    glyphs = font.getGlyphSet()
    cmap = font.getBestCmap()
    advances = font["hmtx"].metrics
    scale = size / font["head"].unitsPerEm
    pen = SVGPathPen(glyphs)
    x = 0.0
    for char in text:
        name = cmap.get(ord(char), ".notdef")
        # flip y: font units point up, SVG points down
        glyphs[name].draw(TransformPen(pen, (scale, 0, 0, -scale, x, 0)))
        x += advances[name][0] * scale + tracking
    return pen.getCommands(), x - tracking


def centred(
    font: TTFont, text: str, size: float, y: float, fill: str, tracking: float = 0.0
) -> str:
    d, width = text_path(font, text, size, tracking)
    x = (WIDTH - width) / 2
    return f'<path transform="translate({x:.1f} {y})" fill="{fill}" d="{d}"/>'


def mascot_data_uri() -> str:
    image = Image.open(SOURCE).convert("RGBA")
    image = image.crop(image.getbbox() or (0, 0, *image.size))
    side = max(image.size)
    square = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    square.paste(image, ((side - image.width) // 2, (side - image.height) // 2))
    square = square.resize((MASCOT * 3 // 2, MASCOT * 3 // 2), Image.LANCZOS)
    buffer = io.BytesIO()
    square.save(buffer, format="PNG", optimize=True)
    return "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")


def main() -> None:
    bold, semibold, regular = load_font("bold"), load_font("semibold"), load_font("regular")
    mascot_x = (WIDTH - MASCOT) / 2
    svg = f"""<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="{WIDTH}" height="{HEIGHT}" viewBox="0 0 {WIDTH} {HEIGHT}" role="img" aria-labelledby="title desc">
<title id="title">BitBot</title>
<desc id="desc">{escape(f"{TAGLINE}. {BODY}")}</desc>
<defs>
<radialGradient id="glow" cx="50%" cy="34%" r="42%">
<stop offset="0" stop-color="{MINT}" stop-opacity="0.26"/>
<stop offset="0.55" stop-color="{MINT}" stop-opacity="0.06"/>
<stop offset="1" stop-color="{MINT}" stop-opacity="0"/>
</radialGradient>
<linearGradient id="rule" x1="0" x2="1" y1="0" y2="0">
<stop offset="0" stop-color="{MINT}" stop-opacity="0"/>
<stop offset="0.5" stop-color="{MINT}" stop-opacity="0.7"/>
<stop offset="1" stop-color="{MINT}" stop-opacity="0"/>
</linearGradient>
</defs>
<rect x="0.5" y="0.5" width="{WIDTH - 1}" height="{HEIGHT - 1}" rx="28" fill="{BACKGROUND}" stroke="{BORDER}"/>
<rect x="0" y="0" width="{WIDTH}" height="{HEIGHT}" rx="28" fill="url(#glow)"/>
<image x="{mascot_x:.1f}" y="36" width="{MASCOT}" height="{MASCOT}" xlink:href="{mascot_data_uri()}"/>
{centred(semibold, EYEBROW, 15, 262, MINT, tracking=1.6)}
{centred(bold, TITLE, 78, 344, FOREGROUND)}
<rect x="{WIDTH / 2 - 160}" y="366" width="320" height="1.5" fill="url(#rule)"/>
{centred(semibold, TAGLINE, 26, 404, FOREGROUND)}
{centred(regular, BODY, 18, 436, MUTED)}
</svg>
"""
    OUT.write_text(svg, encoding="utf-8")
    print(f"wrote {OUT.name} ({OUT.stat().st_size // 1024} KB)")


if __name__ == "__main__":
    main()
