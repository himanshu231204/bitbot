# Screen privacy

BitBot sends screen images only during a session you agreed to, and it holds them back while something private is in front. Electron main decides this. The worker and the model can neither turn it off nor see why sharing paused.

## What each session shares

BitBot asks at the start of every session and never remembers the answer. The question names the receiver (Google Gemini, or the Ollama model on this computer) and says whether you are sharing your whole desktop or one window. The screen and the microphone are separate choices.

The privacy pauses below apply to both. The demo session does not share the screen.

To share one window, expand the bar and pick it under **Share** before you start the session. Then:

- Only that window's image is captured and sent, even while another window is in front.
- If the window is closed, sharing stays paused until you start a new session. If it is minimized, sharing waits until you restore it. BitBot never switches to the whole desktop.
- If the window is already gone when you start, no session starts.
- BitBot reads, points, clicks and types only while the shared window is in front.
- Drawing on the screen and visual desktop control are refused, because positions in the window's image are not positions on the desktop.
- The choice is locked during a session, and a window that shows something private pauses sharing as described below.

**Pause sharing** stops images at once and leaves the session and microphone running. Ending the session withdraws the consent.

## When sharing pauses by itself

BitBot looks at the window in front (and at the shared window, if you chose one) before it takes each frame and again before the frame is sent. Sharing pauses when:

| In front | How BitBot knows | The bar says |
| --- | --- | --- |
| A focused password field | Windows UI Automation `IsPassword` on the focused control, plus the password style of classic Windows text boxes | Paused for privacy: a password field is in front |
| A banking, UPI, wallet or password-manager window | Built-in patterns on the window title, and a short list of program names | Paused for privacy: a banking or password window is in front |
| A window on your own list | Your entry is part of the title or program name, in any case | Paused for privacy: a window on your block list is in front |
| Something BitBot cannot identify | The check failed, took more than 1.5 seconds, or found no window | Paused for privacy: BitBot cannot tell which window is in front |

While sharing is paused:

- No frame is taken or sent. A frame already being taken is discarded, and so is one waiting in the queue.
- A frame is also discarded if the window in front changed while it was being taken, even to a harmless window.
- Reading the screen, pointing, drawing, clicking, typing and visual desktop control are refused. Each request to read, point, click or type looks at the window in front again first, so it does not rely on the last frame's check.
- The model is told only that the screen is paused for privacy, never which window or why.
- The microphone keeps working. Mute it if you are about to say something private.

Sharing resumes by itself once a new check comes back clean. You cannot override a privacy pause, but you can pause sharing yourself on top of it.

When you click BitBot's own bar, BitBot checks the window behind it. A window that had a focused password field stays blocked until it is in front again without one.

## Your block list

Expand the bar and choose **Windows that pause sharing**. Enter part of a window title or program name on each line, for example `Signal` or `payroll`. The list is kept as `privacy-block-list.json` in BitBot's app data folder on this computer, and is not sent anywhere. If the file is damaged, sharing stays paused until you save the list again.

## What this does not cover

Use **Pause sharing** yourself in these cases.

- **Only the window in front is checked.** With the whole desktop shared, a bank window that is visible on another monitor, or beside the window in front, is still sent.
- **Page addresses are not read.** A banking page is recognised by its title. A site whose title does not name the bank or say "banking" is missed unless you add it to your list.
- **Only a focused password field counts.** A password that is shown on the page, a field you have not clicked yet, a card number or a one-time code does not pause sharing.
- **A password field you left before starting.** BitBot learns about a password field when its window is in front. If the bar already covers it when the session starts, the field is noticed only once you return to that window.
- **Apps without UI Automation.** Some games, remote desktops, virtual machines and custom-drawn apps do not say that a field holds a password.
- **A switch shorter than one frame.** If a private window appears and disappears again while a single frame is being taken, both checks can miss it.
- **Notifications** can appear over a window that is otherwise fine.

Sharing one window does not send notifications, other windows or other monitors, so it is the safer choice when you need help with a single program.

## Why it works this way

Detection uses what Windows can answer locally in a few milliseconds: focus, title and program name. Reading browser addresses would need UI Automation access to each browser's address bar, which differs by browser and version and would mean reading more of the user's data. Looking for private content in the image would mean taking the picture first. A wrong match only pauses sharing, so the built-in patterns are broad and every failure counts as private.
