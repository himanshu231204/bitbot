# BitBot brand guide

Use this for the README, the site, the app, release notes and posts, so BitBot looks and sounds like one thing.

## Name

Write **BitBot**, one word with two capitals. The app is "BitBot Desktop" only where it needs to be told apart. The repository is `bitbot`.

## Lines

| Use | Text |
| --- | --- |
| Tagline | Voice-first desktop assistant for Windows |
| One sentence | Speak a goal. BitBot answers out loud, then points, draws or clicks for you. |
| Promise | Say it in English, Hindi or Hinglish. BitBot shows you, or does it, and asks before anything that matters. |
| How it stays safe | The model only proposes. The app decides. |

## Logo

The mascot is the logo. The source is [`assets/bitbot-logo.png`](../assets/bitbot-logo.png), and [`assets/README.md`](../assets/README.md) says how each other size is made.

- Show it on black, with clear space of at least a quarter of its width.
- Do not recolour, stretch, crop or redraw it, or put it on a busy picture.
- Do not use it in a way that suggests BitBot made or endorses another product.

## Colours

These come from [`styles.css`](../apps/desktop/renderer/src/styles.css). Change them there first.

| Name | Value | Use |
| --- | --- | --- |
| Black | `#000000` | Background |
| Panel | `#141414` | Raised surfaces |
| Line | `#262626` | Borders |
| Text | `#e8f3ef` | Text and headings |
| Quiet text | `#9db3ab` | Explanations |
| Mint | `#6ef0b4` | The one accent: the main action, focus, and what BitBot points at |
| Red | `#ff6b6b` | Stop and errors only |

BitBot is dark only. Text on mint is black. Use mint for one thing at a time.

## Type

Segoe UI, then the system's own font. No web fonts, so nothing is fetched. Headings are semibold in sentence case. Code uses the system's monospace font.

## Voice

- **Plain.** "BitBot could not save the key", not "Oops! Something went wrong".
- **Short.** Say what happened, then what to do.
- **Honest.** Say "built" for code, "tested in CI" for automated tests, and "checked on Windows" only with a recorded run. Keep measured numbers apart from targets.
- **In the user's words.** Examples may mix Hindi and English the way people speak: "Mic se model tak ka flow draw karo".

Do not write "#1", "fastest", "fully secure" or "human-level". Do not claim something about another product without a link and a date.

## Pictures

Use real screenshots with made-up content, never a real inbox, name or key. Say when a picture shows the demo session. Label a drawing or animation of the app as an illustration. Every picture needs alt text.
