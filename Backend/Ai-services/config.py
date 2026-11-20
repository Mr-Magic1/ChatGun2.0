import os
from dotenv import load_dotenv
load_dotenv()
GOOGLE_API_KEY = os.getenv("GOOGLE_API_KEY")
CLOUDFLARE_API_TOKEN = os.getenv("CLOUDFLARE_API_TOKEN")
CLOUDFLARE_ACCOUNT_ID = os.getenv("CLOUDFLARE_ACCOUNT_ID")
if not GOOGLE_API_KEY:
    raise ValueError("GOOGLE_API_KEY is missing")


""""
import os is used in Python to interact with the operating system (OS).

It provides functions to work with files, folders, environment variables, and system paths.
"""