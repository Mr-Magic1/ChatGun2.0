from pathlib import Path
from uuid import uuid4

OUTPUT_DIR = Path(__file__).resolve().parents[1] / "generated"


def new_path(extension: str) -> Path:
    OUTPUT_DIR.mkdir(exist_ok=True)
    return OUTPUT_DIR / f"{uuid4().hex}.{extension}"
