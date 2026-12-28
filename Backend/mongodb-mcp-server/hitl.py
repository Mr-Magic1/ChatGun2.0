"""Compatibility re-export shim pointing to the shared Action Firewall package."""
import sys
from pathlib import Path

BACKEND_DIR = str(Path(__file__).resolve().parents[1])
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

from shared.hitl_firewall import *  # noqa: F401, F403, E402
