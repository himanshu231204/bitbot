"""Build the README architecture diagram, assets/architecture.svg.

    python assets/make_architecture.py

Needs only the Python standard library. Solid boxes are parts that exist in the
repository today; dashed boxes are planned (see ROADMAP.md). Colours come from
the desktop bar (apps/desktop/renderer/src/styles.css), like the README header.
Rerun after changing the diagram and commit the result.
"""

from pathlib import Path
from xml.sax.saxutils import escape

OUT = Path(__file__).resolve().parent / "architecture.svg"

WIDTH, HEIGHT = 1600, 900

# Desktop bar palette (apps/desktop/renderer/src/styles.css)
BACKGROUND = "#000000"
FOREGROUND = "#e8f3ef"
MINT = "#6ef0b4"
MUTED = "#9db3ab"
BORDER = "#1f2a26"
PANEL = "#08110e"
FONT = "Inter, 'Segoe UI', Helvetica, Arial, sans-serif"
MONO = "'JetBrains Mono', Consolas, 'DejaVu Sans Mono', monospace"


def text(x, y, value, size=20, fill=FOREGROUND, weight=400, anchor="start", font=FONT):
    return (
        f'<text x="{x}" y="{y}" font-family="{font}" font-size="{size}" '
        f'font-weight="{weight}" fill="{fill}" text-anchor="{anchor}">{escape(value)}</text>'
    )


def box(x, y, w, h, title, path, lines, planned=False, accent=MINT):
    dash = ' stroke-dasharray="10 8"' if planned else ""
    stroke = MUTED if planned else accent
    parts = [
        f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="18" fill="{PANEL}" '
        f'stroke="{stroke}" stroke-width="2.5"{dash}/>',
        text(x + 24, y + 42, title, size=26, weight=700),
    ]
    if path:
        parts.append(text(x + 24, y + 70, path, size=17, fill=MUTED, font=MONO))
    top = y + 108 if path else y + 84
    for i, line in enumerate(lines):
        parts.append(text(x + 24, top + i * 30, line, size=19))
    return "\n".join(parts)


def arrow(x1, y1, x2, y2, label="", planned=False, label_dy=-12, both=False):
    dash = ' stroke-dasharray="10 8"' if planned else ""
    colour = MUTED if planned else MINT
    start = ' marker-start="url(#head-start)"' if both else ""
    end = "url(#head-planned)" if planned else "url(#head)"
    parts = [
        f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" stroke="{colour}" '
        f'stroke-width="3"{dash}{start} marker-end="{end}"/>'
    ]
    if label:
        mx, my = (x1 + x2) / 2, (y1 + y2) / 2 + label_dy
        parts.append(text(mx, my, label, size=15, fill=MUTED, anchor="middle"))
    return "\n".join(parts)


def build():
    defs = f"""<defs>
<marker id="head" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto">
<path d="M0 0 L10 5 L0 10 z" fill="{MINT}"/></marker>
<marker id="head-start" viewBox="0 0 10 10" refX="1" refY="5" markerWidth="7" markerHeight="7" orient="auto">
<path d="M10 0 L0 5 L10 10 z" fill="{MINT}"/></marker>
<marker id="head-planned" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto">
<path d="M0 0 L10 5 L0 10 z" fill="{MUTED}"/></marker>
</defs>"""
    body = [
        f'<rect x="0.5" y="0.5" width="{WIDTH - 1}" height="{HEIGHT - 1}" rx="28" '
        f'fill="{BACKGROUND}" stroke="{BORDER}"/>',
        text(60, 78, "How BitBot fits together", size=38, weight=800),
        text(
            60,
            114,
            "Electron main is in charge: the model only proposes, the desktop decides.",
            size=21,
            fill=MUTED,
        ),
        # You
        box(
            60,
            170,
            210,
            300,
            "You",
            "",
            ["Speak (open mic)", "Share the screen", "Type a request", "Press Stop"],
        ),
        # Electron main
        box(
            400,
            170,
            410,
            300,
            "Electron main",
            "apps/desktop",
            [
                "Bar: start, mute, Stop, typing",
                "Desktop capture, up to 1 fps",
                "Mic capture, 16 kHz, 100 ms",
                "Checks every worker message",
                "Drops results from old tasks",
            ],
        ),
        # Worker
        box(
            940,
            170,
            290,
            300,
            "Python worker",
            "workers/agent",
            [
                "Google ADK",
                "Fake session for tests",
                "Gemini Live adapter",
                "Proposes diagrams",
                "and actions",
            ],
        ),
        # Gemini Live
        box(
            1330,
            170,
            210,
            300,
            "Gemini Live",
            "Google's API",
            ["Hears audio", "Sees frames", "Speaks back", "Calls tools"],
        ),
        # Planned row
        box(
            400,
            540,
            410,
            180,
            "Overlay and canvas",
            "apps/desktop/overlay",
            ["Point, ring and label on screen", "Editable diagram canvas"],
            planned=True,
        ),
        box(
            860,
            540,
            370,
            180,
            "Actions and connectors",
            "packages/integrations",
            ["Windows apps, browser, PowerShell", "Gmail and Buffer through MCP"],
            planned=True,
        ),
        # Contracts band
        f'<rect x="400" y="760" width="830" height="70" rx="16" fill="{PANEL}" '
        f'stroke="{MINT}" stroke-width="2"/>',
        text(424, 803, "Shared contracts", size=22, weight=700),
        text(
            620,
            803,
            "packages/contracts: JSON Schemas both sides check",
            size=17,
            fill=MUTED,
            font=MONO,
        ),
        # Arrows
        arrow(270, 280, 400, 280, "audio, frames"),
        arrow(400, 370, 270, 370, "transcript, status"),
        arrow(810, 280, 940, 280, "JSON lines", both=True),
        arrow(810, 370, 940, 370, "media socket", both=True),
        arrow(1230, 320, 1330, 320, "live", both=True),
        arrow(605, 470, 605, 540, "", planned=True),
        arrow(760, 470, 900, 540, "", planned=True),
        # Legend
        f'<line x1="1300" y1="590" x2="1360" y2="590" stroke="{MINT}" stroke-width="3"/>',
        text(1375, 597, "built", size=19),
        f'<line x1="1300" y1="635" x2="1360" y2="635" stroke="{MUTED}" stroke-width="3" '
        'stroke-dasharray="10 8"/>',
        text(1375, 642, "planned", size=19),
        text(1300, 690, "Roadmap: ROADMAP.md", size=17, fill=MUTED),
    ]
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{WIDTH}" height="{HEIGHT}" '
        f'viewBox="0 0 {WIDTH} {HEIGHT}" role="img" '
        'aria-label="BitBot architecture: you speak and share the screen with the Electron app, '
        "which talks to a Python worker over JSON lines and a media socket; the worker talks "
        'to Gemini Live. Overlay, actions and connectors are planned.">\n'
        f"<title>How BitBot fits together</title>\n{defs}\n" + "\n".join(body) + "\n</svg>\n"
    )


if __name__ == "__main__":
    OUT.write_text(build(), encoding="utf-8")
    print(f"Wrote {OUT}")
