import { useEffect, useRef, useState } from "react";
import { applyEvent, getUserId, streamSSE } from "./api.js";
import Turn from "./Turn.jsx";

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
  const userIdRef = useRef(getUserId());

  const latestTurn = turns[turns.length - 1];
  const hasPendingInterrupt = latestTurn?.status === "awaiting_decision";
  const busy = streamingIndex !== null || hasPendingInterrupt;

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "auto" });
  }, [turns]);

  const updateTurnAt = (index, updater) => {
    setTurns((prev) => prev.map((t, i) => (i === index ? updater(t) : t)));
  };

  async function handleSubmit(e) {
    if (e) e.preventDefault();
    const question = input.trim();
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

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="header-inner">
          <h1>Analyst Agent</h1>
          <span className="header-sub">SQL &amp; Research Assistant</span>
        </div>
      </header>

      <main className="turns-container">
        {turns.length === 0 && (
          <div className="empty-state">
            Ask a database question (e.g. &ldquo;What are our top 5 products by sales revenue?&rdquo;) or any general question.
          </div>
        )}

        {turns.map((turn, idx) => (
          <Turn
            key={idx}
            turn={turn}
            isStreaming={streamingIndex !== null}
            onDecision={(decision) => handleDecision(idx, decision)}
          />
        ))}
        <div ref={bottomRef} />
      </main>

      <form className="input-bar" onSubmit={handleSubmit}>
        <div className="input-inner">
          <textarea
            rows={1}
            placeholder={
              hasPendingInterrupt
                ? "Choose an option above to continue..."
                : "Ask a question... (Enter to send, Shift+Enter for newline)"
            }
            value={input}
            disabled={busy}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
          />
          <button type="submit" disabled={busy || !input.trim()}>
            {streamingIndex !== null ? "Running..." : "Send"}
          </button>
        </div>
      </form>
    </div>
  );
}
