const API_BASE = ((import.meta.env && import.meta.env.VITE_API_BASE) || "").replace(/\/$/, "");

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

async function parseErrorResponse(response) {
  let detail = `HTTP ${response.status} ${response.statusText}`.trim();
  try {
    const text = await response.text();
    if (!text) return detail;
    try {
      const errJson = JSON.parse(text);
      if (errJson?.detail) {
        detail =
          typeof errJson.detail === "string"
            ? errJson.detail
            : JSON.stringify(errJson.detail);
      } else if (errJson?.message) {
        detail = String(errJson.message);
      }
    } catch {
      detail = text.slice(0, 300);
    }
  } catch {
    // Ignore body read failures
  }
  return detail;
}

export async function uploadDatabase(file, apiKey = "") {
  const formData = new FormData();
  formData.append("file", file);

  const headers = {};
  if (apiKey && apiKey.trim()) {
    headers["X-API-Key"] = apiKey.trim();
  }

  let response;
  try {
    response = await fetch(apiUrl("/upload-database"), {
      method: "POST",
      headers,
      body: formData,
    });
  } catch (err) {
    throw new Error(`Network error uploading database: ${err.message || err}`);
  }

  if (!response.ok) {
    const detail = await parseErrorResponse(response);
    throw new Error(detail);
  }

  return response.json();
}

export async function endDatabaseSession(fileId) {
  if (!fileId) {
    throw new Error("No active database session to end.");
  }

  let response;
  try {
    response = await fetch(apiUrl(`/session/${encodeURIComponent(fileId)}/end`), {
      method: "POST",
    });
  } catch (err) {
    throw new Error(`Network error ending database session: ${err.message || err}`);
  }

  if (!response.ok) {
    const detail = await parseErrorResponse(response);
    throw new Error(detail);
  }

  return response.json();
}

export async function streamSSE(url, body, onEvent, { signal } = {}) {
  let response;
  try {
    response = await fetch(apiUrl(url), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (err?.name === "AbortError") {
      throw err;
    }
    throw new Error(`Network error connecting to backend: ${err.message || err}`);
  }

  if (!response.ok) {
    const detail = await parseErrorResponse(response);
    throw new Error(detail);
  }

  if (!response.body) {
    throw new Error("Empty response stream from server.");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let receivedTerminal = false;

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
    if (!raw || raw === "[DONE]") {
      if (raw === "[DONE]") receivedTerminal = true;
      return;
    }
    try {
      const parsed = JSON.parse(raw);
      if (
        parsed?.status === "completed" ||
        parsed?.node === "interrupt_event" ||
        parsed?.error
      ) {
        receivedTerminal = true;
      }
      onEvent(parsed);
    } catch {
      // Ignore unparsable SSE frames per contract
    }
  };

  try {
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

    const remaining = decoder.decode();
    if (remaining) buffer += remaining;
    if (buffer.trim()) {
      processBlock(buffer);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Ignore lock release errors
    }
  }

  return { receivedTerminal };
}

function addCompletedNode(completedNodes, nodeName) {
  if (!nodeName) return completedNodes || [];
  const prev = Array.isArray(completedNodes) ? completedNodes : [];
  if (prev.includes(nodeName)) return prev;
  return [...prev, nodeName];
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
  const completedNodes = addCompletedNode(turn.completedNodes, node);

  switch (node) {
    case "thread_init":
      return {
        ...turn,
        threadId: event.thread_id || turn.threadId,
      };

    case "route_intent":
      return {
        ...turn,
        completedNodes,
        intent: data?.intent || turn.intent,
        stage: "route_intent",
      };

    case "generate_sql_v1":
      return {
        ...turn,
        completedNodes,
        sqlV1: data?.sql_v1 ?? turn.sqlV1,
        stage: "generate_sql_v1",
      };

    case "execute_sql_v1":
      return {
        ...turn,
        completedNodes,
        dfV1: data?.df_v1 ?? turn.dfV1,
        stage: "execute_sql_v1",
      };

    case "reflect_sql_v1":
      return {
        ...turn,
        completedNodes,
        sqlV2: data?.sql_v2 ?? turn.sqlV2,
        stage: "reflect_sql_v1",
      };

    case "interrupt_event":
      return {
        ...turn,
        completedNodes,
        interrupt: data || null,
        sqlV2: data?.sql_v2 ?? turn.sqlV2,
        status: "awaiting_decision",
        stage: "awaiting_decision",
      };

    case "human_approval_node": {
      const decision = data?.user_decision || turn.lastDecision;
      const isRewrite = decision === "Reject & Rewrite";
      return {
        ...turn,
        completedNodes: isRewrite ? ["route_intent"] : completedNodes,
        interrupt: null,
        lastDecision: decision,
        ...(isRewrite
          ? {
              sqlV1: "",
              dfV1: null,
              sqlV2: "",
            }
          : {}),
        status: "streaming",
      };
    }

    case "execute_sql_v2":
      return {
        ...turn,
        completedNodes,
        dfV2: data?.df_v2 ?? turn.dfV2,
        answer: data?.result && !Array.isArray(data?.df_v2) ? String(data.result) : turn.answer,
        stage: "execute_sql_v2",
      };

    case "execute_sql_v2_for_analysis":
      return {
        ...turn,
        completedNodes,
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
        completedNodes,
        code: codeText || turn.code,
        analysisCode: codeText || turn.analysisCode,
        analysisAttempts: data?.analysis_attempts ?? turn.analysisAttempts,
        stage: node,
      };
    }

    case "execution": {
      return {
        ...turn,
        completedNodes,
        executionOutput: data?.execution_output ?? turn.executionOutput,
        executionOk: data?.execution_ok ?? turn.executionOk,
        figures: Array.isArray(data?.figures) ? data.figures : turn.figures,
        stage: "execution",
      };
    }

    case "reflect_advanced_analysis": {
      return {
        ...turn,
        completedNodes,
        score: data?.analysis_plan_score ?? turn.score,
        reflection: data?.reflection ?? turn.reflection,
        stage: "reflect_advanced_analysis",
      };
    }

    case "output_pdf": {
      return {
        ...turn,
        completedNodes,
        pdfPath: data?.pdf_path ?? turn.pdfPath,
        stage: "output_pdf",
      };
    }

    case "search_web": {
      const incomingChunk =
        typeof event.token === "string"
          ? event.token
          : typeof event.delta === "string"
          ? event.delta
          : typeof event.chunk === "string"
          ? event.chunk
          : typeof data?.result === "string"
          ? data.result
          : "";
      return {
        ...turn,
        completedNodes,
        answer: (turn.answer || "") + incomingChunk,
        stage: "search_web",
      };
    }

    default:
      return turn;
  }
}
