"""BitBot agent worker.

Electron main starts this worker and talks to it over newline-delimited JSON
on stdin and stdout. The worker drives one live model session and turns the
model's tool calls into proposals. Electron main decides whether to apply them.
"""

PROTOCOL_VERSION = 0
