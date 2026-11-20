import asyncio
import base64
import requests
from io import BytesIO
from pathlib import Path
from uuid import uuid4

from PIL import Image

from config import CLOUDFLARE_ACCOUNT_ID,  CLOUDFLARE_API_TOKEN


OUTPUT_DIR = Path(__file__).resolve().parents[1] / "generated_files"
OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
MODEL = "@cf/black-forest-labs/flux-1-schnell"

def generate_image_sync(prompt: str) -> Path:

    url ="https://api.cloudflare.com/client/v4/accounts/" f"{CLOUDFLARE_ACCOUNT_ID}/ai/run/{MODEL}"
    response = requests.post(
        url,
        headers={
            "Authorization": f"Bearer {CLOUDFLARE_API_TOKEN}"
        },
        json={
            "prompt": prompt,
            "steps": 4
        },
        timeout=180
    )
    response.raise_for_status()
    # Support both binary and JSON/Base64 responses.
    content_type = response.headers.get("Content-Type", "")

    if "application/json" in content_type:
        data = response.json()
        image_base64 = data.get("result", {}).get("image")
        if not image_base64:
            raise RuntimeError(
                f"Cloudflare returned no image: {data}"
            )
        image_bytes = base64.b64decode(image_base64)
    else:
        image_bytes = response.content

    # Validate image and determine its actual format.
    with Image.open(BytesIO(image_bytes)) as image:
        image.verify()

    with Image.open(BytesIO(image_bytes)) as image:
        image_format = image.format.lower()
        extension = {
            "jpeg": ".jpg",
            "png": ".png",
            "webp": ".webp"
        }.get(image_format)
        if not extension:
            raise RuntimeError(
                f"Unsupported image format: {image_format}"
            )
        path = OUTPUT_DIR / f"{uuid4().hex}{extension}"
        image.save(path)
    return path


async def generate_image(prompt: str) -> Path:
    return await asyncio.to_thread( generate_image_sync,  prompt )
