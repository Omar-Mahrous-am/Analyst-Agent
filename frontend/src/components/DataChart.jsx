import { useMemo, useState } from "react";
import { ChartBarIcon } from "./Icons.jsx";

function formatShortNumber(val) {
  if (typeof val !== "number" || Number.isNaN(val)) return String(val ?? "");
  const abs = Math.abs(val);
  if (abs >= 1_000_000) return `${(val / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${(val / 1_000).toFixed(1)}K`;
  if (Number.isInteger(val)) return val.toLocaleString();
  return val.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

function formatFullNumber(val) {
  if (typeof val !== "number" || Number.isNaN(val)) return String(val ?? "");
  if (Number.isInteger(val)) return val.toLocaleString();
  return val.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

function looksLikeDateLabel(colName, values) {
  if (/(date|time|month|year|day|week|quarter|period|ts)/i.test(colName)) {
    return true;
  }
  const sample = values.find((v) => v !== null && v !== undefined);
  if (typeof sample !== "string") return false;
  return /^\d{4}-\d{2}(-\d{2})?/.test(sample);
}

export default function DataChart({ data }) {
  const analysis = useMemo(() => {
    if (!Array.isArray(data) || data.length < 2 || typeof data[0] !== "object" || data[0] === null || "error" in data[0]) {
      return null;
    }

    const cols = Object.keys(data[0]);
    const numericCols = cols.filter((col) => {
      if (/(^id$|_id$)/i.test(col)) return false;
      return data.some((row) => typeof row[col] === "number" && Number.isFinite(row[col]));
    });

    if (numericCols.length === 0) return null;

    const labelCol =
      cols.find((col) => {
        if (numericCols.includes(col)) return false;
        return data.some((row) => row[col] !== null && row[col] !== undefined);
      }) || cols[0];

    const isTimeSeries = looksLikeDateLabel(
      labelCol,
      data.map((r) => r[labelCol])
    );

    return {
      rows: data.slice(0, 20),
      totalRows: data.length,
      labelCol,
      numericCols,
      isTimeSeries,
    };
  }, [data]);

  const [selectedMetric, setSelectedMetric] = useState(null);
  const [chartType, setChartType] = useState(null);
  const [hoveredIdx, setHoveredIdx] = useState(null);

  if (!analysis) return null;

  const metricCol =
    selectedMetric && analysis.numericCols.includes(selectedMetric)
      ? selectedMetric
      : analysis.numericCols[0];

  const activeType = chartType || (analysis.isTimeSeries ? "line" : "bar");

  const points = analysis.rows.map((row, idx) => ({
    idx,
    label: String(row[analysis.labelCol] ?? `Row ${idx + 1}`),
    value: typeof row[metricCol] === "number" && Number.isFinite(row[metricCol]) ? row[metricCol] : 0,
  }));

  const maxVal = Math.max(...points.map((p) => p.value), 0);
  const minVal = Math.min(...points.map((p) => p.value), 0);
  const span = maxVal - minVal || 1;
  const totalSum = points.reduce((acc, p) => acc + p.value, 0);

  let topIdx = 0;
  for (let i = 1; i < points.length; i++) {
    if (points[i].value > points[topIdx].value) topIdx = i;
  }

  // SVG coordinate system
  const width = 760;
  const height = 270;
  const padLeft = 62;
  const padRight = 20;
  const padTop = 20;
  const padBottom = 46;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((ratio) => {
    const value = minVal + span * ratio;
    const y = padTop + plotH - ratio * plotH;
    return { value, y };
  });

  const hoveredPoint = hoveredIdx !== null ? points[hoveredIdx] : null;
  const metricTitle = metricCol.replace(/_/g, " ");
  const labelTitle = analysis.labelCol.replace(/_/g, " ");

  return (
    <div className="datachart-card">
      <div className="datachart-header">
        <div className="datachart-title-group">
          <span className="datachart-icon">
            <ChartBarIcon size={14} />
          </span>
          <div>
            <div className="datachart-title">
              {metricTitle} by {labelTitle}
            </div>
            <div className="datachart-sub">
              Showing {points.length} of {analysis.totalRows} records &middot; Peak highlighted in amber
            </div>
          </div>
        </div>

        <div className="datachart-controls">
          {analysis.numericCols.length > 1 && (
            <select
              className="datachart-select"
              value={metricCol}
              onChange={(e) => setSelectedMetric(e.target.value)}
              aria-label="Select chart metric"
            >
              {analysis.numericCols.map((col) => (
                <option key={col} value={col}>
                  {col.replace(/_/g, " ")}
                </option>
              ))}
            </select>
          )}
          <div className="chart-type-toggle" role="group" aria-label="Chart type">
            <button
              type="button"
              className={`toggle-pill ${activeType === "bar" ? "is-active" : ""}`}
              onClick={() => setChartType("bar")}
            >
              Bar
            </button>
            <button
              type="button"
              className={`toggle-pill ${activeType === "line" ? "is-active" : ""}`}
              onClick={() => setChartType("line")}
            >
              Line
            </button>
          </div>
        </div>
      </div>

      <div className="datachart-body">
        {hoveredPoint && (
          <div className="datachart-tooltip" role="status">
            <span className="tooltip-label">{hoveredPoint.label}</span>
            <span className="tooltip-val">{formatFullNumber(hoveredPoint.value)}</span>
            {totalSum > 0 && (
              <span className="tooltip-share">
                {((hoveredPoint.value / totalSum) * 100).toFixed(1)}% share
              </span>
            )}
          </div>
        )}

        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="datachart-svg"
          role="img"
          aria-label={`${metricTitle} by ${labelTitle} chart`}
        >
          {/* Horizontal gridlines */}
          {yTicks.map((tick, idx) => (
            <g key={idx}>
              <line
                x1={padLeft}
                y1={tick.y}
                x2={width - padRight}
                y2={tick.y}
                stroke="#E2E8F0"
                strokeDasharray={idx === 0 ? undefined : "4 4"}
              />
              <text
                x={padLeft - 8}
                y={tick.y + 4}
                textAnchor="end"
                className="chart-axis-text"
              >
                {formatShortNumber(tick.value)}
              </text>
            </g>
          ))}

          {activeType === "bar" ? (
            points.map((pt, idx) => {
              const slotW = plotW / points.length;
              const barW = Math.min(44, Math.max(12, slotW * 0.62));
              const x = padLeft + idx * slotW + (slotW - barW) / 2;
              const ratio = (pt.value - minVal) / span;
              const barH = Math.max(2, ratio * plotH);
              const y = padTop + plotH - barH;
              const isHighlight = idx === topIdx || idx === hoveredIdx;

              return (
                <g
                  key={pt.idx}
                  onMouseEnter={() => setHoveredIdx(idx)}
                  onMouseLeave={() => setHoveredIdx(null)}
                  className="chart-bar-group"
                >
                  <rect
                    x={x}
                    y={y}
                    width={barW}
                    height={barH}
                    rx={4}
                    fill={isHighlight ? "#FCA311" : "#14213D"}
                    fillOpacity={hoveredIdx !== null && hoveredIdx !== idx ? 0.65 : 0.94}
                  />
                  <text
                    x={x + barW / 2}
                    y={height - 18}
                    textAnchor="middle"
                    className="chart-axis-text"
                  >
                    {pt.label.length > 10 ? `${pt.label.slice(0, 9)}…` : pt.label}
                  </text>
                </g>
              );
            })
          ) : (
            (() => {
              const coords = points.map((pt, idx) => {
                const x =
                  points.length === 1
                    ? padLeft + plotW / 2
                    : padLeft + (idx / (points.length - 1)) * plotW;
                const ratio = (pt.value - minVal) / span;
                const y = padTop + plotH - ratio * plotH;
                return { ...pt, x, y };
              });
              const linePath = coords
                .map((c, idx) => `${idx === 0 ? "M" : "L"} ${c.x} ${c.y}`)
                .join(" ");
              const areaPath = `${linePath} L ${coords[coords.length - 1].x} ${padTop + plotH} L ${coords[0].x} ${padTop + plotH} Z`;

              return (
                <g>
                  <path d={areaPath} fill="#14213D" fillOpacity="0.07" />
                  <path
                    d={linePath}
                    fill="none"
                    stroke="#14213D"
                    strokeWidth="2.5"
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                  {coords.map((c, idx) => {
                    const isHighlight = idx === topIdx || idx === hoveredIdx;
                    return (
                      <g
                        key={c.idx}
                        onMouseEnter={() => setHoveredIdx(idx)}
                        onMouseLeave={() => setHoveredIdx(null)}
                      >
                        <circle
                          cx={c.x}
                          cy={c.y}
                          r={isHighlight ? 6 : 4}
                          fill={isHighlight ? "#FCA311" : "#14213D"}
                          stroke="#FFFFFF"
                          strokeWidth="2"
                        />
                        {(points.length <= 10 || idx % Math.ceil(points.length / 8) === 0) && (
                          <text
                            x={c.x}
                            y={height - 18}
                            textAnchor="middle"
                            className="chart-axis-text"
                          >
                            {c.label.length > 10 ? `${c.label.slice(0, 9)}…` : c.label}
                          </text>
                        )}
                      </g>
                    );
                  })}
                </g>
              );
            })()
          )}
        </svg>

        <div className="datachart-legend">
          <span className="legend-item">
            <span className="legend-swatch swatch-navy" />
            <span>{metricTitle}</span>
          </span>
          <span className="legend-item">
            <span className="legend-swatch swatch-amber" />
            <span>Peak ({points[topIdx]?.label}: {formatFullNumber(points[topIdx]?.value)})</span>
          </span>
        </div>
      </div>
    </div>
  );
}
