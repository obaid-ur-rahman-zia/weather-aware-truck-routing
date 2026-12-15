"""Vercel entry point: the Python runtime serves the WSGI callable named `app`."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from config.wsgi import application as app  # noqa: E402
