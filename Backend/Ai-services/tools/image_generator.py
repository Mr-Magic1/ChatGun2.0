import asyncio
import base64
import requests
from io import BytesIO
from pathlib import Path
from uuid import uuid4

from PIL import Image

from config import CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN


OUTPUT_DIR = Path(__file__).resolve().parents[1] / "generated_files"
OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
MODEL = "@cf/black-forest-labs/flux-1-schnell"


def generate_image_sync(prompt: str) -> Path:
    clean_prompt = (prompt or "").strip()
    if not clean_prompt:
        raise ValueError("Image prompt cannot be empty")
    if not CLOUDFLARE_ACCOUNT_ID or not CLOUDFLARE_API_TOKEN:
        raise ValueError("CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN must be configured")

    url = f"https://api.cloudflare.com/client/v4/accounts/{CLOUDFLARE_ACCOUNT_ID}/ai/run/{MODEL}"
    response = requests.post(
        url,
        headers={
            "Authorization": f"Bearer {CLOUDFLARE_API_TOKEN}"
        },
        json={
            "prompt": clean_prompt,
            "steps": 4
        },
        timeout=180
    )
    if not response.ok:
        raise RuntimeError(
            f"Cloudflare image API error ({response.status_code}): {response.text}"
        )

    # Support both binary and JSON/Base64 responses.
    content_type = response.headers.get("Content-Type", "").lower()

    if "application/json" in content_type:
        data = response.json()
        if data.get("success") is False:
            raise RuntimeError(f"Cloudflare image generation failed: {data.get('errors') or data}")
        result = data.get("result") or {}
        image_base64 = result.get("image")
        if not image_base64:
            raise RuntimeError(f"Cloudflare returned no image: {data}")
        if "," in image_base64 and image_base64.startswith("data:"):
            image_base64 = image_base64.split(",", 1)[1]
        image_bytes = base64.b64decode(image_base64)
    else:
        image_bytes = response.content

    if not image_bytes:
        raise RuntimeError("Cloudflare returned empty image bytes")

    # Validate image and determine its actual format.
    with Image.open(BytesIO(image_bytes)) as image:
        image.verify()

    with Image.open(BytesIO(image_bytes)) as image:
        image_format = (image.format or "").lower()
        extension = {
            "jpeg": ".jpg",
            "jpg": ".jpg",
            "png": ".png",
            "webp": ".webp",
        }.get(image_format)
        if not extension:
            raise RuntimeError(f"Unsupported image format: {image_format or 'unknown'}")

        path = OUTPUT_DIR / f"{uuid4().hex}{extension}"
        if extension == ".jpg" and image.mode not in ("RGB", "L"):
            image = image.convert("RGB")
        image.save(path)

    return path


async def generate_image(prompt: str) -> Path:
    return await asyncio.to_thread(generate_image_sync, prompt)
