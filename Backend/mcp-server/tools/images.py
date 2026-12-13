import base64
import os

import requests

from tools.output import new_path

MODEL = "@cf/black-forest-labs/flux-1-schnell"


def create(prompt: str):
    account, token = os.getenv("CLOUDFLARE_ACCOUNT_ID"), os.getenv("CLOUDFLARE_API_TOKEN")
    if not account or not token:
        raise ValueError("Cloudflare credentials are missing in mcp-server/.env")

    response = requests.post(
        f"https://api.cloudflare.com/client/v4/accounts/{account}/ai/run/{MODEL}",
        headers={"Authorization": f"Bearer {token}"},
        json={"prompt": prompt[:2048], "steps": 4},
        timeout=180,
    )
    response.raise_for_status()
    data = response.json()
    image_b64 = (data.get("result") or {}).get("image")
    if not image_b64:
        raise RuntimeError(f"Cloudflare returned no image: {data}")
    path = new_path("jpg")
    path.write_bytes(base64.b64decode(image_b64))
    return path
