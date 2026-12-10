import { useEffect, useRef, useState } from "react";
import { applyEvent, endDatabaseSession, getUserId, streamSSE } from "./api.js";
import Turn from "./Turn.jsx";
import DbUploadModal from "./components/DbUploadModal.jsx";
import {
  AlertIcon,
  BrandMark,
  CheckIcon,
  CloseIcon,
  DatabaseIcon,
  MenuIcon,
  MessageSquareIcon,
  PlusIcon,
  SendIcon,
  StopIcon,
  TrashIcon,
  UploadIcon,
} from "./components/Icons.jsx";

const EXAMPLE_PROMPTS = [
  {
    tag: "Trend Analysis",
    title: "Sales Performance Over Time",
    prompt: "Analyze sales performance over time.",
  },
  {
    tag: "Product Ranking",
    title: "Top-Performing Products",
    prompt: "Identify the top-performing products.",
  },
  {
    tag: "Anomaly Detection",
    title: "Customer & Activity Trends",
    prompt: "Find unusual trends in customer activity.",
  },
  {
    tag: "Executive Summary",
    title: "Key Dataset Insights",
    prompt: "Summarize the key insights from this dataset.",
  },
];

const CONVERSATIONS_STORAGE_KEY = "analyst_agent_conversations_v1";
const DB_SESSION_STORAGE_KEY = "analyst_agent_db_session_v1";

function createEmptyTurn(question) {
  return {
    question,
    threadId: null,
    intent: null,
    stage: "route_intent",
    completedNodes: [],
    lastDecision: null,
    sqlV1: "",
    dfV1: null,
    sqlV2: "",
    dfV2: null,
    answer: "",
    code: "",
    analysisCode: "",
    executionOutput: "",
    executionOk: null,
    figures: [],
    reflection: "",
    score: null,
    analysisAttempts: null,
    pdfPath: "",
    interrupt: null,
    status: "streaming",
    error: null,
  };
}

function createConversation() {
  return {
    id: crypto.randomUUID ? crypto.randomUUID() : `conv-${Date.now()}`,
    title: "New Analysis",
    createdAt: new Date().toISOString(),
    turns: [],
  };
}

function loadInitialConversations() {
  try {
    const raw = localStorage.getItem(CONVERSATIONS_STORAGE_KEY);
    if (!raw) return [createConversation()];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) return [createConversation()];
    return parsed.map((conv) => ({
      ...conv,
      turns: Array.isArray(conv.turns)
        ? conv.turns.map((t) =>
            t.status === "streaming"
              ? { ...t, status: "stopped", stage: "stopped" }
              : t
          )
        : [],
    }));
  } catch {
    return [createConversation()];
  }
}

function loadInitialDbSession() {
  try {
    const raw = sessionStorage.getItem(DB_SESSION_STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export default function App() {
  const [conversations, setConversations] = useState(loadInitialConversations);
  const [activeConvId, setActiveConvId] = useState(() => loadInitialConversations()[0].id);
  const [dbSession, setDbSession] = useState(loadInitialDbSession);
  const [dbModalOpen, setDbModalOpen] = useState(false);
  const [dbNotice, setDbNotice] = useState(null);
  const [endingSession, setEndingSession] = useState(false);

  const [input, setInput] = useState("");
  const [streamingIndex, setStreamingIndex] = useState(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const bottomRef = useRef(null);
  const textareaRef = useRef(null);
  const abortControllerRef = useRef(null);
  const userIdRef = useRef(getUserId());

  const activeConv =
    conversations.find((c) => c.id === activeConvId) || conversations[0];
  const turns = activeConv?.turns || [];

  const latestTurn = turns[turns.length - 1];
  const hasPendingInterrupt = latestTurn?.status === "awaiting_decision";
  const busy = streamingIndex !== null || hasPendingInterrupt;

  useEffect(() => {
    try {
      // Avoid exceeding localStorage quota with large base64 PNG figures across many sessions
      const slim = conversations.slice(0, 20).map((conv) => ({
        ...conv,
        turns: conv.turns.map((t) => ({
          ...t,
          figures: Array.isArray(t.figures) ? t.figures.slice(0, 4) : [],
        })),
      }));
      localStorage.setItem(CONVERSATIONS_STORAGE_KEY, JSON.stringify(slim));
    } catch {
      // Ignore storage quota errors gracefully
    }
  }, [conversations]);

  useEffect(() => {
    try {
      if (dbSession) {
        sessionStorage.setItem(DB_SESSION_STORAGE_KEY, JSON.stringify(dbSession));
      } else {
        sessionStorage.removeItem(DB_SESSION_STORAGE_KEY);
      }
    } catch {
      // Ignore sessionStorage failures
    }
  }, [dbSession]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [turns.length, latestTurn?.answer, latestTurn?.stage, latestTurn?.interrupt]);

  useEffect(() => {
    if (!dbNotice) return;
    const timer = setTimeout(() => setDbNotice(null), 5000);
    return () => clearTimeout(timer);
  }, [dbNotice]);

  const updateActiveTurns = (updater) => {
    setConversations((prev) =>
      prev.map((conv) => {
        if (conv.id !== activeConv.id) return conv;
        const nextTurns = updater(conv.turns);
        const firstQuestion = nextTurns[0]?.question;
        return {
          ...conv,
          title: firstQuestion
            ? firstQuestion.length > 42
              ? `${firstQuestion.slice(0, 42)}…`
              : firstQuestion
            : "New Analysis",
          turns: nextTurns,
        };
      })
    );
  };

  const updateTurnAt = (convId, index, updater) => {
    setConversations((prev) =>
      prev.map((conv) => {
        if (conv.id !== convId) return conv;
        const nextTurns = conv.turns.map((t, i) => (i === index ? updater(t) : t));
        const firstQuestion = nextTurns[0]?.question;
        return {
          ...conv,
          title: firstQuestion
            ? firstQuestion.length > 42
              ? `${firstQuestion.slice(0, 42)}…`
              : firstQuestion
            : "New Analysis",
          turns: nextTurns,
        };
      })
    );
  };

  async function submitQuestion(rawQuestion) {
    const question = rawQuestion.trim();
    if (!question || busy) return;

    const targetConvId = activeConv.id;
    const newIndex = turns.length;

    setInput("");
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
    }

    updateActiveTurns((prevTurns) => [...prevTurns, createEmptyTurn(question)]);
    setStreamingIndex(newIndex);

    const controller = new AbortController();
    abortControllerRef.current = controller;

    const payload = {
      question,
      user_id: userIdRef.current,
    };
    if (dbSession?.fileId) {
      payload.file_id = dbSession.fileId;
    }

    try {
      const result = await streamSSE(
        "/api/v1/analyst/sql_gen",
        payload,
        (event) => {
          updateTurnAt(targetConvId, newIndex, (t) => applyEvent(t, event));
        },
        { signal: controller.signal }
      );

      updateTurnAt(targetConvId, newIndex, (t) => {
        if (t.status !== "streaming") return t;
        if (result && !result.receivedTerminal && !t.answer && !t.sqlV2 && t.dfV2 === null) {
          return {
            ...t,
            error: "Stream closed before completion.",
            status: "error",
            stage: "error",
          };
        }
        return { ...t, status: "done", stage: "done" };
      });
    } catch (err) {
      if (err?.name === "AbortError") {
        updateTurnAt(targetConvId, newIndex, (t) => ({
          ...t,
          status: "stopped",
          stage: "stopped",
        }));
      } else {
        updateTurnAt(targetConvId, newIndex, (t) => ({
          ...t,
          error: err.message || "Request failed",
          status: "error",
          stage: "error",
        }));
      }
    } finally {
      abortControllerRef.current = null;
      setStreamingIndex(null);
    }
  }

  async function handleDecision(index, decision) {
    const target = turns[index];
    if (!target || streamingIndex !== null) return;

    const targetConvId = activeConv.id;
    setStreamingIndex(index);
    updateTurnAt(targetConvId, index, (t) => ({
      ...t,
      interrupt: null,
      error: null,
      lastDecision: decision,
      status: "streaming",
    }));

    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      await streamSSE(
        "/api/v1/analyst/sql_resume",
        {
          decision,
          thread_id: target.threadId,
          user_id: userIdRef.current,
        },
        (event) => {
          updateTurnAt(targetConvId, index, (t) => applyEvent(t, event));
        },
        { signal: controller.signal }
      );
      updateTurnAt(targetConvId, index, (t) =>
        t.status === "streaming" ? { ...t, status: "done", stage: "done" } : t
      );
    } catch (err) {
      if (err?.name === "AbortError") {
        updateTurnAt(targetConvId, index, (t) => ({
          ...t,
          status: "stopped",
          stage: "stopped",
        }));
      } else {
        updateTurnAt(targetConvId, index, (t) => ({
          ...t,
          error: err.message || "Resume request failed",
          status: "error",
          stage: "error",
        }));
      }
    } finally {
      abortControllerRef.current = null;
      setStreamingIndex(null);
    }
  }

  function handleStopStreaming() {
    abortControllerRef.current?.abort();
  }

  function handleNewAnalysis() {
    if (busy) return;
    if (turns.length === 0) {
      setSidebarOpen(false);
      return;
    }
    const fresh = createConversation();
    setConversations((prev) => [fresh, ...prev]);
    setActiveConvId(fresh.id);
    setSidebarOpen(false);
  }

  function handleSelectConversation(id) {
    if (busy) return;
    setActiveConvId(id);
    setSidebarOpen(false);
  }

  function handleDeleteConversation(e, id) {
    e.stopPropagation();
    if (busy) return;
    setConversations((prev) => {
      const remaining = prev.filter((c) => c.id !== id);
      if (remaining.length === 0) {
        const fresh = createConversation();
        setActiveConvId(fresh.id);
        return [fresh];
      }
      if (id === activeConvId) {
        setActiveConvId(remaining[0].id);
      }
      return remaining;
    });
  }

  async function handleEndDatabaseSession() {
    if (!dbSession?.fileId || endingSession) return;
    setEndingSession(true);
    setDbNotice(null);
    try {
      await endDatabaseSession(dbSession.fileId);
      const oldName = dbSession.filename;
      setDbSession(null);
      setDbNotice({
        type: "success",
        text: `Ended session for ${oldName}.`,
      });
    } catch (err) {
      setDbNotice({
        type: "error",
        text: err.message || "Could not end database session.",
      });
    } finally {
      setEndingSession(false);
    }
  }

  function handleUploadSuccess(session) {
    setDbSession(session);
    setDbNotice({
      type: "success",
      text: `Connected ${session.filename} (${session.fileId.slice(0, 8)}).`,
    });
  }

  function handleSubmit(e) {
    if (e) e.preventDefault();
    submitQuestion(input);
  }

  function handleKeyDown(e) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  }

  function handleTextareaChange(e) {
    setInput(e.target.value);
    const el = e.target;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 144)}px`;
  }

  const connectionState =
    streamingIndex !== null
      ? { label: "Streaming", tone: "streaming" }
      : hasPendingInterrupt
      ? { label: "Awaiting Review", tone: "warning" }
      : latestTurn?.status === "error"
      ? { label: "Attention Needed", tone: "error" }
      : { label: "Ready", tone: "ready" };

  return (
    <div className="app-shell">
      {sidebarOpen && (
        <div
          className="sidebar-backdrop"
          onClick={() => setSidebarOpen(false)}
          aria-hidden="true"
        />
      )}

      <aside className={`sidebar ${sidebarOpen ? "is-open" : ""}`} aria-label="Sidebar navigation">
        <div className="sidebar-top">
          <div className="brand-row">
            <div className="brand-mark">
              <BrandMark size={19} />
            </div>
            <div className="brand-copy">
              <div className="brand-name">Analyst-Agent</div>
              <div className="brand-sub">AI Data Analytics</div>
            </div>
            <button
              type="button"
              className="sidebar-close-btn"
              onClick={() => setSidebarOpen(false)}
              aria-label="Close sidebar"
            >
              <CloseIcon size={16} />
            </button>
          </div>

          <button
            type="button"
            className="new-analysis-btn"
            onClick={handleNewAnalysis}
            disabled={busy}
          >
            <PlusIcon size={15} />
            <span>New Analysis</span>
          </button>
        </div>

        {/* Database Session Integration (/upload-database & /session/{file_id}/end) */}
        <div className="sidebar-block">
          <div className="sidebar-section-title">Database Session</div>
          {dbSession ? (
            <div className="db-session-card">
              <div className="db-session-info">
                <span className="db-active-dot" aria-hidden="true" />
                <div className="db-session-text">
                  <strong title={dbSession.filename}>{dbSession.filename}</strong>
                  <span title={dbSession.fileId}>Session {dbSession.fileId.slice(0, 8)}</span>
                </div>
              </div>
              <div className="db-session-actions">
                <button
                  type="button"
                  className="sidebar-mini-btn"
                  onClick={() => setDbModalOpen(true)}
                  disabled={busy || endingSession}
                >
                  Replace
                </button>
                <button
                  type="button"
                  className="sidebar-mini-btn is-danger"
                  onClick={handleEndDatabaseSession}
                  disabled={busy || endingSession}
                >
                  {endingSession ? "Ending..." : "End Session"}
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              className="upload-db-trigger"
              onClick={() => setDbModalOpen(true)}
              disabled={busy}
            >
              <UploadIcon size={15} />
              <span>Upload SQLite DB</span>
            </button>
          )}
        </div>

        {/* Conversation History */}
        <div className="sidebar-block sidebar-history">
          <div className="sidebar-section-title">
            <span>Analyses ({conversations.length})</span>
          </div>
          <ul className="conv-list">
            {conversations.map((conv) => {
              const isActive = conv.id === activeConv?.id;
              return (
                <li key={conv.id}>
                  <button
                    type="button"
                    className={`conv-item ${isActive ? "is-active" : ""}`}
                    onClick={() => handleSelectConversation(conv.id)}
                    disabled={busy && !isActive}
                  >
                    <MessageSquareIcon size={14} />
                    <span className="conv-title">{conv.title}</span>
                    {conversations.length > 1 && !busy && (
                      <span
                        role="button"
                        tabIndex={0}
                        className="conv-delete"
                        title="Remove from local history"
                        aria-label={`Remove ${conv.title}`}
                        onClick={(e) => handleDeleteConversation(e, conv.id)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            handleDeleteConversation(e, conv.id);
                          }
                        }}
                      >
                        <TrashIcon size={12} />
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>

        <div className="sidebar-footer">
          <div className="sidebar-meta-row">
            <DatabaseIcon size={13} />
            <span>SQLite &middot; LangGraph &middot; SSE</span>
          </div>
        </div>
      </aside>

      <div className="workspace-main">
        <header className="workspace-header">
          <div className="header-inner">
            <div className="header-left">
              <button
                type="button"
                className="mobile-menu-btn"
                onClick={() => setSidebarOpen(true)}
                aria-label="Open navigation sidebar"
              >
                <MenuIcon size={18} />
              </button>
              <div>
                <h1 className="header-title">Analyst-Agent</h1>
                <p className="header-subtitle">Your AI-powered data analysis assistant</p>
              </div>
            </div>

            <div className="header-right">
              {dbSession ? (
                <button
                  type="button"
                  className="header-db-pill is-connected"
                  onClick={() => setDbModalOpen(true)}
                  title={`Connected database: ${dbSession.filename}`}
                >
                  <DatabaseIcon size={13} />
                  <span>{dbSession.filename}</span>
                </button>
              ) : (
                <button
                  type="button"
                  className="header-db-pill"
                  onClick={() => setDbModalOpen(true)}
                >
                  <UploadIcon size={13} />
                  <span>Connect DB</span>
                </button>
              )}

              <span className={`conn-pill conn-${connectionState.tone}`}>
                <span className="conn-dot" aria-hidden="true" />
                <span>{connectionState.label}</span>
              </span>
            </div>
          </div>
        </header>

        {dbNotice && (
          <div className={`toast-banner toast-${dbNotice.type}`} role="status">
            {dbNotice.type === "success" ? <CheckIcon size={14} /> : <AlertIcon size={14} />}
            <span>{dbNotice.text}</span>
            <button
              type="button"
              className="toast-close"
              onClick={() => setDbNotice(null)}
              aria-label="Dismiss notification"
            >
              <CloseIcon size={13} />
            </button>
          </div>
        )}

        <main className="workspace-scroll">
          <div className="workspace-content">
            {turns.length === 0 ? (
              <section className="welcome-view">
                <div className="welcome-badge">
                  <BrandMark size={22} />
                </div>
                <h2 className="welcome-heading">Turn your data into actionable insights.</h2>
                <p className="welcome-desc">
                  Ask questions about your data, generate SQL queries, explore trends, and create
                  meaningful visualizations with your AI analyst.
                </p>

                <div className="prompt-grid">
                  {EXAMPLE_PROMPTS.map((item) => (
                    <button
                      key={item.prompt}
                      type="button"
                      className="prompt-card"
                      disabled={busy}
                      onClick={() => submitQuestion(item.prompt)}
                    >
                      <span className="prompt-tag">{item.tag}</span>
                      <strong className="prompt-title">{item.title}</strong>
                      <span className="prompt-text">{item.prompt}</span>
                    </button>
                  ))}
                </div>
              </section>
            ) : (
              <div className="turns-stack">
                {turns.map((turn, idx) => (
                  <Turn
                    key={idx}
                    turn={turn}
                    isStreaming={streamingIndex === idx}
                    onDecision={(decision) => handleDecision(idx, decision)}
                    onRetry={(q) => submitQuestion(q)}
                  />
                ))}
              </div>
            )}
            <div ref={bottomRef} />
          </div>
        </main>

        <footer className="composer-dock">
          <form className="composer-form" onSubmit={handleSubmit}>
            <div className={`composer-box ${busy ? "is-busy" : ""}`}>
              <textarea
                ref={textareaRef}
                rows={1}
                placeholder={
                  hasPendingInterrupt
                    ? "Select an approval option above to resume..."
                    : "Ask a question about your data, SQL metrics, or market trends..."
                }
                value={input}
                disabled={busy}
                onChange={handleTextareaChange}
                onKeyDown={handleKeyDown}
                aria-label="Analysis prompt"
              />
              <div className="composer-bar">
                <div className="composer-hints">
                  <span className="shortcut-hint">Enter to send &middot; Shift+Enter for new line</span>
                  {dbSession && (
                    <span className="composer-db-tag">
                      Using <strong>{dbSession.filename}</strong>
                    </span>
                  )}
                </div>

                <div className="composer-buttons">
                  {streamingIndex !== null ? (
                    <button
                      type="button"
                      className="stop-btn"
                      onClick={handleStopStreaming}
                    >
                      <StopIcon size={13} />
                      <span>Stop</span>
                    </button>
                  ) : (
                    <button
                      type="submit"
                      className="send-btn"
                      disabled={busy || !input.trim()}
                    >
                      <SendIcon size={14} />
                      <span>Analyze</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          </form>
        </footer>
      </div>

      <DbUploadModal
        isOpen={dbModalOpen}
        onClose={() => setDbModalOpen(false)}
        onSuccess={handleUploadSuccess}
      />
    </div>
  );
}
