import os
import json
from pathlib import Path
from fastapi import APIRouter, HTTPException, status
from fastapi.responses import StreamingResponse
from src.schemas.sql import QueryRequest, ResumeRequest
from src.controllers.AnalystAgent import AnalystAgent
from src.models.thread_store import create_thread, verify_thread_owner
from dotenv import load_dotenv

from c.controllers.DatabaseUpload import upload_database, delete_uploaded_file, get_session_db, read_schema


router = APIRouter()



@router.post("/upload-database")

async def upload_database(file: UploadFile = File(...)):
    return await upload_database(file)



@router.post("/session/{file_id}/end")
async def end_session(file_id: str):
    get_session_db(file_id)  
    delete_session(file_id)
    return {"status": "deleted"}






    