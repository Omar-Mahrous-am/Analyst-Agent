from typing import Any, List, Dict, Optional
from pydantic import BaseModel, Field


class QueryRequest(BaseModel):
    question: str = Field(..., description="User question to be converted to SQL")
    user_id: str = Field(..., description="ID of the requesting user")


class ResumeRequest(BaseModel):
    decision: str = Field(..., description="User decision: Reject & Rewrite | Direct SQL Execution | Advanced Analysis")
    thread_id: str = Field(..., description="Thread ID returned by the initial /sql_gen response")
    user_id: str = Field(..., description="ID of the requesting user")


class QueryResponse(BaseModel):
    sql_v1: Optional[str] = ""
    sql_v2: Optional[str] = ""
    result: Optional[list] = []
    web_search: Optional[str] = None