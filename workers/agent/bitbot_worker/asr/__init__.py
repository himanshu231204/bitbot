"""Optional speech recognition on this machine (#96, #97).

Off unless the user points the worker at a model folder. It turns mic audio
into user transcripts that Electron main checks for stop words and complete
commands. It proposes nothing and stores nothing.
"""

from .base import Hypothesis, Recognizer, Unavailable
from .runner import LocalRecognition

__all__ = ["Hypothesis", "LocalRecognition", "Recognizer", "Unavailable"]
