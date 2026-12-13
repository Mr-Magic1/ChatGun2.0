"""ChatGun tool server. Add a tool by writing a function in tools/ and registering it here."""
from pathlib import Path
from typing import Literal, TypedDict

from dotenv import load_dotenv
from mcp.server.fastmcp import FastMCP

load_dotenv(Path(__file__).with_name(".env"))

from tools import documents, images  # noqa: E402 (needs .env loaded first)

mcp = FastMCP("chatgun-tools")


class ToolFile(TypedDict):
    path: str
    title: str
    file_type: str
    mime_type: str


@mcp.tool()
def create_document(format: Literal["pdf", "docx", "pptx"], title: str, markdown: str) -> ToolFile:
    """Create a PDF, Word or PowerPoint file from Markdown."""
    path = documents.create(format, title, markdown)
    return ToolFile(path=str(path), title=title, file_type=format, mime_type=documents.MIME[format])


@mcp.tool()
def create_image(prompt: str, title: str) -> ToolFile:
    """Generate an image from a text prompt."""
    path = images.create(prompt)
    return ToolFile(path=str(path), title=title, file_type="jpg", mime_type="image/jpeg")


if __name__ == "__main__":
    mcp.run()  # stdio: never print() to stdout in this process
