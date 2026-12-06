import { useState } from "react";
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
  execution: "Executing Python sandbox",
  reflect_advanced_analysis: "Reviewing analysis",
  output_pdf: "Building BI PDF report",
  search_web: "Searching the web",
  done: "Completed",
  error: "Error",
};

const SQL_KEYWORDS = new Set([
  "SELECT", "FROM", "WHERE", "GROUP", "BY", "ORDER", "LIMIT", "OFFSET", "AS",
  "JOIN", "INNER", "LEFT", "RIGHT", "OUTER", "ON", "AND", "OR", "NOT", "IN",
  "IS", "NULL", "DESC", "ASC", "DISTINCT", "HAVING", "CASE", "WHEN", "THEN",
  "ELSE", "END", "UNION", "ALL", "WITH", "OVER", "PARTITION", "BETWEEN", "LIKE",
]);

const SQL_FUNCTIONS = new Set(["SUM", "AVG", "COUNT", "MIN", "MAX", "ROUND", "COALESCE", "CAST"]);

function SqlCodeBlock({ sql, label = "SQL" }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(sql);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Ignore clipboard errors in restricted contexts
    }
  };

  // Tokenize SQL safely into styled spans without innerHTML
  const tokens = sql.split(/('[^']*'|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g);

  return (
    <div className="code-card">
      <div className="code-toolbar">
        <span className="code-lang">
          <span className="code-dot" />
          {label}
        </span>
        <button type="button" className="copy-btn" onClick={handleCopy}>
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="code-block">
        <code>
          {tokens.map((tok, idx) => {
            if (!tok) return null;
            if (tok.startsWith("'") && tok.endsWith("'")) {
              return <span key={idx} className="tok-str">{tok}</span>;
            }
            if (/^\d+(?:\.\d+)?$/.test(tok)) {
              return <span key={idx} className="tok-num">{tok}</span>;
            }
            const upper = tok.toUpperCase();
            if (SQL_KEYWORDS.has(upper)) {
              return <span key={idx} className="tok-kw">{tok}</span>;
            }
            if (SQL_FUNCTIONS.has(upper)) {
              return <span key={idx} className="tok-fn">{tok}</span>;
            }
            return tok;
          })}
        </code>
      </pre>
    </div>
  );
}

function buildRealKpis(turn) {
  const rows = Array.isArray(turn.dfV2) ? turn.dfV2 : null;
  if (!rows || rows.length === 0 || typeof rows[0] !== "object" || "error" in rows[0]) {
    return [];
  }

  const cols = Object.keys(rows[0]);
  const cards = [
    {
      label: "Rows Returned",
      value: rows.length.toLocaleString(),
      sub: `${cols.length} ${cols.length === 1 ? "column" : "columns"}`,
    },
  ];

  // Find first meaningful numeric metric column (skip ID columns)
  const metricCol = cols.find(
    (c) => typeof rows[0][c] === "number" && !/(^id$|_id$)/i.test(c)
  );

  if (metricCol) {
    const sumVal = rows.reduce((acc, r) => acc + (typeof r[metricCol] === "number" ? r[metricCol] : 0), 0);
    const labelCol = cols.find((c) => typeof rows[0][c] === "string");
    cards.push({
      label: `Total ${metricCol.replace(/_/g, " ")}`,
      value: sumVal.toLocaleString(undefined, { maximumFractionDigits: 2 }),
      sub: `Across ${rows.length} ${rows.length === 1 ? "record" : "records"}`,
    });
    if (labelCol && rows.length > 1) {
      const topRow = rows[0];
      const topShare = sumVal > 0 ? ((topRow[metricCol] / sumVal) * 100).toFixed(1) : null;
      cards.push({
        label: `Top ${labelCol.replace(/_/g, " ")}`,
        value: String(topRow[labelCol]),
        sub: topShare
          ? `${topRow[metricCol].toLocaleString(undefined, { maximumFractionDigits: 2 })} (${topShare}%)`
          : String(topRow[metricCol]),
      });
    }
  }

  if (turn.figures?.length > 0 || turn.score !== null) {
    cards.push({
      label: "BI Output",
      value: turn.figures?.length ? `${turn.figures.length} Charts` : "Analyzed",
      sub: turn.score !== null && turn.score !== undefined ? `Review score: ${turn.score}/10` : "Python sandbox",
    });
  }

  return cards.slice(0, 4);
}

function decisionIcon(option) {
  const lower = option.toLowerCase();
  if (lower.includes("direct") || lower.includes("execute")) return "▶";
  if (lower.includes("reject") || lower.includes("rewrite")) return "↺";
  if (lower.includes("advanced") || lower.includes("analysis")) return "✦";
  return "•";
}

export default function Turn({ turn, isStreaming, onDecision }) {
  const stageText = STAGE_LABELS[turn.stage] || (turn.status === "streaming" ? "Working" : "");
  const isWorking = turn.status === "streaming";
  const kpis = buildRealKpis(turn);
  const hasStructuredAnalysis =
    Boolean(turn.analysisCode) ||
    Boolean(turn.executionOutput) ||
    (turn.figures && turn.figures.length > 0) ||
    Boolean(turn.pdfPath);

  return (
    <article className="turn-card">
      <div className="turn-question">
        <div className="avatar avatar-user" aria-hidden="true">U</div>
        <div className="question-content">
          <div className="question-meta">
            <span className="role-label">Your Query</span>
            {turn.threadId && (
              <span className="thread-chip" title={turn.threadId}>
                Thread {turn.threadId.slice(0, 8)}
              </span>
            )}
          </div>
          <p>{turn.question}</p>
        </div>
      </div>

      <div className="turn-body">
        <div className="ai-header-row">
          <div className="ai-badge-group">
            <div className="avatar avatar-ai" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.2">
                <path d="M12 2L15 9L22 12L15 15L12 22L9 15L2 12L9 9L12 2Z" />
              </svg>
            </div>
            <span className="ai-name">Analyst Agent</span>
            {turn.intent && <span className="intent-pill">{turn.intent}</span>}
          </div>

          {stageText && (
            <span className={`stage-badge stage-${turn.status}`}>
              {isWorking && <span className="spinner" aria-hidden="true" />}
              {stageText}
            </span>
          )}
        </div>

        {(turn.sqlV1 || turn.dfV1 !== null) && (
          <details className="v1-details">
            <summary>
              <span className="summary-icon">◇</span>
              Initial SQL (v1) &amp; draft validation results
            </summary>
            <div className="details-body">
              {turn.sqlV1 && <SqlCodeBlock sql={turn.sqlV1} label="Draft SQL (v1)" />}
              {turn.dfV1 !== null && (
                <div className="block">
                  <div className="block-label">Draft Output (v1)</div>
                  <DataTable data={turn.dfV1} />
                </div>
              )}
            </div>
          </details>
        )}

        {turn.status === "awaiting_decision" && turn.interrupt && (
          <div className="interrupt-box">
            <div className="interrupt-header">
              <span className="interrupt-dot" />
              <div className="interrupt-title">
                {turn.interrupt.action_required || "Please review the generated SQL"}
              </div>
            </div>
            {(turn.interrupt.sql_v2 || turn.sqlV2) && (
              <SqlCodeBlock sql={turn.interrupt.sql_v2 || turn.sqlV2} label="Reviewed SQL (v2)" />
            )}
            <div className="decision-actions">
              {(turn.interrupt.options || []).map((option) => {
                const isPrimary = option.toLowerCase().includes("advanced");
                return (
                  <button
                    key={option}
                    type="button"
                    className={`decision-btn ${isPrimary ? "decision-btn-accent" : ""}`}
                    disabled={isStreaming}
                    onClick={() => onDecision(option)}
                  >
                    <span className="btn-icon">{decisionIcon(option)}</span>
                    {option}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {turn.status !== "awaiting_decision" && turn.sqlV2 && (
          <SqlCodeBlock sql={turn.sqlV2} label="Executed SQL (v2)" />
        )}

        {kpis.length > 0 && (
          <div className="kpi-grid">
            {kpis.map((k) => (
              <div key={k.label} className="kpi-card">
                <span className="kpi-label">{k.label}</span>
                <span className="kpi-value">{k.value}</span>
                {k.sub && <span className="kpi-sub">{k.sub}</span>}
              </div>
            ))}
          </div>
        )}

        {turn.dfV2 !== null && (
          <section className="section-panel">
            <div className="section-head">
              <span className="section-icon">▤</span>
              <h3>Query Results</h3>
            </div>
            <DataTable data={turn.dfV2} />
          </section>
        )}

        {turn.figures && turn.figures.length > 0 && (
          <section className="section-panel">
            <div className="section-head">
              <span className="section-icon">◔</span>
              <h3>Visual Analytics</h3>
            </div>
            <div className="charts-grid">
              {turn.figures.map((fig, idx) => (
                <figure key={idx} className="chart-card">
                  <figcaption className="chart-header">
                    <span className="chart-index">Chart {idx + 1}</span>
                    <span className="chart-title">{fig.title || `Figure ${idx + 1}`}</span>
                  </figcaption>
                  <div className="chart-frame">
                    <img
                      src={`data:image/png;base64,${fig.b64}`}
                      alt={fig.title || `Chart ${idx + 1}`}
                    />
                  </div>
                  {fig.caption && <p className="chart-caption">{fig.caption}</p>}
                </figure>
              ))}
            </div>
          </section>
        )}

        {turn.pdfPath && (
          <div className="pdf-banner">
            <div className="pdf-banner-icon">PDF</div>
            <div className="pdf-banner-text">
              <strong>Executive BI Report Generated</strong>
              <span>Saved to: <code>{turn.pdfPath}</code></span>
            </div>
            {turn.score !== null && turn.score !== undefined && (
              <span className="score-pill">Quality {turn.score}/10</span>
            )}
          </div>
        )}

        {hasStructuredAnalysis ? (
          <details className="v1-details">
            <summary>
              <span className="summary-icon">⌘</span>
              Python Sandbox Code, Console Metrics &amp; Reflection
            </summary>
            <div className="details-body">
              {turn.executionOutput && (
                <div className="block">
                  <div className="block-label">Computed Analytics Output</div>
                  <pre className="code-block">{turn.executionOutput}</pre>
                </div>
              )}
              {turn.analysisCode && (
                <div className="block">
                  <div className="block-label">Generated Python Script</div>
                  <pre className="code-block">{turn.analysisCode}</pre>
                </div>
              )}
              {turn.reflection && (
                <div className="block">
                  <div className="block-label">Reviewer Evaluation</div>
                  <pre className="code-block">{turn.reflection}</pre>
                </div>
              )}
            </div>
          </details>
        ) : (
          turn.code && (
            <section className="section-panel">
              <div className="section-head">
                <span className="section-icon">⌘</span>
                <h3>Advanced Analysis Output</h3>
              </div>
              <pre className="code-block">{turn.code}</pre>
            </section>
          )
        )}

        {turn.answer && (
          <section className="answer-panel">
            <div className="section-head">
              <span className="section-icon">✦</span>
              <h3>Synthesis &amp; Answer</h3>
            </div>
            <div className="answer-text">
              {turn.answer}
              {isWorking && turn.stage === "search_web" && <span className="cursor-blink" />}
            </div>
          </section>
        )}

        {turn.error && (
          <div className="error-box" role="alert">
            <span className="error-icon">!</span>
            <div>
              <strong>Error</strong>
              <p>{turn.error}</p>
            </div>
          </div>
        )}
      </div>
    </article>
  );
}
