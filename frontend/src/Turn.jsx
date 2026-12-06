import DataTable from "./DataTable.jsx";

const STAGE_LABELS = {
  route_intent: "Classifying question",
  generate_sql_v1: "Generating SQL",
  execute_sql_v1: "Running query",
  reflect_sql_v1: "Reviewing SQL",
  awaiting_decision: "Waiting for your decision",
  execute_sql_v2: "Running approved query",
  execute_sql_v2_for_analysis: "Running approved query",
  plan_advanced_analysis: "Generating analysis code",
  python_code_generator: "Generating analysis code",
  execution: "Executing analysis",
  reflect_advanced_analysis: "Reviewing analysis",
  output_pdf: "Building PDF report",
  search_web: "Searching the web",
  done: "Completed",
  error: "Error",
};

export default function Turn({ turn, isStreaming, onDecision }) {
  const stageText = STAGE_LABELS[turn.stage] || (turn.status === "streaming" ? "Working" : "");
  const isWorking = turn.status === "streaming";

  return (
    <article className="turn-card">
      <div className="turn-question">
        <span className="role-label">You</span>
        <p>{turn.question}</p>
      </div>

      <div className="turn-body">
        {(stageText || turn.intent) && (
          <div className="stage-row">
            {isWorking && <span className="spinner" aria-hidden="true" />}
            {stageText && <span className={`stage-badge stage-${turn.status}`}>{stageText}</span>}
            {turn.intent && <span className="intent-pill">{turn.intent}</span>}
          </div>
        )}

        {(turn.sqlV1 || turn.dfV1 !== null) && (
          <details className="v1-details">
            <summary>Initial SQL (v1) &amp; draft results</summary>
            {turn.sqlV1 && (
              <div className="block">
                <div className="block-label">SQL v1</div>
                <pre className="code-block">{turn.sqlV1}</pre>
              </div>
            )}
            {turn.dfV1 !== null && (
              <div className="block">
                <div className="block-label">Draft Output (v1)</div>
                <DataTable data={turn.dfV1} />
              </div>
            )}
          </details>
        )}

        {turn.status === "awaiting_decision" && turn.interrupt && (
          <div className="interrupt-box">
            <div className="interrupt-title">
              {turn.interrupt.action_required || "Please review the generated SQL"}
            </div>
            {(turn.interrupt.sql_v2 || turn.sqlV2) && (
              <pre className="code-block">{turn.interrupt.sql_v2 || turn.sqlV2}</pre>
            )}
            <div className="decision-actions">
              {(turn.interrupt.options || []).map((option) => (
                <button
                  key={option}
                  type="button"
                  className="decision-btn"
                  disabled={isStreaming}
                  onClick={() => onDecision(option)}
                >
                  {option}
                </button>
              ))}
            </div>
          </div>
        )}

        {turn.status !== "awaiting_decision" && turn.sqlV2 && (
          <div className="block">
            <div className="block-label">Reviewed SQL (v2)</div>
            <pre className="code-block">{turn.sqlV2}</pre>
          </div>
        )}

        {turn.dfV2 !== null && (
          <div className="block">
            <div className="block-label">Query Results</div>
            <DataTable data={turn.dfV2} />
          </div>
        )}

        {turn.code && (
          <div className="block">
            <div className="block-label">Advanced Analysis Output</div>
            <pre className="code-block">{turn.code}</pre>
          </div>
        )}

        {turn.answer && (
          <div className="block">
            <div className="answer-text">{turn.answer}</div>
          </div>
        )}

        {turn.error && (
          <div className="error-box" role="alert">
            <strong>Error:</strong> {turn.error}
          </div>
        )}
      </div>
    </article>
  );
}
