"""Build BitBot's GitHub social preview image from assets/bitbot-logo.png.

    python assets/make_social_preview.py

Needs Pillow (python -m pip install pillow). Writes assets/social-preview.png
at 1280x640, GitHub's recommended size, using the desktop bar's colours from
apps/desktop/renderer/src/styles.css. Text uses Segoe UI where installed (the
app's font), then Inter, then DejaVu Sans. Rerun after changing the logo or the
wording and commit the result. Upload it under the repository's Settings,
General, Social preview.
"""

from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

HERE = Path(__file__).resolve().parent
SOURCE = HERE / "bitbot-logo.png"
OUT = HERE / "social-preview.png"

WIDTH, HEIGHT = 1280, 640
SCALE = 2  # draw at 2x, then downsample for smooth edges

# Desktop bar palette (apps/desktop/renderer/src/styles.css)
BACKGROUND = (0, 0, 0)
FOREGROUND = (232, 243, 239)  # --foreground #e8f3ef
MINT = (110, 240, 180)  # --primary #6ef0b4
MUTED = (157, 179, 171)  # --muted-foreground #9db3ab
SECONDARY = (20, 20, 20)  # --secondary #141414
BORDER = (44, 44, 44)

TITLE = "BitBot"
EYEBROW = "OPEN SOURCE  ·  WINDOWS"
TAGLINE = ["Voice-first desktop", "assistant for Windows"]
BODY = ["Speak a goal. BitBot answers out loud,", "then points, draws or clicks for you."]
PILLS = ["MIT licensed", "Early stage", "Contributors welcome"]
REPO = "github.com/himanshu231204/bitbot"

FONTS = {
    "bold": [
        "seguisb.ttf",
        "segoeuib.ttf",
        "Inter-Bold.otf",
        "Inter-Bold.ttf",
        "DejaVuSans-Bold.ttf",
    ],
    "semibold": ["seguisb.ttf", "Inter-SemiBold.otf", "Inter-SemiBold.ttf", "DejaVuSans-Bold.ttf"],
    "regular": ["segoeui.ttf", "Inter-Regular.otf", "Inter-Regular.ttf", "DejaVuSans.ttf"],
}
FONT_DIRS = [
    Path("C:/Windows/Fonts"),
    Path("/usr/share/fonts/opentype/inter"),
    Path("/usr/share/fonts/truetype/dejavu"),
    Path("/Library/Fonts"),
]


def font(weight: str, size: int) -> ImageFont.FreeTypeFont:
    """Load the first available font for a weight, at the 2x drawing size."""
    for name in FONTS[weight]:
        for candidate in [name, *(d / name for d in FONT_DIRS)]:
            try:
                return ImageFont.truetype(str(candidate), size * SCALE)
            except OSError:
                continue
    raise SystemExit(f"no {weight} font found; install Segoe UI, Inter or DejaVu Sans")


def s(value: float) -> int:
    return round(value * SCALE)


def mascot(size: int) -> Image.Image:
    """Crop the logo to the visible mascot and fit it in a square, like make_icons.py."""
    image = Image.open(SOURCE).convert("RGBA")
    image = image.crop(image.getbbox() or (0, 0, *image.size))
    side = max(image.size)
    canvas = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    canvas.paste(image, ((side - image.width) // 2, (side - image.height) // 2))
    return canvas.resize((size, size), Image.LANCZOS)


def glow(center: tuple[int, int], radius: int, alpha: int) -> Image.Image:
    """A soft mint halo behind the mascot."""
    layer = Image.new("RGBA", (s(WIDTH), s(HEIGHT)), (0, 0, 0, 0))
    draw = ImageDraw.Draw(layer)
    cx, cy = center
    draw.ellipse((cx - radius, cy - radius, cx + radius, cy + radius), fill=(*MINT, alpha))
    return layer.filter(ImageFilter.GaussianBlur(radius * 0.45))


def main() -> None:
    image = Image.new("RGBA", (s(WIDTH), s(HEIGHT)), (*BACKGROUND, 255))

    # Mascot on the left, inside a 64 px safe margin
    logo_size = s(400)
    logo_center = (s(330), s(HEIGHT / 2))
    image.alpha_composite(glow(logo_center, s(230), 70))
    image.alpha_composite(
        mascot(logo_size), (logo_center[0] - logo_size // 2, logo_center[1] - logo_size // 2)
    )

    draw = ImageDraw.Draw(image)
    x = s(600)
    y = s(112)

    eyebrow = font("semibold", 22)
    draw.text((x, y), EYEBROW, font=eyebrow, fill=MINT)
    y += s(40)

    title = font("bold", 104)
    draw.text((x, y), TITLE, font=title, fill=FOREGROUND)
    y += s(124)

    tagline = font("semibold", 36)
    for line in TAGLINE:
        draw.text((x, y), line, font=tagline, fill=FOREGROUND)
        y += s(46)
    y += s(14)

    body = font("regular", 24)
    for line in BODY:
        draw.text((x, y), line, font=body, fill=MUTED)
        y += s(34)
    y += s(30)

    pill = font("semibold", 20)
    px = x
    for label in PILLS:
        left, top, right, bottom = draw.textbbox((0, 0), label, font=pill)
        w, h = right - left, bottom - top
        pad_x, pad_y = s(16), s(10)
        box = (px, y, px + w + 2 * pad_x, y + h + 2 * pad_y)
        draw.rounded_rectangle(box, radius=s(999), fill=SECONDARY, outline=BORDER, width=s(1.5))
        draw.text((px + pad_x - left, y + pad_y - top), label, font=pill, fill=FOREGROUND)
        px = box[2] + s(12)

    repo = font("regular", 18)
    left, _, right, _ = draw.textbbox((0, 0), REPO, font=repo)
    draw.text((s(WIDTH - 64) - (right - left), s(HEIGHT - 56)), REPO, font=repo, fill=MUTED)

    final = image.convert("RGB").resize((WIDTH, HEIGHT), Image.LANCZOS)
    final.save(OUT, optimize=True)
    print(f"wrote {OUT.name} ({WIDTH}x{HEIGHT}, {OUT.stat().st_size // 1024} KB)")


if __name__ == "__main__":
    main()
