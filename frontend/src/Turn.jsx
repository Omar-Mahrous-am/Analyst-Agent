import { useState } from "react";
import DataTable from "./DataTable.jsx";
import DataChart from "./components/DataChart.jsx";
import MarkdownRenderer from "./components/MarkdownRenderer.jsx";
import SqlCodeBlock from "./components/SqlCodeBlock.jsx";
import WorkflowStepper from "./components/WorkflowStepper.jsx";
import {
  AlertIcon,
  BrandMark,
  ChartBarIcon,
  CheckIcon,
  CloseIcon,
  CodeIcon,
  CopyIcon,
  DownloadIcon,
  FileTextIcon,
  PlayIcon,
  RotateCcwIcon,
  SparklesIcon,
  TableIcon,
} from "./components/Icons.jsx";

const STAGE_LABELS = {
  route_intent: "Understanding question",
  generate_sql_v1: "Generating SQL",
  execute_sql_v1: "Testing query",
  reflect_sql_v1: "Validating SQL",
  awaiting_decision: "Awaiting review",
  execute_sql_v2: "Executing query",
  execute_sql_v2_for_analysis: "Executing query for analysis",
  plan_advanced_analysis: "Planning Python analysis",
  python_code_generator: "Planning Python analysis",
  execution: "Running Python BI",
  reflect_advanced_analysis: "Reviewing insights",
  output_pdf: "Building BI report",
  search_web: "Generating answer",
  done: "Completed",
  stopped: "Stopped",
  error: "Error",
};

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

  const metricCol = cols.find(
    (c) => typeof rows[0][c] === "number" && !/(^id$|_id$)/i.test(c)
  );

  if (metricCol) {
    const sumVal = rows.reduce(
      (acc, r) => acc + (typeof r[metricCol] === "number" ? r[metricCol] : 0),
      0
    );
    const labelCol = cols.find((c) => typeof rows[0][c] === "string");
    cards.push({
      label: `Total ${metricCol.replace(/_/g, " ")}`,
      value: sumVal.toLocaleString(undefined, { maximumFractionDigits: 2 }),
      sub: `Across ${rows.length} ${rows.length === 1 ? "record" : "records"}`,
    });
    if (labelCol && rows.length > 1) {
      const topRow = rows.reduce(
        (best, cur) => ((cur[metricCol] ?? -Infinity) > (best[metricCol] ?? -Infinity) ? cur : best),
        rows[0]
      );
      const topShare = sumVal > 0 ? ((topRow[metricCol] / sumVal) * 100).toFixed(1) : null;
      cards.push({
        label: `Peak ${labelCol.replace(/_/g, " ")}`,
        value: String(topRow[labelCol]),
        sub: topShare
          ? `${topRow[metricCol].toLocaleString(undefined, { maximumFractionDigits: 2 })} (${topShare}%)`
          : String(topRow[metricCol]),
      });
    }
  }

  if (turn.figures?.length > 0 || (turn.score !== null && turn.score !== undefined)) {
    cards.push({
      label: "BI Output",
      value: turn.figures?.length ? `${turn.figures.length} Charts` : "Analyzed",
      sub:
        turn.score !== null && turn.score !== undefined
          ? `Quality score: ${turn.score}/10`
          : "Python sandbox",
    });
  }

  return cards.slice(0, 4);
}

function DecisionIcon({ option }) {
  const lower = option.toLowerCase();
  if (lower.includes("direct") || lower.includes("execute")) return <PlayIcon size={13} />;
  if (lower.includes("reject") || lower.includes("rewrite")) return <RotateCcwIcon size={13} />;
  if (lower.includes("advanced") || lower.includes("analysis")) return <SparklesIcon size={13} />;
  return null;
}

export default function Turn({ turn, isStreaming, onDecision, onRetry }) {
  const [expandedFig, setExpandedFig] = useState(null);
  const [copiedPdfPath, setCopiedPdfPath] = useState(false);

  const stageText =
    STAGE_LABELS[turn.stage] || (turn.status === "streaming" ? "Processing" : "");
  const isWorking = turn.status === "streaming";
  const kpis = buildRealKpis(turn);

  const hasStructuredAnalysis =
    Boolean(turn.analysisCode) ||
    Boolean(turn.executionOutput) ||
    (turn.figures && turn.figures.length > 0) ||
    Boolean(turn.pdfPath);

  const isWebStreaming = isWorking && (turn.stage === "search_web" || turn.intent === "General Q");

  const handleCopyPdfPath = async () => {
    if (!turn.pdfPath) return;
    try {
      await navigator.clipboard.writeText(turn.pdfPath);
      setCopiedPdfPath(true);
      setTimeout(() => setCopiedPdfPath(false), 1600);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleDownloadFigure = (fig, idx) => {
    const link = document.createElement("a");
    link.href = `data:image/png;base64,${fig.b64}`;
    const safeTitle = (fig.title || `chart-${idx + 1}`)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/(^-|-$)/g, "");
    link.download = `${safeTitle || "chart"}.png`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <article className="turn-block">
      {/* User Prompt Row */}
      <div className="user-message-row">
        <div className="user-message-card">
          <div className="user-avatar" aria-hidden="true">You</div>
          <div className="user-message-content">
            <div className="message-meta">
              <span className="meta-role">Prompt</span>
              {turn.threadId && (
                <span className="thread-badge" title={`Thread ID: ${turn.threadId}`}>
                  #{turn.threadId.slice(0, 8)}
                </span>
              )}
            </div>
            <p className="user-prompt-text">{turn.question}</p>
          </div>
        </div>
      </div>

      {/* Assistant Response Container */}
      <div className="assistant-card">
        <div className="assistant-header">
          <div className="assistant-identity">
            <div className="assistant-avatar" aria-hidden="true">
              <BrandMark size={15} />
            </div>
            <span className="assistant-name">Analyst Agent</span>
            {turn.intent && <span className="intent-badge">{turn.intent}</span>}
          </div>

          {stageText && (
            <span className={`status-pill status-${turn.status}`}>
              {isWorking && <span className="spinner" aria-hidden="true" />}
              {turn.status === "done" && <CheckIcon size={12} />}
              <span>{stageText}</span>
            </span>
          )}
        </div>

        {/* Real-time workflow progress connected directly to LangGraph SSE nodes */}
        <WorkflowStepper turn={turn} />

        {/* Live initial generation placeholder so user immediately sees streaming start */}
        {isWorking && !turn.answer && !turn.sqlV1 && !turn.sqlV2 && turn.dfV2 === null && (
          <div className="streaming-placeholder" role="status" aria-live="polite">
            <span className="typing-dots" aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
            <span>
              {turn.stage === "search_web"
                ? "Synthesizing web research..."
                : turn.stage === "route_intent"
                ? "Analyzing intent and routing workflow..."
                : "Running analysis pipeline..."}
            </span>
          </div>
        )}

        {/* Progressive streaming response (Web synthesis or text answer) */}
        {(turn.answer || isWebStreaming) && (
          <section className="answer-section" aria-live="polite">
            <div className="section-heading">
              <span className="section-badge">
                <SparklesIcon size={13} />
              </span>
              <h3>{turn.intent === "General Q" ? "AI Synthesis" : "Response"}</h3>
              {isWebStreaming && <span className="streaming-tag">Streaming live</span>}
            </div>
            <MarkdownRenderer content={turn.answer} isStreaming={isWebStreaming} />
          </section>
        )}

        {/* Collapsible SQL v1 & draft validation */}
        {(turn.sqlV1 || turn.dfV1 !== null) && (
          <details className="collapsible-panel" open={isWorking && !turn.sqlV2 && !turn.interrupt}>
            <summary>
              <CodeIcon size={14} />
              <span>Initial SQL Draft (v1) &amp; Validation Output</span>
            </summary>
            <div className="collapsible-body">
              {turn.sqlV1 && <SqlCodeBlock code={turn.sqlV1} label="Draft SQL (v1)" language="sql" />}
              {turn.dfV1 !== null && (
                <div className="sub-block">
                  <div className="sub-block-label">Validation Sample (v1)</div>
                  <DataTable data={turn.dfV1} filenamePrefix="draft-v1" />
                </div>
              )}
            </div>
          </details>
        )}

        {/* Human-in-the-Loop Approval Card */}
        {turn.status === "awaiting_decision" && turn.interrupt && (
          <section className="hitl-card" aria-label="SQL Review Required">
            <div className="hitl-header">
              <span className="hitl-badge">Action Required</span>
              <h4>{turn.interrupt.action_required || "Please review the generated SQL"}</h4>
            </div>
            <p className="hitl-desc">
              Review the refined SQL query below and choose whether to run it directly, launch Python
              BI analysis &amp; PDF reporting, or reject and regenerate.
            </p>
            {(turn.interrupt.sql_v2 || turn.sqlV2) && (
              <SqlCodeBlock
                code={turn.interrupt.sql_v2 || turn.sqlV2}
                label="Reviewed SQL (v2)"
                language="sql"
              />
            )}
            <div className="hitl-actions">
              {(turn.interrupt.options || []).map((option) => {
                const lower = option.toLowerCase();
                const isPrimary = lower.includes("advanced");
                const isSecondary = lower.includes("direct");
                return (
                  <button
                    key={option}
                    type="button"
                    className={`hitl-btn ${
                      isPrimary ? "hitl-btn-amber" : isSecondary ? "hitl-btn-navy" : "hitl-btn-ghost"
                    }`}
                    disabled={isStreaming}
                    onClick={() => onDecision(option)}
                  >
                    <DecisionIcon option={option} />
                    <span>{option}</span>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {/* Executed SQL v2 */}
        {turn.status !== "awaiting_decision" && turn.sqlV2 && (
          <SqlCodeBlock code={turn.sqlV2} label="Executed SQL (v2)" language="sql" />
        )}

        {/* Real KPI Strip */}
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

        {/* Interactive Chart from Real Query Results */}
        {turn.dfV2 !== null && <DataChart data={turn.dfV2} />}

        {/* Query Results Table */}
        {turn.dfV2 !== null && (
          <section className="result-section">
            <div className="section-heading">
              <span className="section-badge">
                <TableIcon size={13} />
              </span>
              <h3>Query Results</h3>
            </div>
            <DataTable
              data={turn.dfV2}
              filenamePrefix={`analyst-results-${turn.threadId ? turn.threadId.slice(0, 8) : "data"}`}
            />
          </section>
        )}

        {/* Python BI Visual Analytics Charts */}
        {turn.figures && turn.figures.length > 0 && (
          <section className="result-section">
            <div className="section-heading">
              <span className="section-badge">
                <ChartBarIcon size={13} />
              </span>
              <h3>Advanced BI Visualizations</h3>
            </div>
            <div className="charts-grid">
              {turn.figures.map((fig, idx) => (
                <figure key={idx} className="chart-card">
                  <figcaption className="chart-card-head">
                    <div className="chart-card-title-wrap">
                      <span className="chart-index">Chart {idx + 1}</span>
                      <span className="chart-title">{fig.title || `Figure ${idx + 1}`}</span>
                    </div>
                    <div className="chart-card-actions">
                      <button
                        type="button"
                        className="chart-action-btn"
                        onClick={() => handleDownloadFigure(fig, idx)}
                        title="Download PNG"
                      >
                        <DownloadIcon size={13} />
                      </button>
                      <button
                        type="button"
                        className="chart-action-btn"
                        onClick={() => setExpandedFig({ fig, idx })}
                        title="Inspect larger view"
                      >
                        Expand
                      </button>
                    </div>
                  </figcaption>
                  <div className="chart-frame" onClick={() => setExpandedFig({ fig, idx })}>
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

        {/* Executive BI PDF Report Banner */}
        {turn.pdfPath && (
          <div className="pdf-banner">
            <div className="pdf-badge">
              <FileTextIcon size={15} />
              <span>PDF</span>
            </div>
            <div className="pdf-meta">
              <strong>Executive BI Report Generated</strong>
              <span className="pdf-path">
                <code>{turn.pdfPath}</code>
              </span>
            </div>
            <div className="pdf-right">
              {turn.score !== null && turn.score !== undefined && (
                <span className={`score-pill ${turn.score >= 8 ? "score-good" : "score-warn"}`}>
                  Quality {turn.score}/10
                </span>
              )}
              <button
                type="button"
                className="copy-path-btn"
                onClick={handleCopyPdfPath}
                title="Copy report file path"
              >
                {copiedPdfPath ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                <span>{copiedPdfPath ? "Copied" : "Copy path"}</span>
              </button>
            </div>
          </div>
        )}

        {/* Computed Analytics Output & Collapsible Python Code / Reflection */}
        {hasStructuredAnalysis ? (
          <div className="analysis-details-stack">
            {turn.executionOutput && (
              <section className="callout-panel">
                <div className="section-heading">
                  <span className="section-badge">
                    <SparklesIcon size={13} />
                  </span>
                  <h3>Computed Analytics Summary</h3>
                </div>
                <pre className="analytics-stdout">{turn.executionOutput}</pre>
              </section>
            )}

            {(turn.analysisCode || turn.reflection) && (
              <details className="collapsible-panel">
                <summary>
                  <CodeIcon size={14} />
                  <span>Python Analysis Script &amp; Quality Review</span>
                </summary>
                <div className="collapsible-body">
                  {turn.analysisCode && (
                    <SqlCodeBlock
                      code={turn.analysisCode}
                      label="Generated Python Script"
                      language="python"
                    />
                  )}
                  {turn.reflection && (
                    <div className="sub-block">
                      <div className="sub-block-label">Reviewer Evaluation</div>
                      <pre className="analytics-stdout">{turn.reflection}</pre>
                    </div>
                  )}
                </div>
              </details>
            )}
          </div>
        ) : (
          turn.code && (
            <SqlCodeBlock code={turn.code} label="Analysis Output" language="python" />
          )
        )}

        {/* Error Banner with Retry */}
        {turn.error && (
          <div className="error-box" role="alert">
            <span className="error-icon">
              <AlertIcon size={15} />
            </span>
            <div className="error-content">
              <strong>Unable to complete analysis</strong>
              <p>{turn.error}</p>
            </div>
            {onRetry && !isStreaming && (
              <button
                type="button"
                className="retry-btn"
                onClick={() => onRetry(turn.question)}
              >
                <RotateCcwIcon size={13} />
                <span>Retry</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Lightbox modal for inspecting Python BI PNG figures */}
      {expandedFig && (
        <div
          className="modal-backdrop"
          onClick={() => setExpandedFig(null)}
          role="dialog"
          aria-modal="true"
          aria-label={expandedFig.fig.title || "Chart Preview"}
        >
          <div className="figure-modal" onClick={(e) => e.stopPropagation()}>
            <div className="figure-modal-head">
              <strong>{expandedFig.fig.title || `Figure ${expandedFig.idx + 1}`}</strong>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setExpandedFig(null)}
                aria-label="Close chart preview"
              >
                <CloseIcon size={16} />
              </button>
            </div>
            <img
              src={`data:image/png;base64,${expandedFig.fig.b64}`}
              alt={expandedFig.fig.title || "Expanded chart"}
              className="figure-modal-img"
            />
            {expandedFig.fig.caption && (
              <p className="figure-modal-caption">{expandedFig.fig.caption}</p>
            )}
          </div>
        </div>
      )}
    </article>
  );
}
