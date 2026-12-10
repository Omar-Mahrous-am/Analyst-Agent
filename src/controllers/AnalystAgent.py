from src.workflows import sql_reflection_workflow
import os
import sqlite3
import pandas as pd
from pathlib import Path
from typing import TypedDict, List, Annotated, Any
from dotenv import load_dotenv
from langgraph.graph import START, END, StateGraph
from langgraph.graph.message import add_messages
from langgraph.types import interrupt, Command
from langchain_core.messages import AIMessage
from .BaseController import BaseController
from src.stores.llm.providers.AISuiteProvider import AISuiteProvider
from src.stores.llm.templates.locales.en.en_prompts import system_prompt, bi_system_prompt
from src.workflows import SQLReflectionWorkflow, WebSearchWorkflow, PythonCodeGenWorkflow
from tavily import TavilyClient
from langgraph.checkpoint.sqlite import SqliteSaver
import asyncio

from src.controllers.DatabaseUpload import upload_database, delete_uploaded_file, get_session_db, read_schema

# Load environment variables
SRC_DIR = Path(__file__).resolve().parents[1]
load_dotenv(dotenv_path=SRC_DIR / ".env")

# Setup assets directory for checkpoints
assets_dir = SRC_DIR / "assets"
assets_dir.mkdir(parents=True, exist_ok=True)


def get_session_schema(file_id: str):
    db_path = get_session_db(file_id)
    schema_path = read_schema(db_path)
    return db_path, schema_path


# Define the State dictionary for the LangGraph workflow
class AgentState(TypedDict):
    messages: Annotated[list, add_messages]
    question: str
    schema: str
    model: str
    db_path: str
    sql_v1: str
    df_v1: Any
    sql_v2: str
    df_v2: Any
    intent: str
    result: str
    user_decision: str
    analysis_plan_code: str
    execution_output: str
    execution_ok: bool
    figures: List[dict]
    reflection: str
    analysis_plan_score: float
    # [ADDED]: eval_optimize_analysis_report already reads this key, but it was not declared
    # in the state schema, so LangGraph silently dropped any update to it and the retry cap
    # could never trigger.
    analysis_attempts: int
    pdf_path: str


class AnalystAgent(BaseController):
    def __init__(self, model: str = None, tools: List = None, system: str = None, db_schema: str = ""):
        self.system = system if system is not None else system_prompt.format(schema=db_schema)
        model = model or os.getenv("MODEL", "cohere:command-a-03-2025")
        classifiermodel = os.getenv("CLASSIFIER_MODEL")
        
        self.tools = {}
        
        # Initialize LLM Providers
        self.client = AISuiteProvider(model_name=model)
        if self.tools:
            self.client.bind_tools(list(self.tools.values()))

        self.search_client = TavilyClient(api_key=os.environ.get("TAVILY_API_KEY"))
        self.model_intent = AISuiteProvider(model_name=classifiermodel)
        
        # Setup persistent checkpoint database
        checkpoint_db_path = str(assets_dir / "checkpoints.sqlite")
        self.conn = sqlite3.connect(checkpoint_db_path, check_same_thread=False)
        self.checkpointer = SqliteSaver(self.conn)
        self.checkpointer.setup()

        # Initialize Workflow Instances
        self.sql_workflow = SQLReflectionWorkflow(client=self.client, system_prompt=self.system)
        self.web_workflow = WebSearchWorkflow(client=self.client, search_client=self.search_client)
        self.python_workflow = PythonCodeGenWorkflow(client=self.client, system_prompt=bi_system_prompt)

        # Initialize StateGraph
        graph = StateGraph(AgentState)

        # Define Graph Nodes
        graph.add_node("generate_sql_v1", self._generate_sql_v1)
        graph.add_node("execute_sql_v1", self._execute_sql_v1)
        graph.add_node("reflect_sql_v1", self._reflect_sql_v1)
        graph.add_node("execute_sql_v2", self._execute_sql_v2)
        # [ADDED]: dedicated SQL v2 execution step for the Advanced Analysis path
        graph.add_node("execute_sql_v2_for_analysis", self._execute_sql_v2_for_analysis)
        graph.add_node("route_intent", self.intent_router_node)
        graph.add_node("search_web", self._search_web)
        graph.add_node("plan_advanced_analysis", self._plan_advanced_analysis)
        graph.add_node("execution", self._execution)
        graph.add_node("reflect_advanced_analysis", self._reflect_advanced_analysis)
        graph.add_node("output_pdf", self._output_pdf)
        graph.add_node("human_approval_node", self.human_approval_node)

        # Define Graph Edges and Routing Logic
        graph.add_edge(START, "route_intent")
        graph.add_conditional_edges(
            "route_intent",
            self.decide_next_node,
            {
                "generate_sql_v1": "generate_sql_v1",
                "search_web": "search_web"
            }
        )
        graph.add_edge("generate_sql_v1", "execute_sql_v1")
        graph.add_edge("execute_sql_v1", "reflect_sql_v1")
        graph.add_edge("reflect_sql_v1", "human_approval_node")
        graph.add_conditional_edges(
            "human_approval_node",
            self.route_after_human,
            {
                "generate_sql_v1": "generate_sql_v1",        # Path 1: Reject & Rewrite
                "execute_sql_v2": "execute_sql_v2",          # Path 2: Direct SQL Execution
                # [MODIFIED]: Path 3 now executes SQL v2 first so df_v2 exists before planning
                "execute_sql_v2_for_analysis": "execute_sql_v2_for_analysis"  # Path 3: Advanced Analysis & Viz
            }
        )

        # [ADDED]: after SQL v2 has produced df_v2, continue into the existing analysis workflow
        graph.add_edge("execute_sql_v2_for_analysis", "plan_advanced_analysis")
        graph.add_edge("plan_advanced_analysis", "execution")
        graph.add_edge("execution", "reflect_advanced_analysis")
        graph.add_conditional_edges(
            "reflect_advanced_analysis",
            self.eval_optimize_analysis_report,
            {
                "output_pdf": "output_pdf",
                # Retry loop goes back to planning only: df_v2 is already in state,
                # so SQL v2 is NOT executed again.
                "plan_advanced_analysis": "plan_advanced_analysis"
            }
            )
        graph.add_edge("output_pdf", END)
        
        graph.add_edge("execute_sql_v2", END)
        graph.add_edge("search_web", END)

        # Compile the graph with the persistent checkpointer
        self.graph = graph.compile(checkpointer=self.checkpointer)

    # ===== INTENT CLASSIFIER & CONTROL LOGIC (Core - Stays in Controller) =====

    def intent_router_node(self, state: AgentState) -> dict:
        """Categorize whether the user query requires a DB SQL query or a general web search."""
        system_msg = "You are an intent classifier. Categorize whether the user query requires a database SQL query or a general web search please choose one class of two classes [general web search, sql database query] and don't generate any other words."
        user_prompt = f"User Question: {state['question']}"

        response_text = self.model_intent.generate(prompt=user_prompt, system_instruction=system_msg)
        
        intent_val = "General Q"
        cleaned = response_text.strip().lower()
        if "sql" in cleaned or "database" in cleaned:
            intent_val = "SQL Query"

        return {"intent": intent_val}

    def decide_next_node(self, state: AgentState) -> str:
        """Route the workflow based on the classified intent."""
        if state["intent"] == "SQL Query":
            return "generate_sql_v1"
        return "search_web"

    def human_approval_node(self, state: AgentState) -> dict:
        """
        [HITL Interrupt Node]: Pauses the workflow, sends SQL V2 to the frontend, 
        and waits for human decision (Reject & Rewrite, Direct SQL Execution, or Advanced Analysis).
        """
        sql_v2 = state.get("sql_v2")
    
        # [MODIFIED]: Capture the value passed from the client via Command(resume=...)
        # The interrupt function pauses execution and stores the incoming resume payload into this variable.
        user_decision = interrupt({
            "action_required": "Please review the generated SQL",
            "sql_v2": sql_v2,
            "options": ["Reject & Rewrite", "Direct SQL Execution", "Advanced Analysis"]
        })
    
        # [MODIFIED]: Explicitly return the captured user decision so it updates the graph state.
        # This ensures route_after_human can read state.get("user_decision") successfully.
        return {"user_decision": user_decision}

    def route_after_human(self, state: AgentState) -> str:
        """Routes execution based on human input received from the resume command."""
        decision = state.get("user_decision")
    
        if decision == "Reject & Rewrite":
            return "generate_sql_v1"
        elif decision == "Direct SQL Execution":
            return "execute_sql_v2"
        else:
            # [MODIFIED]: Advanced Analysis (and the previous default fallback) must run
            # SQL v2 first, so df_v2 is available to plan_advanced_analysis.
            return "execute_sql_v2_for_analysis"



    def eval_optimize_analysis_report(self, state: AgentState) -> str:
        execution_ok = state.get("execution_ok", True)
        good_enough = execution_ok and state.get("analysis_plan_score", 0) >= 8
        out_of_attempts = state.get("analysis_attempts", 0) >= 3  # hard stop for the retry loop
        return "output_pdf" if good_enough or out_of_attempts else "plan_advanced_analysis"

    
    # ===== WORKFLOW DELEGATORS (Thin Wrappers) =====

    def _generate_sql_v1(self, state: AgentState) -> dict:
        return self.sql_workflow.generate_sql_v1(state)

    def _execute_sql_v1(self, state: AgentState) -> dict:
        return self.sql_workflow.execute_sql_v1(state)

    def _reflect_sql_v1(self, state: AgentState) -> dict:
        return self.sql_workflow.reflect_sql_v1(state)

    def _execute_sql_v2(self, state: AgentState) -> dict:
        return self.sql_workflow.execute_sql_v2(state)

    def _execute_sql_v2_for_analysis(self, state: AgentState) -> dict:
        """
        [ADDED]: Runs the SAME SQL v2 execution logic used by the Direct SQL Execution path
        (no duplicated database code), then guarantees df_v2 is in the returned state update
        before plan_advanced_analysis runs.
        """
        if not state.get("sql_v2"):
            raise ValueError("Advanced Analysis requires 'sql_v2' in state, but it is missing.")

        update = dict(self.sql_workflow.execute_sql_v2(state))

        if update.get("df_v2") is None:
            raise RuntimeError(
                "execute_sql_v2 did not return 'df_v2'; plan_advanced_analysis cannot run without it."
            )

        # Start the analysis state fresh for this run.
        update["analysis_attempts"] = 0
        update["analysis_plan_code"] = ""
        update["execution_output"] = ""
        update["execution_ok"] = False
        update["figures"] = []
        update["reflection"] = ""
        update["analysis_plan_score"] = 0.0
        update["pdf_path"] = ""
        return update

    def _search_web(self, state: AgentState) -> dict:
        return self.web_workflow.search_web(state)

    def _plan_advanced_analysis(self, state: AgentState) -> dict:
        update = dict(self.python_workflow.plan_advanced_analysis(state))
        # [ADDED]: count planning attempts so eval_optimize_analysis_report's cap (>= 3)
        # actually stops the plan -> execution -> reflect loop. If the workflow already
        # returns its own counter, keep it.
        update.setdefault("analysis_attempts", state.get("analysis_attempts", 0) + 1)
        return update

    def _execution(self, state: AgentState) -> dict:
        # The graph is sync (SqliteSaver), so run the async MCP call to completion here
        return asyncio.run(self.python_workflow.execution(state))

    def _reflect_advanced_analysis(self, state: AgentState) -> dict:
        return self.python_workflow.reflect_and_check_analysis(state)

    def _output_pdf(self, state: AgentState) -> dict:
        return self.python_workflow.output_pdf(state)