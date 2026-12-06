const API_BASE = (import.meta.env.VITE_API_BASE || "").replace(/\/$/, "");

export function apiUrl(path) {
  return `${API_BASE}${path}`;
}

export function getUserId() {
  const key = "analyst_agent_user_id";
  let id = localStorage.getItem(key);
  if (!id) {
    id = crypto.randomUUID ? crypto.randomUUID() : `user-${Date.now()}`;
    localStorage.setItem(key, id);
  }
  return id;
}

export async function streamSSE(url, body, onEvent) {
  let response;
  try {
    response = await fetch(apiUrl(url), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch (err) {
    throw new Error(`Network error connecting to backend: ${err.message || err}`);
  }

  if (!response.ok) {
    let detail = `HTTP ${response.status} ${response.statusText}`;
    try {
      const errJson = await response.json();
      if (errJson?.detail) {
        detail = typeof errJson.detail === "string" ? errJson.detail : JSON.stringify(errJson.detail);
      }
    } catch {
      // Ignore non-JSON error body
    }
    throw new Error(detail);
  }

  if (!response.body) {
    throw new Error("Empty response stream from server.");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";

  const processBlock = (block) => {
    const lines = block.split(/\r?\n/);
    const dataLines = [];
    for (const line of lines) {
      if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (!dataLines.length) return;
    const raw = dataLines.join("\n").trim();
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw);
      onEvent(parsed);
    } catch {
      // Ignore unparsable lines per contract
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const parts = buffer.split(/\r?\n\r?\n/);
    buffer = parts.pop() || "";
    for (const part of parts) {
      if (part.trim()) processBlock(part);
    }
  }

  if (buffer.trim()) {
    processBlock(buffer);
  }
}

export function applyEvent(turn, event) {
  if (!event || typeof event !== "object") return turn;

  if (event.error) {
    return {
      ...turn,
      error: typeof event.error === "string" ? event.error : JSON.stringify(event.error),
      status: "error",
      stage: "error",
    };
  }

  if (event.status === "completed") {
    if (turn.status === "awaiting_decision" && turn.interrupt) {
      return turn;
    }
    if (turn.status === "error") {
      return turn;
    }
    return {
      ...turn,
      status: "done",
      stage: "done",
    };
  }

  const node = event.node;
  const data = event.data;

  switch (node) {
    case "thread_init":
      return {
        ...turn,
        threadId: event.thread_id || turn.threadId,
      };

    case "route_intent":
      return {
        ...turn,
        intent: data?.intent || turn.intent,
        stage: "route_intent",
      };

    case "generate_sql_v1":
      return {
        ...turn,
        sqlV1: data?.sql_v1 ?? turn.sqlV1,
        stage: "generate_sql_v1",
      };

    case "execute_sql_v1":
      return {
        ...turn,
        dfV1: data?.df_v1 ?? turn.dfV1,
        stage: "execute_sql_v1",
      };

    case "reflect_sql_v1":
      return {
        ...turn,
        sqlV2: data?.sql_v2 ?? turn.sqlV2,
        stage: "reflect_sql_v1",
      };

    case "interrupt_event":
      return {
        ...turn,
        interrupt: data || null,
        sqlV2: data?.sql_v2 ?? turn.sqlV2,
        status: "awaiting_decision",
        stage: "awaiting_decision",
      };

    case "human_approval_node":
      return {
        ...turn,
        interrupt: null,
        status: "streaming",
      };

    case "execute_sql_v2":
      return {
        ...turn,
        dfV2: data?.df_v2 ?? turn.dfV2,
        answer: data?.result && !Array.isArray(data?.df_v2) ? String(data.result) : turn.answer,
        stage: "execute_sql_v2",
      };

    case "execute_sql_v2_for_analysis":
      return {
        ...turn,
        dfV2: data?.df_v2 ?? turn.dfV2,
        figures: [],
        executionOutput: "",
        analysisCode: "",
        reflection: "",
        score: null,
        pdfPath: "",
        stage: "execute_sql_v2_for_analysis",
      };

    case "plan_advanced_analysis":
    case "python_code_generator": {
      const codeText =
        typeof data === "string"
          ? data
          : data?.analysis_plan_code ?? data?.code ?? (data ? JSON.stringify(data, null, 2) : "");
      return {
        ...turn,
        code: codeText || turn.code,
        analysisCode: codeText || turn.analysisCode,
        analysisAttempts: data?.analysis_attempts ?? turn.analysisAttempts,
        stage: node,
      };
    }

    case "execution": {
      const parts = [];
      if (turn.code) parts.push(turn.code);
      if (data?.execution_output) {
        parts.push(`--- Execution Output ---\n${data.execution_output}`);
      }
      return {
        ...turn,
        code: parts.join("\n\n"),
        executionOutput: data?.execution_output ?? turn.executionOutput,
        figures: Array.isArray(data?.figures) ? data.figures : turn.figures,
        stage: "execution",
      };
    }

    case "reflect_advanced_analysis": {
      const parts = [];
      if (turn.code) parts.push(turn.code);
      if (data?.analysis_plan_score !== undefined) {
        parts.push(`--- Quality Score: ${data.analysis_plan_score}/10 ---`);
      }
      return {
        ...turn,
        code: parts.join("\n\n"),
        score: data?.analysis_plan_score ?? turn.score,
        reflection: data?.reflection ?? turn.reflection,
        stage: "reflect_advanced_analysis",
      };
    }

    case "output_pdf": {
      const parts = [];
      if (turn.code) parts.push(turn.code);
      if (data?.pdf_path) {
        parts.push(`--- Report Generated ---\nPDF saved at: ${data.pdf_path}`);
      }
      return {
        ...turn,
        code: parts.join("\n\n"),
        pdfPath: data?.pdf_path ?? turn.pdfPath,
        stage: "output_pdf",
      };
    }

    case "search_web":
      return {
        ...turn,
        answer: (turn.answer || "") + (event.token ?? data?.result ?? ""),
        stage: "search_web",
      };

    default:
      return turn;
  }
}
