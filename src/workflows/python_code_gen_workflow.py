# workflows/python_code_gen_workflow.py
import ast
import base64
import io
import json
import os
import re
import string
from datetime import datetime
from pathlib import Path
from xml.sax.saxutils import escape

import pandas as pd
import reportlab
from fastmcp import Client
from PIL import Image as PILImage
from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER, TA_LEFT, TA_RIGHT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import cm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas as rl_canvas
from reportlab.platypus import (
    Image,
    KeepTogether,
    Paragraph,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
)

from src.stores.llm.templates.locales.en.en_prompts import (
    advanced_analysis_plan_prompt,
    bi_system_prompt,
)

# Resolve mcp_server.py relative to this file, so it works from any working directory
SERVER_PATH = Path(__file__).parent / "mcp_server.py"

# Charts come back from the sandbox as: <<FIG:title>>base64...<<ENDFIG>>
FIG_PATTERN = re.compile(r"<<FIG:(.*?)>>(.*?)<<ENDFIG>>", re.DOTALL)
FIG_CAP_PATTERN = re.compile(r"<<FIG_CAP:(.*?)>>(.*?)<<ENDCAP>>", re.DOTALL)

# The reflection step must end with a line like "SCORE: 7"
SCORE_PATTERN = re.compile(r"SCORE\s*[:=]\s*(\d+(?:\.\d+)?)", re.IGNORECASE)

# How many rows of df_v2 are shown to the LLM in the planning prompt
PREVIEW_ROWS = 20

# Palette constants for PDF styling
NAVY = colors.HexColor("#1B365D")
BLUE = colors.HexColor("#2563EB")
SLATE_DARK = colors.HexColor("#1E293B")
SLATE_MID = colors.HexColor("#475569")
SLATE_MUTED = colors.HexColor("#64748B")
BG_LIGHT = colors.HexColor("#F8FAFC")
BG_CARD = colors.HexColor("#F1F5F9")
BORDER_GRAY = colors.HexColor("#CBD5E1")
HIGH_RED = colors.HexColor("#B91C1C")
HIGH_BG = colors.HexColor("#FEE2E2")
MED_AMBER = colors.HexColor("#B45309")
MED_BG = colors.HexColor("#FEF3C7")
LOW_TEAL = colors.HexColor("#0F766E")
LOW_BG = colors.HexColor("#CCFBF1")

# Prepended to every sandboxed script. Generated code calls show_fig() instead of plt.show().
SANDBOX_HELPERS = '''
import base64, io, json, re
import numpy as np
import pandas as pd
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import matplotlib.ticker as mticker

try:
    import seaborn as sns
    sns.set_theme(style="whitegrid", palette="muted")
except ImportError:
    sns = None

plt.rcParams.update({
    "figure.facecolor": "white",
    "axes.facecolor": "white",
    "axes.edgecolor": "#CBD5E1",
    "axes.spines.top": False,
    "axes.spines.right": False,
    "axes.grid": True,
    "grid.alpha": 0.25,
    "grid.linestyle": "--",
    "axes.titlesize": 13,
    "axes.titleweight": "bold",
    "axes.labelsize": 10,
    "xtick.labelsize": 9,
    "ytick.labelsize": 9,
    "figure.dpi": 180,
    "savefig.dpi": 180,
})

def _clean_tag_text(val):
    return re.sub(r"[\\r\\n]+", " ", str(val or "")).replace(">>", ">").strip()

def _infer_active_title():
    fig = plt.gcf()
    suptitle = getattr(fig, "_suptitle", None)
    if suptitle and suptitle.get_text():
        return suptitle.get_text().strip()
    for ax in fig.get_axes():
        t = ax.get_title()
        if t and t.strip():
            return t.strip()
    return "Figure"

def show_fig(title=None, caption=""):
    fig = plt.gcf()
    if not fig.get_axes():
        plt.close(fig)
        return
    try:
        fig.tight_layout()
    except Exception:
        pass
    resolved_title = _clean_tag_text(title) if title else _clean_tag_text(_infer_active_title())
    if not resolved_title:
        resolved_title = "Figure"
    buf = io.BytesIO()
    fig.savefig(buf, format="png", dpi=180, bbox_inches="tight", facecolor="white")
    plt.close(fig)
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    print(f"<<FIG:{resolved_title}>>{b64}<<ENDFIG>>")
    clean_cap = _clean_tag_text(caption)
    if clean_cap:
        print(f"<<FIG_CAP:{resolved_title}>>{clean_cap}<<ENDCAP>>")

# Intercept plt.show() so charts are still captured if user code calls plt.show()
def _patched_show(*args, **kwargs):
    show_fig()

plt.show = _patched_show
'''

# Appended after user code to capture any open matplotlib figures that were never shown
SANDBOX_EPILOGUE = '''
for _open_fig_num in list(plt.get_fignums()):
    plt.figure(_open_fig_num)
    show_fig()
'''

REPORT_PROMPT = """You are writing an executive Business Intelligence report based strictly on verified Python analysis output.

User Question:
{question}

Executed SQL Query:
{sql_query}

Dataset Shape & Columns:
{dataset_summary}

Verified Python Analysis Output:
{execution_output}

Captured Charts (in order):
{charts_info}

Return a SINGLE valid JSON object (no markdown fences around it if possible, or inside ```json```) with this exact schema:
{{
  "report_title": "Short, executive-ready title (6-10 words)",
  "subtitle": "Concise scope line describing dataset & analytical lens",
  "executive_summary": "1-2 sharp paragraphs answering what happened, what the numbers reveal, and why it matters to the business. Cite exact numbers from the analysis output.",
  "kpis": [
    {{
      "label": "Metric Name",
      "value": "Formatted Value (e.g. $358,315.09 or 5)",
      "context": "Short comparison or share note (e.g. 28.0% of top-5 total)"
    }}
  ],
  "chart_narratives": [
    {{
      "title": "Exact chart title from Captured Charts",
      "takeaway": "1-2 sentences explaining what this chart reveals and why it matters for decisions."
    }}
  ],
  "key_findings": [
    {{
      "title": "Short headline for finding",
      "insight": "Clear analytical explanation grounded in exact values.",
      "evidence": "Specific numbers / source metric supporting this finding",
      "business_impact": "Operational or revenue implication for management"
    }}
  ],
  "recommendations": [
    {{
      "priority": "High",
      "action": "Specific, feasible action to take",
      "rationale": "Analytical justification tied to a finding above",
      "kpi_to_monitor": "Metric to track after taking action"
    }}
  ],
  "limitations_and_next_steps": [
    "Genuine limitation or specific next analytical question based on available data"
  ]
}}

STRICT RULES:
1. Every single number, percentage, currency figure, and category name MUST come directly from Verified Python Analysis Output or Dataset Shape. NEVER invent or extrapolate numbers.
2. Include 3 to 6 KPIs when data supports them (fewer if dataset is small).
3. Include 2 to 5 prioritized key findings and 2 to 4 concrete recommendations (priority must be "High", "Medium", or "Low").
4. Provide one `chart_narratives` entry for each captured chart, preserving its exact title.
5. Write in crisp, clear executive English (no raw markdown symbols like ** or ## inside JSON string values)."""


class _NumberedCanvas(rl_canvas.Canvas):
    """Canvas subclass that renders running header & 'Page X of Y' footer on every page."""

    def __init__(self, *args, header_title="Executive BI Report", font_name="Helvetica", **kwargs):
        super().__init__(*args, **kwargs)
        self._saved_page_states = []
        self._header_title = header_title
        self._font_name = font_name

    def showPage(self):
        self._saved_page_states.append(dict(self.__dict__))
        self._startPage()

    def save(self):
        num_pages = len(self._saved_page_states)
        for state in self._saved_page_states:
            self.__dict__.update(state)
            self._draw_chrome(num_pages)
            super().showPage()
        super().save()

    def _draw_chrome(self, page_count: int):
        page_width, page_height = A4
        margin = 1.8 * cm
        page_num = self._pageNumber

        self.saveState()
        # Running header on pages 2+
        if page_num > 1:
            self.setStrokeColor(BORDER_GRAY)
            self.setLineWidth(0.6)
            self.line(margin, page_height - 1.35 * cm, page_width - margin, page_height - 1.35 * cm)
            self.setFont(self._font_name, 8)
            self.setFillColor(SLATE_MUTED)
            self.drawString(margin, page_height - 1.15 * cm, self._header_title[:80])
            self.drawRightString(
                page_width - margin,
                page_height - 1.15 * cm,
                datetime.now().strftime("%Y-%m-%d"),
            )

        # Running footer on all pages
        self.setStrokeColor(BORDER_GRAY)
        self.setLineWidth(0.6)
        self.line(margin, 1.35 * cm, page_width - margin, 1.35 * cm)
        self.setFont(self._font_name, 8)
        self.setFillColor(SLATE_MUTED)
        self.drawString(margin, 0.9 * cm, "Analyst Agent  |  Automated Business Intelligence Report")
        self.drawRightString(page_width - margin, 0.9 * cm, f"Page {page_num} of {page_count}")
        self.restoreState()


def _register_fonts() -> tuple[str, str, str]:
    """Register ReportLab's bundled Bitstream Vera TTF fonts for clean Unicode support."""
    fonts_dir = Path(reportlab.__file__).parent / "fonts"
    regular_ttf = fonts_dir / "Vera.ttf"
    bold_ttf = fonts_dir / "VeraBd.ttf"
    italic_ttf = fonts_dir / "VeraIt.ttf"

    if regular_ttf.is_file() and bold_ttf.is_file() and italic_ttf.is_file():
        if "Vera" not in pdfmetrics.getRegisteredFontNames():
            pdfmetrics.registerFont(TTFont("Vera", str(regular_ttf)))
            pdfmetrics.registerFont(TTFont("Vera-Bold", str(bold_ttf)))
            pdfmetrics.registerFont(TTFont("Vera-Italic", str(italic_ttf)))
            bi_ttf = fonts_dir / "VeraBI.ttf"
            if bi_ttf.is_file():
                pdfmetrics.registerFont(TTFont("Vera-BoldItalic", str(bi_ttf)))
                pdfmetrics.registerFontFamily(
                    "Vera",
                    normal="Vera",
                    bold="Vera-Bold",
                    italic="Vera-Italic",
                    boldItalic="Vera-BoldItalic",
                )
        return "Vera", "Vera-Bold", "Vera-Italic"
    return "Helvetica", "Helvetica-Bold", "Helvetica-Oblique"


class PythonCodeGenWorkflow:
    """Handles Python code generation, sandbox execution, reflection, and BI PDF reporting."""

    def __init__(self, client, system_prompt: str = None, output_dir: str = "reports"):
        self.client = client
        # Use a dedicated BI/Python system prompt unless caller explicitly provides a non-SQL one
        if not system_prompt or "SQLite expert" in system_prompt:
            self.system_prompt = bi_system_prompt
        else:
            self.system_prompt = system_prompt
        self.output_dir = Path(output_dir)

    @staticmethod
    def _extract_text(response) -> str:
        """Extract text whether client.generate() returns a raw str or a response object."""
        if response is None:
            return ""
        if isinstance(response, str):
            return response
        if hasattr(response, "text"):
            return response.text or ""
        return str(response)

    @staticmethod
    def _extract_python_code(raw_text: str) -> tuple[str, str | None]:
        """
        Extract Python code from <execute_python> or markdown code fences,
        then validate syntax with ast.parse.

        Returns:
            (code, syntax_error_message_or_None)
        """
        text = raw_text.strip()

        m = re.search(r"<execute_python>(.*?)</execute_python>", text, re.DOTALL | re.IGNORECASE)
        if m:
            code = m.group(1).strip()
            # Strip accidental markdown fences inside <execute_python>
            fence = re.search(r"```(?:python)?\s*(.*?)\s*```", code, re.DOTALL | re.IGNORECASE)
            if fence:
                code = fence.group(1).strip()
        else:
            fence = re.search(r"```python\s*(.*?)\s*```", text, re.DOTALL | re.IGNORECASE)
            if not fence:
                fence = re.search(r"```\s*(.*?)\s*```", text, re.DOTALL)
            code = fence.group(1).strip() if fence else text

        try:
            ast.parse(code)
            return code, None
        except SyntaxError as exc:
            return code, f"SyntaxError at line {exc.lineno}: {exc.msg}"

    # ===== DATA NORMALISATION =====

    @staticmethod
    def _to_dataframe(data) -> "pd.DataFrame | None":
        """
        Normalise df_v2 into a DataFrame.
        Accepts: None, a DataFrame, a list of dicts (what the SQL node returns),
        or a dict of columns. An empty list becomes an empty DataFrame.
        """
        if data is None:
            return None
        if isinstance(data, pd.DataFrame):
            return data
        if isinstance(data, (list, tuple)):
            return pd.DataFrame(list(data))
        if isinstance(data, dict):
            try:
                return pd.DataFrame(data)          # {"col": [values, ...]}
            except ValueError:
                return pd.DataFrame([data])        # a single row of scalars
        raise TypeError(
            f"df_v2 must be a DataFrame, a list of dicts or a dict, got {type(data).__name__}."
        )

    def _preview(self, data) -> str:
        """Compact, schema-rich description of df_v2 for the planning prompt."""
        df = self._to_dataframe(data)
        if df is None or df.empty:
            cols = [] if df is None else list(df.columns)
            return f"0 rows. Columns: {cols}"

        dtypes_str = ", ".join(f"{col} ({dtype})" for col, dtype in df.dtypes.items())
        null_counts = {col: int(cnt) for col, cnt in df.isna().sum().items() if cnt > 0}

        lines = [
            f"Shape: {len(df)} rows x {len(df.columns)} columns",
            f"Columns & dtypes: {dtypes_str}",
        ]
        if null_counts:
            lines.append(f"Null counts: {null_counts}")

        num_cols = df.select_dtypes(include="number").columns.tolist()
        if num_cols:
            stats = []
            for col in num_cols[:6]:
                s = df[col].dropna()
                if not s.empty:
                    stats.append(
                        f"  - {col}: min={s.min():.4g}, max={s.max():.4g}, sum={s.sum():.4g}, mean={s.mean():.4g}"
                    )
            if stats:
                lines.append("Numeric summary:\n" + "\n".join(stats))

        lines.append(f"First {min(PREVIEW_ROWS, len(df))} rows:\n{df.head(PREVIEW_ROWS).to_string(index=False)}")
        return "\n".join(lines)

    def _render_plan_prompt(self, state: dict) -> str:
        """
        Fill advanced_analysis_plan_prompt from state.
        """
        if "df_v2" not in state or state["df_v2"] is None:
            raise ValueError(
                "_render_plan_prompt requires a non-None 'df_v2' in state; "
                "ensure execute_sql_v2_for_analysis ran and state schema preserves 'df_v2'."
            )

        preview = self._preview(state.get("df_v2"))
        values = {
            "user_request": state["question"],
            "question": state["question"],
            "schema_block": state["schema"],
            "schema": state["schema"],
            "sql_query": state["sql_v2"],
            "sql_v2": state["sql_v2"],
            "df": preview,
            "df_v2": preview,
        }
        needed = {
            re.split(r"[.\[]", field)[0]
            for _, field, _, _ in string.Formatter().parse(advanced_analysis_plan_prompt)
            if field
        }
        unknown = needed - values.keys()
        if unknown:
            raise ValueError(
                f"advanced_analysis_plan_prompt has unknown placeholder(s) {sorted(unknown)}; "
                f"available: {sorted(values)}"
            )
        return advanced_analysis_plan_prompt.format(**values)

    @staticmethod
    def _is_plottable(df: "pd.DataFrame | None") -> bool:
        """Return True when df has enough rows/columns to warrant at least one chart."""
        if df is None or df.empty or "error" in df.columns:
            return False
        if len(df) >= 2:
            return True
        # Single row with multiple numeric columns can still produce a comparison bar chart
        return len(df.select_dtypes(include="number").columns) >= 2

    @staticmethod
    def _is_execution_ok(text: str, figures: list) -> bool:
        """Determine whether sandbox execution completed without fatal Python/Docker errors."""
        if not text and not figures:
            return False
        fatal_markers = (
            "Docker sandbox execution failed.",
            "Traceback (most recent call last):",
            "Execution stopped:",
            "Local Python execution failed:",
            "SyntaxError:",
        )
        return not any(marker in text for marker in fatal_markers)

    # ===== WORKFLOW STEPS =====

    def plan_advanced_analysis(self, state: dict) -> dict:
        """Generate Python code for advanced analysis and visualization."""
        if "df_v2" not in state or state.get("df_v2") is None:
            raise ValueError(
                "plan_advanced_analysis needs 'df_v2' in state; SQL v2 must be executed first."
            )

        prompt = self._render_plan_prompt(state)

        # On a retry, show the model what went wrong last time
        if state.get("reflection") and state.get("analysis_plan_code"):
            prompt += (
                "\n\n## RETRY FEEDBACK (FIX ALL ISSUES BELOW)\n"
                f"Previous code:\n```python\n{state['analysis_plan_code']}\n```\n\n"
                f"Previous execution output:\n{(state.get('execution_output') or '')[:3000]}\n\n"
                f"Reviewer feedback:\n{state['reflection']}\n\n"
                "Write a corrected, complete Python script inside <execute_python>...</execute_python>."
            )

        response = self.client.generate(prompt=prompt, system_instruction=self.system_prompt)
        raw_text = self._extract_text(response).strip()

        if not raw_text:
            raise RuntimeError("Empty content returned by the LLM.")

        code, _ = self._extract_python_code(raw_text)
        return {"analysis_plan_code": code}

    async def execution(self, state: dict) -> dict:
        """Run the generated code in the Docker sandbox; separate text output from charts."""
        code = state["analysis_plan_code"]

        # Fast-fail invalid Python syntax before spinning up a Docker container
        try:
            ast.parse(code)
        except SyntaxError as exc:
            return {
                "execution_output": (
                    f"Python SyntaxError before sandbox execution: "
                    f"line {exc.lineno}: {exc.msg}\n"
                    "Ensure output contains ONLY valid Python code inside <execute_python> tags."
                ),
                "figures": [],
                "execution_ok": False,
            }

        script = self._prepare_script(code, state.get("df_v2"))
        raw = await self._call_mcp_tool(script)

        # Parse captions emitted via <<FIG_CAP:title>>caption<<ENDCAP>>
        captions_by_title = {}
        for t, cap in FIG_CAP_PATTERN.findall(raw):
            captions_by_title[t.strip() or "Figure"] = cap.strip()

        figures = []
        for idx, (t, b) in enumerate(FIG_PATTERN.findall(raw), start=1):
            title = t.strip() or f"Figure {idx}"
            b64_clean = re.sub(r"\s+", "", b)
            try:
                decoded = base64.b64decode(b64_clean, validate=True)
                if not decoded:
                    continue
            except Exception:
                continue
            figures.append({
                "title": title,
                "caption": captions_by_title.get(title, ""),
                "b64": b64_clean,
            })

        # Remove the base64 & caption blobs so the LLM only ever sees readable text
        text = FIG_PATTERN.sub("[chart captured]", raw)
        text = FIG_CAP_PATTERN.sub("", text).strip()
        execution_ok = self._is_execution_ok(text, figures)

        return {
            "execution_output": text,
            "figures": figures,
            "execution_ok": execution_ok,
        }

    def _prepare_script(self, code: str, df) -> str:
        """
        Prepend helpers and DataFrame reconstruction so the script has `df` and `show_fig`,
        and append an epilogue that flushes any unclosed figures.
        """
        preamble = SANDBOX_HELPERS + "\n"

        frame = self._to_dataframe(df)
        if frame is not None:
            payload_json = frame.to_json(orient="split", date_format="iso", default_handler=str)
            payload_b64 = base64.b64encode(payload_json.encode("utf-8")).decode("ascii")
            preamble += (
                f'_payload = json.loads(base64.b64decode("{payload_b64}").decode("utf-8"))\n'
                'df = pd.DataFrame(_payload["data"], columns=_payload["columns"])\n'
                'del _payload\n'
            )
        return preamble + "\n" + code + "\n" + SANDBOX_EPILOGUE

    async def _call_mcp_tool(self, code: str) -> str:
        """Start the MCP server over stdio, call run_python, return the text result."""
        async with Client(SERVER_PATH) as mcp_client:
            result = await mcp_client.call_tool("run_python", {"code": code})
            content = getattr(result, "content", result)
            return "\n".join(c.text for c in content if hasattr(c, "text"))

    def reflect_and_check_analysis(self, state: dict) -> dict:
        """Reflect on analysis, check for errors/charts, and produce the quality score."""
        figures = state.get("figures", [])
        execution_output = state.get("execution_output", "")
        execution_ok = state.get("execution_ok", self._is_execution_ok(execution_output, figures))
        df = self._to_dataframe(state.get("df_v2"))
        plottable = self._is_plottable(df)
        chart_titles = [f.get("title", "Untitled") for f in figures]

        reflect_analysis_prompt = """You are a senior Business Intelligence reviewer auditing an automated Python analysis and chart generation run.

User question:
{question}

SQL query:
{sql_query}

Execution succeeded: {execution_ok}
Captured charts ({chart_count}): {chart_titles}
Dataset plottable: {plottable}

Generated Python code:
```python
{analysis_plan_code}
```

Execution output:
{execution_output}

Evaluate on:
1. Execution correctness (no tracebacks, no syntax errors, no empty output).
2. Analytical depth (actual numbers, shares/comparisons/trends computed directly from df, zero invented values).
3. Visualization quality (2-4 diverse, well-labeled charts captured via show_fig when dataset is plottable).

Briefly list any bugs or missing elements and how to fix them.
Finish with a final line in exactly this format (number from 1 to 10):
SCORE: <number>"""

        prompt = reflect_analysis_prompt.format(
            question=state["question"],
            sql_query=state["sql_v2"],
            execution_ok=execution_ok,
            chart_count=len(figures),
            chart_titles=chart_titles,
            plottable=plottable,
            analysis_plan_code=state["analysis_plan_code"],
            execution_output=execution_output[:6000],
        )
        response = self.client.generate(prompt=prompt, system_instruction=self.system_prompt)
        text = self._extract_text(response)

        scores = SCORE_PATTERN.findall(text)
        score = min(max(float(scores[-1]), 0.0), 10.0) if scores else 0.0

        # Deterministic score caps so broken runs or chartless runs always trigger retry
        notes = []
        if not execution_ok:
            score = min(score, 4.0)
            notes.append("[AUTO-CHECK] Execution failed (syntax/runtime error). Must fix Python code.")
        elif plottable and len(figures) == 0:
            score = min(score, 5.0)
            notes.append("[AUTO-CHECK] 0 charts were captured for a plottable dataset. Must generate 2-4 matplotlib charts and call show_fig(title, caption).")

        if notes:
            text = "\n".join(notes) + "\n\n" + text

        return {"reflection": text, "analysis_plan_score": score}

    # ===== PDF REPORT GENERATION =====

    @staticmethod
    def _parse_report_json(raw_text: str) -> dict | None:
        """Extract and parse structured JSON report from LLM output."""
        if not raw_text:
            return None
        cleaned = raw_text.strip()
        fence = re.search(r"```(?:json)?\s*(.*?)\s*```", cleaned, re.DOTALL | re.IGNORECASE)
        if fence:
            cleaned = fence.group(1).strip()
        else:
            start = cleaned.find("{")
            end = cleaned.rfind("}")
            if start != -1 and end > start:
                cleaned = cleaned[start : end + 1]
        try:
            data = json.loads(cleaned)
            return data if isinstance(data, dict) else None
        except (json.JSONDecodeError, TypeError):
            return None

    @staticmethod
    def _format_cell(val) -> str:
        """Format DataFrame cell values nicely for PDF tables."""
        if pd.isna(val):
            return "—"
        if isinstance(val, float):
            if abs(val) >= 1000:
                return f"{val:,.2f}"
            return f"{val:.2f}".rstrip("0").rstrip(".") if "." in f"{val:.2f}" else str(val)
        if isinstance(val, int):
            return f"{val:,}"
        s = str(val)
        return s if len(s) <= 40 else s[:37] + "..."

    @staticmethod
    def _build_styles(font_regular: str, font_bold: str, font_italic: str) -> dict:
        base = getSampleStyleSheet()
        return {
            "banner_title": ParagraphStyle(
                "BannerTitle",
                parent=base["Title"],
                fontName=font_bold,
                fontSize=18,
                leading=22,
                textColor=colors.white,
                alignment=TA_LEFT,
                spaceAfter=4,
            ),
            "banner_sub": ParagraphStyle(
                "BannerSub",
                parent=base["Normal"],
                fontName=font_regular,
                fontSize=10,
                leading=14,
                textColor=colors.HexColor("#CBD5E1"),
                alignment=TA_LEFT,
            ),
            "question_box": ParagraphStyle(
                "QuestionBox",
                parent=base["Normal"],
                fontName=font_italic,
                fontSize=9.5,
                leading=13,
                textColor=SLATE_DARK,
            ),
            "section_h": ParagraphStyle(
                "SectionHeading",
                parent=base["Heading2"],
                fontName=font_bold,
                fontSize=13,
                leading=17,
                textColor=NAVY,
                spaceBefore=12,
                spaceAfter=6,
            ),
            "sub_h": ParagraphStyle(
                "SubHeading",
                parent=base["Heading3"],
                fontName=font_bold,
                fontSize=10.5,
                leading=14,
                textColor=SLATE_DARK,
                spaceBefore=6,
                spaceAfter=2,
            ),
            "body": ParagraphStyle(
                "Body",
                parent=base["BodyText"],
                fontName=font_regular,
                fontSize=9.5,
                leading=14,
                textColor=SLATE_DARK,
                spaceAfter=5,
            ),
            "body_muted": ParagraphStyle(
                "BodyMuted",
                parent=base["BodyText"],
                fontName=font_regular,
                fontSize=8.5,
                leading=12,
                textColor=SLATE_MID,
                spaceAfter=3,
            ),
            "caption": ParagraphStyle(
                "Caption",
                parent=base["BodyText"],
                fontName=font_italic,
                fontSize=9,
                leading=13,
                textColor=SLATE_MID,
                alignment=TA_LEFT,
                spaceBefore=4,
                spaceAfter=8,
            ),
            "kpi_val": ParagraphStyle(
                "KPIVal",
                parent=base["Normal"],
                fontName=font_bold,
                fontSize=14,
                leading=17,
                textColor=NAVY,
                alignment=TA_CENTER,
            ),
            "kpi_label": ParagraphStyle(
                "KPILabel",
                parent=base["Normal"],
                fontName=font_bold,
                fontSize=7.5,
                leading=10,
                textColor=SLATE_MUTED,
                alignment=TA_CENTER,
            ),
            "kpi_ctx": ParagraphStyle(
                "KPICtx",
                parent=base["Normal"],
                fontName=font_regular,
                fontSize=7.5,
                leading=10,
                textColor=SLATE_MID,
                alignment=TA_CENTER,
            ),
            "tbl_head": ParagraphStyle(
                "TblHead",
                parent=base["Normal"],
                fontName=font_bold,
                fontSize=8.5,
                leading=11,
                textColor=colors.white,
            ),
            "tbl_cell": ParagraphStyle(
                "TblCell",
                parent=base["Normal"],
                fontName=font_regular,
                fontSize=8.5,
                leading=11,
                textColor=SLATE_DARK,
            ),
        }

    @staticmethod
    def _inline_md_to_rl(text: str) -> str:
        """Convert **bold** markdown inside escaped XML text into <b>bold</b>."""
        escaped = escape(text)
        return re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", escaped)

    def _build_kpi_grid(self, kpis: list, doc_width: float, styles: dict) -> list:
        """Render KPI cards in rows of up to 3 columns."""
        if not kpis:
            return []
        flowables = [Paragraph("Key Performance Indicators", styles["section_h"])]
        clean_kpis = [k for k in kpis if isinstance(k, dict) and k.get("label")]
        if not clean_kpis:
            return []

        cols_per_row = min(3, len(clean_kpis))
        col_w = doc_width / cols_per_row
        for start in range(0, len(clean_kpis), cols_per_row):
            chunk = clean_kpis[start : start + cols_per_row]
            cells = []
            for kpi in chunk:
                inner = [
                    Paragraph(escape(str(kpi.get("label", ""))).upper(), styles["kpi_label"]),
                    Spacer(1, 3),
                    Paragraph(escape(str(kpi.get("value", "—"))), styles["kpi_val"]),
                ]
                ctx = str(kpi.get("context", "")).strip()
                if ctx:
                    inner.append(Spacer(1, 2))
                    inner.append(Paragraph(escape(ctx), styles["kpi_ctx"]))
                cells.append(inner)
            while len(cells) < cols_per_row:
                cells.append("")

            tbl = Table([cells], colWidths=[col_w] * cols_per_row)
            tbl.setStyle(
                TableStyle(
                    [
                        ("BACKGROUND", (0, 0), (-1, -1), BG_CARD),
                        ("LINEABOVE", (0, 0), (-1, 0), 2.5, BLUE),
                        ("BOX", (0, 0), (-1, -1), 0.5, BORDER_GRAY),
                        ("INNERGRID", (0, 0), (-1, -1), 4, colors.white),
                        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                        ("TOPPADDING", (0, 0), (-1, -1), 8),
                        ("BOTTOMPADDING", (0, 0), (-1, -1), 8),
                        ("LEFTPADDING", (0, 0), (-1, -1), 6),
                        ("RIGHTPADDING", (0, 0), (-1, -1), 6),
                    ]
                )
            )
            flowables.append(tbl)
            flowables.append(Spacer(1, 6))
        return flowables

    def _build_chart_blocks(self, figures: list, chart_narratives: list, doc_width: float, styles: dict) -> list:
        """Validate PNGs with PIL, preserve true aspect ratio, and pair each chart with its takeaway."""
        if not figures:
            return []

        narrative_map = {}
        for item in chart_narratives or []:
            if isinstance(item, dict) and item.get("title"):
                narrative_map[item["title"].strip().lower()] = str(item.get("takeaway", "")).strip()

        flowables = [Paragraph("Visual Analytics &amp; Insights", styles["section_h"])]

        for idx, fig in enumerate(figures, start=1):
            b64_str = fig.get("b64", "")
            title = fig.get("title", f"Figure {idx}")
            sandbox_cap = fig.get("caption", "")
            try:
                png_bytes = base64.b64decode(b64_str)
                with PILImage.open(io.BytesIO(png_bytes)) as pil_img:
                    px_w, px_h = pil_img.size
            except Exception:
                continue

            if px_w <= 0 or px_h <= 0:
                continue

            max_w = doc_width - 0.6 * cm
            max_h = 11.2 * cm
            aspect = px_h / float(px_w)
            disp_w = max_w
            disp_h = disp_w * aspect
            if disp_h > max_h:
                disp_h = max_h
                disp_w = disp_h / aspect

            img_flowable = Image(io.BytesIO(png_bytes), width=disp_w, height=disp_h)
            img_flowable.hAlign = "CENTER"

            matched_takeaway = (
                narrative_map.get(title.strip().lower())
                or (chart_narratives[idx - 1].get("takeaway") if idx - 1 < len(chart_narratives or []) and isinstance(chart_narratives[idx - 1], dict) else "")
                or sandbox_cap
            )

            block = [
                Paragraph(f"Figure {idx}: {escape(title)}", styles["sub_h"]),
                img_flowable,
            ]
            if matched_takeaway:
                block.append(Paragraph(escape(str(matched_takeaway)), styles["caption"]))
            else:
                block.append(Spacer(1, 8))

            # Frame each chart lightly
            card = Table([[block]], colWidths=[doc_width])
            card.setStyle(
                TableStyle(
                    [
                        ("BACKGROUND", (0, 0), (-1, -1), colors.white),
                        ("BOX", (0, 0), (-1, -1), 0.75, BORDER_GRAY),
                        ("TOPPADDING", (0, 0), (-1, -1), 8),
                        ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
                        ("LEFTPADDING", (0, 0), (-1, -1), 8),
                        ("RIGHTPADDING", (0, 0), (-1, -1), 8),
                    ]
                )
            )
            flowables.append(KeepTogether([card, Spacer(1, 10)]))

        return flowables

    def _build_data_table(self, df: "pd.DataFrame | None", doc_width: float, styles: dict) -> list:
        """Render a clean data snapshot table of the underlying SQL output."""
        if df is None or df.empty or "error" in df.columns:
            return []

        max_rows = 15
        max_cols = 6
        view_df = df.iloc[:max_rows, :max_cols]

        headers = [Paragraph(escape(str(c)), styles["tbl_head"]) for c in view_df.columns]
        rows = [headers]
        for _, row in view_df.iterrows():
            rows.append([Paragraph(escape(self._format_cell(v)), styles["tbl_cell"]) for v in row.tolist()])

        col_w = doc_width / len(view_df.columns)
        tbl = Table(rows, colWidths=[col_w] * len(view_df.columns), repeatRows=1)
        tbl.setStyle(
            TableStyle(
                [
                    ("BACKGROUND", (0, 0), (-1, 0), NAVY),
                    ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, BG_LIGHT]),
                    ("BOX", (0, 0), (-1, -1), 0.6, BORDER_GRAY),
                    ("INNERGRID", (0, 0), (-1, -1), 0.3, BORDER_GRAY),
                    ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                    ("TOPPADDING", (0, 0), (-1, -1), 5),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
                    ("LEFTPADDING", (0, 0), (-1, -1), 6),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 6),
                ]
            )
        )

        note = ""
        if len(df) > max_rows or len(df.columns) > max_cols:
            note = f"Showing top {len(view_df)} of {len(df)} rows and {len(view_df.columns)} of {len(df.columns)} columns."

        out = [Paragraph("Underlying Data Snapshot", styles["section_h"]), tbl]
        if note:
            out.append(Spacer(1, 3))
            out.append(Paragraph(note, styles["body_muted"]))
        out.append(Spacer(1, 6))
        return out

    def _build_recommendations(self, recs: list, doc_width: float, styles: dict) -> list:
        """Render prioritized recommendations with color-coded badges."""
        if not recs:
            return []
        clean_recs = [r for r in recs if isinstance(r, dict) and r.get("action")]
        if not clean_recs:
            return []

        flowables = [Paragraph("Prioritized Recommendations", styles["section_h"])]
        rows = [
            [
                Paragraph("Priority", styles["tbl_head"]),
                Paragraph("Action &amp; Analytical Rationale", styles["tbl_head"]),
                Paragraph("Monitor KPI", styles["tbl_head"]),
            ]
        ]

        badge_styles = []
        for idx, rec in enumerate(clean_recs, start=1):
            prio = str(rec.get("priority", "Medium")).strip().capitalize()
            if prio == "High":
                fg, bg = HIGH_RED, HIGH_BG
            elif prio == "Low":
                fg, bg = LOW_TEAL, LOW_BG
            else:
                prio = "Medium"
                fg, bg = MED_AMBER, MED_BG

            prio_para = Paragraph(
                f"<b>{escape(prio.upper())}</b>",
                ParagraphStyle("Prio", parent=styles["tbl_cell"], textColor=fg, alignment=TA_CENTER),
            )
            action_text = f"<b>{escape(str(rec.get('action', '')))}</b>"
            rationale = str(rec.get("rationale", "")).strip()
            if rationale:
                action_text += f"<br/><font color='#475569'>{escape(rationale)}</font>"
            kpi_text = escape(str(rec.get("kpi_to_monitor", "—")))

            rows.append([prio_para, Paragraph(action_text, styles["tbl_cell"]), Paragraph(kpi_text, styles["tbl_cell"])])
            badge_styles.append(("BACKGROUND", (0, idx), (0, idx), bg))

        tbl = Table(rows, colWidths=[2.2 * cm, doc_width - 5.7 * cm, 3.5 * cm], repeatRows=1)
        tbl.setStyle(
            TableStyle(
                [
                    ("BACKGROUND", (0, 0), (-1, 0), NAVY),
                    ("ROWBACKGROUNDS", (1, 1), (-1, -1), [colors.white, BG_LIGHT]),
                    ("BOX", (0, 0), (-1, -1), 0.6, BORDER_GRAY),
                    ("INNERGRID", (0, 0), (-1, -1), 0.3, BORDER_GRAY),
                    ("VALIGN", (0, 0), (-1, -1), "TOP"),
                    ("TOPPADDING", (0, 0), (-1, -1), 6),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
                    ("LEFTPADDING", (0, 0), (-1, -1), 6),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 6),
                    *badge_styles,
                ]
            )
        )
        flowables.append(tbl)
        flowables.append(Spacer(1, 8))
        return flowables

    def _build_markdown_fallback(self, raw_text: str, styles: dict) -> list:
        """Fallback renderer if the LLM output is Markdown rather than JSON."""
        flowables = []
        for raw_line in raw_text.splitlines():
            line = raw_line.strip()
            if not line:
                flowables.append(Spacer(1, 4))
                continue
            if line.startswith("### "):
                flowables.append(Paragraph(self._inline_md_to_rl(line[4:]), styles["sub_h"]))
            elif line.startswith("## "):
                flowables.append(Paragraph(self._inline_md_to_rl(line[3:]), styles["section_h"]))
            elif line.startswith("# "):
                flowables.append(Paragraph(self._inline_md_to_rl(line[2:]), styles["section_h"]))
            elif line.startswith(("- ", "* ")):
                flowables.append(Paragraph(f"&bull; {self._inline_md_to_rl(line[2:])}", styles["body"]))
            else:
                flowables.append(Paragraph(self._inline_md_to_rl(line), styles["body"]))
        return flowables

    def output_pdf(self, state: dict) -> dict:
        """Generate a structured, insight-rich BI PDF report with embedded charts and tables."""
        figures = state.get("figures", [])
        df = self._to_dataframe(state.get("df_v2"))
        execution_output = state.get("execution_output", "")
        sql_query = state.get("sql_v2", "")

        dataset_summary = (
            f"{len(df)} rows x {len(df.columns)} columns ({list(df.columns)})"
            if df is not None and not df.empty
            else "Empty or unavailable dataset"
        )
        charts_info = (
            "\n".join(
                f"{i}. Title: {f.get('title')} | Sandbox caption: {f.get('caption') or 'N/A'}"
                for i, f in enumerate(figures, start=1)
            )
            if figures
            else "No charts generated."
        )

        # 1) Ask the LLM for structured executive narrative JSON
        prompt = REPORT_PROMPT.format(
            question=state["question"],
            sql_query=sql_query,
            dataset_summary=dataset_summary,
            execution_output=execution_output[:8000],
            charts_info=charts_info,
        )
        report_response = self.client.generate(prompt=prompt, system_instruction=self.system_prompt)
        raw_report = self._extract_text(report_response)
        report_data = self._parse_report_json(raw_report)

        # 2) Setup ReportLab document, fonts & styles
        font_reg, font_bold, font_ital = _register_fonts()
        styles = self._build_styles(font_reg, font_bold, font_ital)

        self.output_dir.mkdir(parents=True, exist_ok=True)
        pdf_path = self.output_dir / f"analysis_report_{datetime.now():%Y%m%d_%H%M%S}.pdf"
        margin = 1.8 * cm
        doc = SimpleDocTemplate(
            str(pdf_path),
            pagesize=A4,
            leftMargin=margin,
            rightMargin=margin,
            topMargin=1.8 * cm,
            bottomMargin=1.8 * cm,
        )

        report_title = (
            str(report_data.get("report_title")).strip()
            if report_data and report_data.get("report_title")
            else "Business Intelligence Analysis Report"
        )
        subtitle = (
            str(report_data.get("subtitle")).strip()
            if report_data and report_data.get("subtitle")
            else f"Generated {datetime.now():%Y-%m-%d %H:%M}  |  {dataset_summary}"
        )

        story = []

        # 3) Executive Banner
        banner_table = Table(
            [
                [
                    [
                        Paragraph(escape(report_title), styles["banner_title"]),
                        Paragraph(escape(subtitle), styles["banner_sub"]),
                    ]
                ]
            ],
            colWidths=[doc.width],
        )
        banner_table.setStyle(
            TableStyle(
                [
                    ("BACKGROUND", (0, 0), (-1, -1), NAVY),
                    ("TOPPADDING", (0, 0), (-1, -1), 14),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 14),
                    ("LEFTPADDING", (0, 0), (-1, -1), 14),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 14),
                ]
            )
        )
        story.append(banner_table)
        story.append(Spacer(1, 8))

        # Question context bar
        q_table = Table(
            [[Paragraph(f"<b>Business Question:</b> {escape(state['question'])}", styles["question_box"])]],
            colWidths=[doc.width],
        )
        q_table.setStyle(
            TableStyle(
                [
                    ("BACKGROUND", (0, 0), (-1, -1), BG_LIGHT),
                    ("LINEBEFORE", (0, 0), (0, -1), 3, BLUE),
                    ("TOPPADDING", (0, 0), (-1, -1), 7),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 7),
                    ("LEFTPADDING", (0, 0), (-1, -1), 10),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 10),
                ]
            )
        )
        story.append(q_table)
        story.append(Spacer(1, 10))

        if report_data:
            # KPI Cards
            story.extend(self._build_kpi_grid(report_data.get("kpis", []), doc.width, styles))

            # Executive Summary
            exec_sum = str(report_data.get("executive_summary", "")).strip()
            if exec_sum:
                story.append(Paragraph("Executive Summary", styles["section_h"]))
                for para in exec_sum.split("\n\n"):
                    if para.strip():
                        story.append(Paragraph(escape(para.strip()), styles["body"]))
                story.append(Spacer(1, 6))

            # Visual Analytics & Charts
            story.extend(
                self._build_chart_blocks(
                    figures,
                    report_data.get("chart_narratives", []),
                    doc.width,
                    styles,
                )
            )

            # Key Analytical Findings
            findings = [f for f in report_data.get("key_findings", []) if isinstance(f, dict)]
            if findings:
                story.append(Paragraph("Key Analytical Findings", styles["section_h"]))
                for idx, f in enumerate(findings, start=1):
                    finding_block = [
                        Paragraph(f"{idx}. {escape(str(f.get('title', 'Finding')))}", styles["sub_h"]),
                        Paragraph(escape(str(f.get("insight", ""))), styles["body"]),
                    ]
                    ev = str(f.get("evidence", "")).strip()
                    imp = str(f.get("business_impact", "")).strip()
                    if ev:
                        finding_block.append(Paragraph(f"<b>Evidence:</b> {escape(ev)}", styles["body_muted"]))
                    if imp:
                        finding_block.append(Paragraph(f"<b>Business Impact:</b> {escape(imp)}", styles["body_muted"]))
                    finding_block.append(Spacer(1, 4))
                    story.append(KeepTogether(finding_block))

            # Underlying Data Snapshot Table
            story.extend(self._build_data_table(df, doc.width, styles))

            # Prioritized Recommendations
            story.extend(self._build_recommendations(report_data.get("recommendations", []), doc.width, styles))

            # Limitations & Next Steps
            lims = [str(x).strip() for x in (report_data.get("limitations_and_next_steps") or []) if str(x).strip()]
            if lims:
                story.append(Paragraph("Data Limitations &amp; Next Steps", styles["section_h"]))
                for item in lims:
                    story.append(Paragraph(f"&bull; {escape(item)}", styles["body"]))
        else:
            # Fallback Markdown rendering + still include Charts and Data Table
            story.extend(self._build_markdown_fallback(raw_report, styles))
            story.extend(self._build_chart_blocks(figures, [], doc.width, styles))
            story.extend(self._build_data_table(df, doc.width, styles))

        doc.build(
            story,
            canvasmaker=lambda *args, **kwargs: _NumberedCanvas(
                *args, header_title=report_title, font_name=font_reg, **kwargs
            ),
        )
        return {"pdf_path": str(pdf_path)}
