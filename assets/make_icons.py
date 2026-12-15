"""Build BitBot's app icons from assets/bitbot-logo.png.

    python assets/make_icons.py

Needs Pillow (python -m pip install pillow). Writes assets/icons/: PNGs at
the usual sizes and bitbot.ico for Windows (16 to 256 px). Rerun after
changing the logo and commit the results.
"""

from pathlib import Path

from PIL import Image

HERE = Path(__file__).resolve().parent
SOURCE = HERE / "bitbot-logo.png"
OUT = HERE / "icons"
PNG_SIZES = [16, 24, 32, 48, 64, 128, 256, 512]
ICO_SIZES = [16, 24, 32, 48, 64, 128, 256]


def square(image: Image.Image) -> Image.Image:
    """Crop to the visible mascot, then centre it on a transparent square."""
    image = image.convert("RGBA")
    box = image.getbbox() or (0, 0, *image.size)
    image = image.crop(box)
    side = max(image.size)
    canvas = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    canvas.paste(image, ((side - image.width) // 2, (side - image.height) // 2))
    return canvas


def main() -> None:
    OUT.mkdir(exist_ok=True)
    base = square(Image.open(SOURCE))
    for size in PNG_SIZES:
        base.resize((size, size), Image.LANCZOS).save(OUT / f"bitbot-{size}.png", optimize=True)
    base.resize((256, 256), Image.LANCZOS).save(OUT / "bitbot.ico", sizes=[(s, s) for s in ICO_SIZES])
    print(f"wrote {len(PNG_SIZES)} PNGs and bitbot.ico to {OUT}")


if __name__ == "__main__":
    main()
