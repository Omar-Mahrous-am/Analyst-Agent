import os
import sqlite3
from pathlib import Path
from uuid import UUID, uuid4

from fastapi import APIRouter, File, Header, HTTPException, UploadFile

router = APIRouter()

UPLOAD_DIR = Path("temporary_databases")
UPLOAD_DIR.mkdir(exist_ok=True)

ALLOWED_EXTENSIONS = {".db", ".sqlite", ".sqlite3"}
MAX_SIZE = 50 * 1024 * 1024  # 50 MB
SQLITE_HEADER = b"SQLite format 3\x00"


@router.post("/upload-database")
async def upload_database(
    file: UploadFile = File(...),
    x_api_key: str | None = Header(None),
):
    # Authentication
    api_key = os.environ.get("UPLOAD_API_KEY")
    if not api_key or x_api_key != api_key:
        raise HTTPException(401, "Unauthorized")

    # Extension
    extension = Path(file.filename or "").suffix.lower()
    if extension not in ALLOWED_EXTENSIONS:
        raise HTTPException(400, "Unsupported database format")

    # Size limit
    content = await file.read(MAX_SIZE + 1)
    if len(content) > MAX_SIZE:
        raise HTTPException(413, "File too large")

    # Content validation
    if not content.startswith(SQLITE_HEADER):
        raise HTTPException(400, "File is not a valid SQLite database")

    file_id = str(uuid4())
    (UPLOAD_DIR / f"{file_id}{extension}").write_bytes(content)

    return {"file_id": file_id, "filename": file.filename, "status": "uploaded"}


def get_session_db(file_id: str) -> Path:
    try:
        UUID(file_id)  
    except ValueError:
        raise HTTPException(404, "Session not found")
    matches = list(UPLOAD_DIR.glob(f"{file_id}.*"))
    if not matches:
        raise HTTPException(404, "Session not found")
    return matches[0]


def read_schema(db_path) -> str:
    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    rows = conn.execute("SELECT sql FROM sqlite_master WHERE type='table'").fetchall()
    conn.close()
    return "\n".join(r[0] for r in rows if r[0])


def delete_uploaded_file(file_id: str):
    UUID(file_id)
    for path in UPLOAD_DIR.glob(f"{file_id}.*"):
        path.unlink(missing_ok=True)