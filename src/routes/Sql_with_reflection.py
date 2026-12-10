import os
import json
from pathlib import Path
from fastapi import APIRouter, HTTPException, status
from fastapi.responses import StreamingResponse
from src.schemas.sql import QueryRequest, ResumeRequest
from src.controllers.AnalystAgent import AnalystAgent
from src.models.thread_store import create_thread, verify_thread_owner
from dotenv import load_dotenv
from src.controllers.DatabaseUpload import upload_database, delete_uploaded_file, get_session_db, read_schema


from langgraph.types import Interrupt, Command

SRC_DIR = Path(__file__).resolve().parents[1]
load_dotenv(dotenv_path=SRC_DIR / ".env")

sql_router = APIRouter(prefix="/api/v1/analyst", tags=["SQL Analyst"])
tools = []

model_name = os.getenv("MODEL", "cohere:command-a-03-2025")

agent = AnalystAgent(model=model_name, tools=tools)


def graph_encoder(obj):
    if isinstance(obj, Interrupt):
        return obj.value
    raise TypeError(f"Object of type {type(obj).__name__} is not JSON serializable")


# ─── Start a new analysis ────────────────────────────────────────
@sql_router.post("/sql_gen")
async def run_analyst_query(payload: QueryRequest):
    try:
        file_id = getattr(payload, "file_id", None)
        db_path = get_session_db(file_id)
        db_schema = read_schema(db_path)

        # Create a thread owned by this user
        thread_id = create_thread(user_id=payload.user_id)

        initial_state = {
            "messages": [],
            "question": payload.question,
            "schema": db_schema,
            "model": model_name,
            "db_path": db_path,
        }

        thread = {"configurable": {"thread_id": thread_id}}

        def event_stream_generator():
            # First SSE event: hand the thread_id to the frontend
            yield f"data: {json.dumps({'node': 'thread_init', 'thread_id': thread_id})}\n\n"

            try:
                for event in agent.graph.stream(initial_state, config=thread, stream_mode="updates"):
                    for node_name, node_output in event.items():

                        if node_name == "search_web":
                            web_content = node_output.get("result", "")
                            for word in web_content.split(" "):
                                yield f"data: {json.dumps({'node': node_name, 'token': word + ' '})}\n\n"

                        elif node_name == "__interrupt__":
                            interrupt_payload = (
                                node_output[0]
                                if isinstance(node_output, (list, tuple)) and len(node_output) > 0
                                else node_output
                            )
                            yield f"data: {json.dumps({'node': 'interrupt_event', 'data': interrupt_payload}, default=graph_encoder)}\n\n"

                        else:
                            yield f"data: {json.dumps({'node': node_name, 'data': node_output}, default=graph_encoder)}\n\n"

                yield f"data: {json.dumps({'status': 'completed'})}\n\n"

            except Exception as stream_err:
                yield f"data: {json.dumps({'error': str(stream_err)})}\n\n"

        return StreamingResponse(event_stream_generator(), media_type="text/event-stream")

    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Error processing SQL request: {str(e)}",
        )


# ─── Resume after human approval ─────────────────────────────────
@sql_router.post("/sql_resume")
async def resume_analyst_query(payload: ResumeRequest):
    # Ownership check — rejects if thread doesn't belong to user
    if not verify_thread_owner(payload.thread_id, payload.user_id):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Thread not found or access denied",
        )

    try:
        thread = {"configurable": {"thread_id": payload.thread_id}}

        def resume_stream_generator():
            try:
                resume_command = Command(resume=payload.decision)

                for event in agent.graph.stream(resume_command, config=thread, stream_mode="updates"):
                    for node_name, node_output in event.items():

                        if node_name == "__interrupt__":
                            interrupt_payload = (
                                node_output[0]
                                if isinstance(node_output, (list, tuple)) and len(node_output) > 0
                                else node_output
                            )
                            yield f"data: {json.dumps({'node': 'interrupt_event', 'data': interrupt_payload}, default=graph_encoder)}\n\n"
                        else:
                            yield f"data: {json.dumps({'node': node_name, 'data': node_output}, default=graph_encoder)}\n\n"

                yield f"data: {json.dumps({'status': 'completed'})}\n\n"

            except Exception as stream_err:
                yield f"data: {json.dumps({'error': str(stream_err)})}\n\n"

        return StreamingResponse(resume_stream_generator(), media_type="text/event-stream")

    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Error resuming SQL request: {str(e)}",
        )