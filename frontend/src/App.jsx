import { useEffect, useRef, useState } from "react";
import { applyEvent, getUserId, streamSSE } from "./api.js";
import Turn from "./Turn.jsx";

const EXAMPLE_QUERIES = [
  {
    tag: "Revenue Analytics",
    title: "Top 5 Products by Revenue",
    prompt: "What are our top 5 products by sales revenue?",
  },
  {
    tag: "Color & Category",
    title: "Revenue by Product Color",
    prompt: "What are the top 5 colors that achieved the highest revenue across all products?",
  },
  {
    tag: "Brand Performance",
    title: "Sales Volume by Brand",
    prompt: "Compare total units sold and sales revenue across all brands.",
  },
  {
    tag: "Web Research",
    title: "Market Context Search",
    prompt: "What are the key retail inventory KPIs every e-commerce brand should track?",
  },
];

function createEmptyTurn(question) {
  return {
    question,
    threadId: null,
    intent: null,
    stage: "route_intent",
    sqlV1: "",
    dfV1: null,
    sqlV2: "",
    dfV2: null,
    answer: "",
    code: "",
    analysisCode: "",
    executionOutput: "",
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

export default function App() {
  const [turns, setTurns] = useState([]);
  const [input, setInput] = useState("");
  const [streamingIndex, setStreamingIndex] = useState(null);
  const bottomRef = useRef(null);
  const turnRefs = useRef([]);
  const userIdRef = useRef(getUserId());

  const latestTurn = turns[turns.length - 1];
  const hasPendingInterrupt = latestTurn?.status === "awaiting_decision";
  const busy = streamingIndex !== null || hasPendingInterrupt;

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [turns]);

  const updateTurnAt = (index, updater) => {
    setTurns((prev) => prev.map((t, i) => (i === index ? updater(t) : t)));
  };

  async function submitQuestion(rawQuestion) {
    const question = rawQuestion.trim();
    if (!question || busy) return;

    const newIndex = turns.length;
    setInput("");
    setTurns((prev) => [...prev, createEmptyTurn(question)]);
    setStreamingIndex(newIndex);

    try {
      await streamSSE(
        "/api/v1/analyst/sql_gen",
        { question, user_id: userIdRef.current },
        (event) => {
          updateTurnAt(newIndex, (t) => applyEvent(t, event));
        }
      );
      updateTurnAt(newIndex, (t) =>
        t.status === "streaming" ? { ...t, status: "done", stage: "done" } : t
      );
    } catch (err) {
      updateTurnAt(newIndex, (t) => ({
        ...t,
        error: err.message || "Request failed",
        status: "error",
        stage: "error",
      }));
    } finally {
      setStreamingIndex(null);
    }
  }

  function handleSubmit(e) {
    if (e) e.preventDefault();
    submitQuestion(input);
  }

  async function handleDecision(index, decision) {
    const target = turns[index];
    if (!target || streamingIndex !== null) return;

    setStreamingIndex(index);
    updateTurnAt(index, (t) => ({
      ...t,
      interrupt: null,
      error: null,
      status: "streaming",
    }));

    try {
      await streamSSE(
        "/api/v1/analyst/sql_resume",
        {
          decision,
          thread_id: target.threadId,
          user_id: userIdRef.current,
        },
        (event) => {
          updateTurnAt(index, (t) => applyEvent(t, event));
        }
      );
      updateTurnAt(index, (t) =>
        t.status === "streaming" ? { ...t, status: "done", stage: "done" } : t
      );
    } catch (err) {
      updateTurnAt(index, (t) => ({
        ...t,
        error: err.message || "Resume request failed",
        status: "error",
        stage: "error",
      }));
    } finally {
      setStreamingIndex(null);
    }
  }

  function handleKeyDown(e) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  }

  function scrollToTurn(idx) {
    turnRefs.current[idx]?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  return (
    <div className="workspace">
      <aside className="sidebar">
        <div className="brand-block">
          <div className="brand-logo" aria-hidden="true">
            <svg viewBox="0 0 32 32" width="22" height="22" fill="none">
              <path
                d="M6 22L12.5 14.5L17.5 18.5L26 8"
                stroke="#ffffff"
                strokeWidth="2.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <circle cx="26" cy="8" r="2.5" fill="#22D3EE" />
              <circle cx="12.5" cy="14.5" r="2" fill="#C4B5FD" />
            </svg>
          </div>
          <div>
            <div className="brand-name">Analyst Agent</div>
            <div className="brand-tag">AI Data Intelligence</div>
          </div>
        </div>

        <button
          type="button"
          className="new-session-btn"
          disabled={busy || turns.length === 0}
          onClick={() => setTurns([])}
        >
          <span>+</span> New Analysis Session
        </button>

        <div className="sidebar-section">
          <div className="sidebar-heading">Session Queries ({turns.length})</div>
          {turns.length === 0 ? (
            <p className="sidebar-empty">No queries yet in this session.</p>
          ) : (
            <ul className="session-list">
              {turns.map((t, i) => (
                <li key={i}>
                  <button
                    type="button"
                    className={`session-item status-${t.status}`}
                    onClick={() => scrollToTurn(i)}
                  >
                    <span className={`status-dot dot-${t.status}`} />
                    <span className="session-item-text">{t.question}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="sidebar-section">
          <div className="sidebar-heading">Quick Starters</div>
          <div className="starter-list">
            {EXAMPLE_QUERIES.map((ex) => (
              <button
                key={ex.title}
                type="button"
                className="starter-chip"
                disabled={busy}
                onClick={() => submitQuestion(ex.prompt)}
              >
                <span className="starter-tag">{ex.tag}</span>
                <span className="starter-title">{ex.title}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="sidebar-footer">
          <div className="capability-pill">
            <span className="cap-dot" />
            <span>SQLite &middot; LangGraph &middot; Python BI</span>
          </div>
        </div>
      </aside>

      <div className="main-area">
        <header className="top-bar">
          <div className="top-bar-inner">
            <div className="top-bar-left">
              <span className="workspace-pill">Analytics Workbench</span>
              <span className="top-bar-sub">
                Text-to-SQL with Reflection, Python Sandbox &amp; Web Synthesis
              </span>
            </div>
            <div className="top-bar-right">
              <span className={`live-indicator ${streamingIndex !== null ? "is-active" : ""}`}>
                <span className="live-dot" />
                {streamingIndex !== null
                  ? "Streaming"
                  : hasPendingInterrupt
                  ? "Awaiting Review"
                  : "Ready"}
              </span>
            </div>
          </div>
        </header>

        <main className="turns-container">
          {turns.length === 0 ? (
            <section className="welcome-hero">
              <div className="hero-emblem" aria-hidden="true">
                <svg viewBox="0 0 40 40" width="32" height="32" fill="none">
                  <path
                    d="M7 28L15.5 18L22 23L33 10"
                    stroke="#ffffff"
                    strokeWidth="3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <circle cx="33" cy="10" r="3.2" fill="#22D3EE" />
                </svg>
              </div>
              <h2>Ask your data anything</h2>
              <p>
                Query your product database with automatic SQL review, inspect live tables,
                launch sandboxed Python charts &amp; PDF reports, or research the web.
              </p>

              <div className="feature-strip">
                <span className="feature-chip">Self-Correcting SQL</span>
                <span className="feature-chip">Human-in-the-Loop Review</span>
                <span className="feature-chip">Docker BI &amp; Charts</span>
                <span className="feature-chip">Streaming Web Search</span>
              </div>

              <div className="example-grid">
                {EXAMPLE_QUERIES.map((ex) => (
                  <button
                    key={ex.title}
                    type="button"
                    className="example-card"
                    disabled={busy}
                    onClick={() => submitQuestion(ex.prompt)}
                  >
                    <span className="example-tag">{ex.tag}</span>
                    <strong>{ex.title}</strong>
                    <span className="example-prompt">{ex.prompt}</span>
                  </button>
                ))}
              </div>
            </section>
          ) : (
            turns.map((turn, idx) => (
              <div key={idx} ref={(el) => (turnRefs.current[idx] = el)}>
                <Turn
                  turn={turn}
                  isStreaming={streamingIndex !== null}
                  onDecision={(decision) => handleDecision(idx, decision)}
                />
              </div>
            ))
          )}
          <div ref={bottomRef} />
        </main>

        <form className="input-bar" onSubmit={handleSubmit}>
          <div className={`input-composer ${busy ? "is-disabled" : ""}`}>
            <textarea
              rows={1}
              placeholder={
                hasPendingInterrupt
                  ? "Select an approval option above to resume..."
                  : "Ask a SQL analytics question or general knowledge query..."
              }
              value={input}
              disabled={busy}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
            />
            <div className="composer-actions">
              <span className="shortcut-hint">Enter to run &middot; Shift+Enter newline</span>
              <button type="submit" className="send-btn" disabled={busy || !input.trim()}>
                {streamingIndex !== null ? "Running..." : "Run Analysis"}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
