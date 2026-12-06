import asyncio
import base64
import io
import json
import sys
import tempfile
from pathlib import Path

from langgraph.types import Command
from PIL import Image as PILImage

ROOT_DIR = Path(__file__).resolve().parents[1]
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from src.controllers.AnalystAgent import AgentState, AnalystAgent
from src.workflows.python_code_gen_workflow import PythonCodeGenWorkflow


class _StubLLM:
    """Deterministic stub LLM for offline pipeline verification."""

    def __init__(self, responses):
        self._responses = list(responses)
        self.calls = []

    def generate(self, prompt: str, system_instruction: str = "", use_tools: bool = True) -> str:
        self.calls.append({"prompt": prompt, "system_instruction": system_instruction})
        if not self._responses:
            raise RuntimeError("No more stub responses")
        return self._responses.pop(0)


SAMPLE_DF = [
    {"color": "white", "total_revenue": 358315.09, "units_sold": 4120},
    {"color": "black", "total_revenue": 275176.15, "units_sold": 3290},
    {"color": "red", "total_revenue": 242075.23, "units_sold": 2880},
    {"color": "green", "total_revenue": 214464.70, "units_sold": 2510},
    {"color": "blue", "total_revenue": 190571.46, "units_sold": 2240},
]

GOOD_ANALYSIS_CODE = """
<execute_python>
import pandas as pd
import numpy as np
import matplotlib.pyplot as plt

df["total_revenue"] = pd.to_numeric(df["total_revenue"], errors="coerce")
df["units_sold"] = pd.to_numeric(df["units_sold"], errors="coerce")

total_rev = df["total_revenue"].sum()
df["share_pct"] = df["total_revenue"] / total_rev * 100.0
df["cum_share_pct"] = df["share_pct"].cumsum()

print("=== KEY METRICS & KPIs ===")
print(f"Total Top-5 Revenue: ${total_rev:,.2f}")
print(f"Top Color: {df.iloc[0]['color']} (${df.iloc[0]['total_revenue']:,.2f}, {df.iloc[0]['share_pct']:.1f}%)")
print(f"Gap #1 vs #5: ${df.iloc[0]['total_revenue'] - df.iloc[-1]['total_revenue']:,.2f}")

# Chart 1: Ranked Horizontal Bar via show_fig
df_sorted = df.sort_values("total_revenue", ascending=True)
fig, ax = plt.subplots(figsize=(8.5, 4.5))
colors_bar = ["#1B365D" if c == "white" else "#93C5FD" for c in df_sorted["color"]]
bars = ax.barh(df_sorted["color"].str.title(), df_sorted["total_revenue"], color=colors_bar)
ax.set_title("Top 5 Product Colors by Total Revenue")
ax.set_xlabel("Total Revenue ($)")
ax.set_ylabel("Product Color")
ax.set_xlim(0, df_sorted["total_revenue"].max() * 1.18)
for bar, val in zip(bars, df_sorted["total_revenue"]):
    ax.text(val + 5000, bar.get_y() + bar.get_height() / 2, f"${val:,.0f}", va="center", fontsize=9)
show_fig(
    title="Top 5 Product Colors by Total Revenue",
    caption="White leads all colors at $358,315 (28.0% of top-5 revenue), outperforming Blue by 88.0%."
)

# Chart 2: Pareto Cumulative Contribution via plt.show() interception
fig, ax1 = plt.subplots(figsize=(8.5, 4.5))
ax1.bar(df["color"].str.title(), df["total_revenue"], color="#2563EB", alpha=0.85)
ax1.set_ylabel("Revenue ($)")
ax1.set_title("Revenue Concentration (Pareto) Across Top 5 Colors")
ax2 = ax1.twinx()
ax2.plot(df["color"].str.title(), df["cum_share_pct"], color="#B91C1C", marker="o", linewidth=2)
ax2.set_ylim(0, 110)
ax2.set_ylabel("Cumulative Share (%)")
plt.show()
</execute_python>
"""

GOOD_REPORT_JSON = json.dumps({
    "report_title": "Top 5 Product Colors Revenue Performance",
    "subtitle": "Inventory Sales Analysis | Top 5 Revenue-Generating Colors",
    "executive_summary": (
        "White is the highest-performing product color with $358,315.09 in revenue, "
        "accounting for 28.0% of total top-5 revenue ($1,280,602.63). The top three colors "
        "(White, Black, Red) together drive 68.4% of top-5 revenue."
    ),
    "kpis": [
        {"label": "Top-5 Total Revenue", "value": "$1,280,602.63", "context": "Across 15,040 units sold"},
        {"label": "Leading Color", "value": "White", "context": "$358,315.09 (28.0% share)"},
        {"label": "Leader vs #5 Gap", "value": "$167,743.63", "context": "White vs Blue (+88.0%)"},
    ],
    "chart_narratives": [
        {
            "title": "Top 5 Product Colors by Total Revenue",
            "takeaway": "White leads with $358,315, ahead of second-place Black ($275,176) by $83,139 (30.2%).",
        },
        {
            "title": "Revenue Concentration (Pareto) Across Top 5 Colors",
            "takeaway": "White, Black, and Red generate 68.4% of top-5 revenue, indicating concentrated demand.",
        },
    ],
    "key_findings": [
        {
            "title": "Clear Tier-1 Dominance by White",
            "insight": "White generates 30.2% more revenue than second-place Black and 88.0% more than fifth-place Blue.",
            "evidence": "White: $358,315.09 vs Black: $275,176.15 vs Blue: $190,571.46",
            "business_impact": "Stockouts on White SKUs carry the highest single-color revenue risk.",
        },
        {
            "title": "Consistent Revenue-per-Unit Across Colors",
            "insight": "Unit volume closely tracks revenue rank across all five top colors.",
            "evidence": "4,120 units (White) down to 2,240 units (Blue)",
            "business_impact": "Volume-based demand forecasting applies reliably across this tier.",
        },
    ],
    "recommendations": [
        {
            "priority": "High",
            "action": "Increase safety stock thresholds for top-selling White SKUs ahead of peak cycles.",
            "rationale": "White accounts for 28.0% of top-5 color revenue.",
            "kpi_to_monitor": "White SKU stockout rate & weekly revenue",
        },
        {
            "priority": "Medium",
            "action": "Evaluate targeted promotions for Blue and Green inventory.",
            "rationale": "Blue trails White by $167,743.63 despite similar product assortment.",
            "kpi_to_monitor": "Blue & Green unit sell-through rate",
        },
    ],
    "limitations_and_next_steps": [
        "Dataset reflects the top 5 colors only; share of overall store revenue requires querying all colors.",
        "Next step: Analyze monthly revenue trend for White and Black to check seasonality.",
    ],
})


def test_agent_state_preserves_required_keys():
    annotations = AgentState.__annotations__
    for required in ("df_v2", "figures", "reflection", "execution_ok", "analysis_attempts", "analysis_plan_score", "pdf_path"):
        assert required in annotations, f"AgentState missing required key: {required}"


def test_code_extraction_and_syntax_guard():
    code, err = PythonCodeGenWorkflow._extract_python_code(GOOD_ANALYSIS_CODE)
    assert err is None
    assert "show_fig" in code

    wrapped = "<execute_python>\n```python\nx = 1 + 1\nprint(x)\n```\n</execute_python>"
    code2, err2 = PythonCodeGenWorkflow._extract_python_code(wrapped)
    assert err2 is None
    assert code2 == "x = 1 + 1\nprint(x)"

    _, err3 = PythonCodeGenWorkflow._extract_python_code("# Section 1\nThis is markdown prose, not Python.")
    assert err3 is not None and "SyntaxError" in err3


def test_sandbox_execution_captures_charts_and_generates_rich_pdf(tmp_path: Path):
    llm = _StubLLM([
        GOOD_ANALYSIS_CODE,
        "Strong analysis with 2 crisp charts.\nSCORE: 9",
        GOOD_REPORT_JSON,
    ])
    wf = PythonCodeGenWorkflow(client=llm, output_dir=str(tmp_path))

    state = {
        "question": "What are the top 5 colors by revenue?",
        "schema": "Table: transactions (color TEXT, qty_delta INT, unit_price REAL, action TEXT)",
        "sql_v2": "SELECT color, SUM(-qty_delta * unit_price) AS total_revenue FROM transactions WHERE action='sale' GROUP BY color ORDER BY total_revenue DESC LIMIT 5;",
        "df_v2": SAMPLE_DF,
    }

    plan_out = wf.plan_advanced_analysis(state)
    state.update(plan_out)
    assert "show_fig" in state["analysis_plan_code"]

    exec_out = asyncio.run(wf.execution(state))
    state.update(exec_out)
    assert state["execution_ok"] is True, f"Execution failed: {state['execution_output']}"
    assert len(state["figures"]) == 2, f"Expected 2 captured charts, got {len(state['figures'])}"
    for fig in state["figures"]:
        raw_png = base64.b64decode(fig["b64"])
        with PILImage.open(io.BytesIO(raw_png)) as im:
            assert im.width > 400 and im.height > 200

    reflect_out = wf.reflect_and_check_analysis(state)
    state.update(reflect_out)
    assert state["analysis_plan_score"] >= 8.0

    pdf_out = wf.output_pdf(state)
    pdf_file = Path(pdf_out["pdf_path"])
    assert pdf_file.is_file()
    pdf_bytes = pdf_file.read_bytes()
    assert len(pdf_bytes) > 20_000, f"PDF too small ({len(pdf_bytes)} bytes) — charts likely missing!"
    assert pdf_bytes.count(b"/Image") >= 2, "Expected at least 2 embedded images in PDF"


def test_reflection_caps_score_on_error_and_missing_charts(tmp_path: Path):
    llm = _StubLLM(["Looks fine.\nSCORE: 9"])
    wf = PythonCodeGenWorkflow(client=llm, output_dir=str(tmp_path))
    bad_state = {
        "question": "Top 5 colors",
        "sql_v2": "SELECT 1",
        "df_v2": SAMPLE_DF,
        "analysis_plan_code": "This is not valid python code!",
    }
    exec_out = asyncio.run(wf.execution(bad_state))
    assert exec_out["execution_ok"] is False
    bad_state.update(exec_out)
    ref_out = wf.reflect_and_check_analysis(bad_state)
    assert ref_out["analysis_plan_score"] <= 4.0
    assert "[AUTO-CHECK]" in ref_out["reflection"]

    llm2 = _StubLLM(["Good stats.\nSCORE: 9"])
    wf2 = PythonCodeGenWorkflow(client=llm2, output_dir=str(tmp_path))
    no_chart_state = {
        "question": "Top 5 colors",
        "sql_v2": "SELECT 1",
        "df_v2": SAMPLE_DF,
        "analysis_plan_code": "print(df.shape)",
        "execution_output": "(5, 3)",
        "figures": [],
        "execution_ok": True,
    }
    ref2 = wf2.reflect_and_check_analysis(no_chart_state)
    assert ref2["analysis_plan_score"] <= 5.0
    assert "0 charts" in ref2["reflection"]


def test_markdown_fallback_pdf_still_embeds_charts(tmp_path: Path):
    llm = _StubLLM([
        GOOD_ANALYSIS_CODE,
        "# Executive Summary\n**White** led with **$358,315.09**.\n- Top color share: 28.0%\n",
    ])
    wf = PythonCodeGenWorkflow(client=llm, output_dir=str(tmp_path))
    state = {
        "question": "Top 5 colors?",
        "schema": "transactions",
        "sql_v2": "SELECT color, SUM(-qty_delta * unit_price) AS total_revenue FROM transactions GROUP BY color",
        "df_v2": SAMPLE_DF,
    }
    state.update(wf.plan_advanced_analysis(state))
    state.update(asyncio.run(wf.execution(state)))
    pdf_out = wf.output_pdf(state)
    pdf_bytes = Path(pdf_out["pdf_path"]).read_bytes()
    assert len(pdf_bytes) > 20_000
    assert pdf_bytes.count(b"/Image") >= 2


def test_full_langgraph_advanced_analysis_with_retry_and_real_db(tmp_path: Path):
    """
    Exercises the FULL LangGraph path:
    route_intent -> generate_sql_v1 -> execute_sql_v1 -> reflect_sql_v1 -> human_approval_node
    -> Command(resume="Advanced Analysis")
    -> execute_sql_v2_for_analysis (real products.db!)
    -> plan_advanced_analysis (attempt 1: broken prose -> auto-retry with reflection!)
    -> plan_advanced_analysis (attempt 2: valid Python + 2 charts)
    -> execution (Docker sandbox) -> reflect_advanced_analysis (score 9) -> output_pdf
    """
    import sqlite3
    from langgraph.checkpoint.sqlite import SqliteSaver

    db_path = str(ROOT_DIR / "src" / "assets" / "database" / "products.db")

    # Stub intent model and main client
    intent_stub = _StubLLM(["sql database query"])
    sql_query = (
        "SELECT color, SUM(-qty_delta * unit_price) AS total_revenue, "
        "SUM(-qty_delta) AS units_sold "
        "FROM transactions WHERE action='sale' "
        "GROUP BY color ORDER BY total_revenue DESC LIMIT 5;"
    )
    sql_v1_resp = f"```sql\n{sql_query}\n```"
    sql_reflect_resp = json.dumps({
        "feedback": "Looks accurate.",
        "refined_sql": sql_query,
    })
    broken_attempt_1 = "# Section 1\nOops, prose instead of python."
    reflect_attempt_1 = "Failed syntax check. Output Python inside <execute_python>.\nSCORE: 2"
    reflect_attempt_2 = "Valid metrics and 2 charts captured.\nSCORE: 9"

    main_stub = _StubLLM([
        sql_v1_resp,
        sql_reflect_resp,
        broken_attempt_1,
        reflect_attempt_1,
        GOOD_ANALYSIS_CODE,
        reflect_attempt_2,
        GOOD_REPORT_JSON,
    ])

    agent = AnalystAgent()
    # Use isolated in-memory checkpointer for test so production checkpoints.sqlite stays clean
    mem_conn = sqlite3.connect(":memory:", check_same_thread=False)
    mem_saver = SqliteSaver(mem_conn)
    mem_saver.setup()
    agent.graph = agent.graph.copy(update={"checkpointer": mem_saver})
    agent.model_intent = intent_stub
    agent.client = main_stub
    agent.sql_workflow.client = main_stub
    agent.python_workflow = PythonCodeGenWorkflow(client=main_stub, output_dir=str(tmp_path))

    thread_cfg = {"configurable": {"thread_id": "test-adv-analysis-e2e"}}
    initial_state = {
        "messages": [],
        "question": "What are the top 5 colors by total sales revenue?",
        "schema": open(ROOT_DIR / "src" / "schema.txt", encoding="utf-8").read(),
        "model": "stub",
        "db_path": db_path,
    }

    # Phase 1: stops at HITL interrupt
    events_1 = list(agent.graph.stream(initial_state, config=thread_cfg, stream_mode="updates"))
    assert any("__interrupt__" in ev for ev in events_1)

    # Phase 2: resume with Advanced Analysis
    events_2 = list(agent.graph.stream(Command(resume="Advanced Analysis"), config=thread_cfg, stream_mode="updates"))
    final_state = agent.graph.get_state(thread_cfg).values

    assert final_state["analysis_attempts"] == 2, f"Expected 2 attempts (1 retry), got {final_state['analysis_attempts']}"
    assert final_state["execution_ok"] is True
    assert len(final_state["figures"]) == 2
    assert "[AUTO-CHECK]" in final_state["reflection"] or final_state["analysis_plan_score"] >= 8.0
    assert final_state["analysis_plan_score"] >= 8.0
    # Verify retry received the reflection feedback from attempt 1
    retry_prompt = main_stub.calls[4]["prompt"]
    assert "RETRY FEEDBACK" in retry_prompt and "[AUTO-CHECK]" in retry_prompt

    pdf_file = Path(final_state["pdf_path"])
    assert pdf_file.is_file()
    pdf_bytes = pdf_file.read_bytes()
    assert len(pdf_bytes) > 20_000
    assert pdf_bytes.count(b"/Image") >= 2
    print(f"Generated E2E PDF: {pdf_file} ({len(pdf_bytes)} bytes, {pdf_bytes.count(b'/Image')} images)")


if __name__ == "__main__":
    test_agent_state_preserves_required_keys()
    print("PASS: test_agent_state_preserves_required_keys")

    test_code_extraction_and_syntax_guard()
    print("PASS: test_code_extraction_and_syntax_guard")

    with tempfile.TemporaryDirectory() as tmp1:
        test_sandbox_execution_captures_charts_and_generates_rich_pdf(Path(tmp1))
        print("PASS: test_sandbox_execution_captures_charts_and_generates_rich_pdf")

    with tempfile.TemporaryDirectory() as tmp2:
        test_reflection_caps_score_on_error_and_missing_charts(Path(tmp2))
        print("PASS: test_reflection_caps_score_on_error_and_missing_charts")

    with tempfile.TemporaryDirectory() as tmp3:
        test_markdown_fallback_pdf_still_embeds_charts(Path(tmp3))
        print("PASS: test_markdown_fallback_pdf_still_embeds_charts")

    with tempfile.TemporaryDirectory() as tmp4:
        test_full_langgraph_advanced_analysis_with_retry_and_real_db(Path(tmp4))
        print("PASS: test_full_langgraph_advanced_analysis_with_retry_and_real_db")

    print("\nALL TESTS PASSED!")
