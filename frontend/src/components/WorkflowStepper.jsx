import { CheckIcon } from "./Icons.jsx";

function getWorkflowSteps(turn) {
  if (turn.intent === "General Q" || turn.stage === "search_web") {
    return [
      { id: "route_intent", label: "Understand Question" },
      { id: "search_web", label: "Search & Synthesize" },
    ];
  }

  const baseSteps = [
    { id: "route_intent", label: "Understand Question" },
    { id: "generate_sql_v1", label: "Generate SQL" },
    { id: "execute_sql_v1", label: "Test Query" },
    { id: "reflect_sql_v1", label: "Validate SQL" },
    { id: "awaiting_decision", label: "Human Review" },
  ];

  const isAnalysisBranch =
    turn.lastDecision === "Advanced Analysis" ||
    turn.stage === "execute_sql_v2_for_analysis" ||
    turn.stage === "plan_advanced_analysis" ||
    turn.stage === "execution" ||
    turn.stage === "reflect_advanced_analysis" ||
    turn.stage === "output_pdf" ||
    (turn.completedNodes || []).includes("execute_sql_v2_for_analysis");

  if (isAnalysisBranch) {
    return [
      ...baseSteps,
      { id: "execute_sql_v2_for_analysis", label: "Execute SQL" },
      { id: "plan_advanced_analysis", label: "Plan Analysis" },
      { id: "execution", label: "Run Python BI" },
      { id: "reflect_advanced_analysis", label: "Review Insights" },
      { id: "output_pdf", label: "Build Report" },
    ];
  }

  return [...baseSteps, { id: "execute_sql_v2", label: "Execute SQL" }];
}

export default function WorkflowStepper({ turn }) {
  const steps = getWorkflowSteps(turn);
  const completed = new Set(turn.completedNodes || []);
  const isDone = turn.status === "done";
  const isError = turn.status === "error";
  const isStopped = turn.status === "stopped";
  const isAwaiting = turn.status === "awaiting_decision";

  // Map backend node names to stepper IDs
  const hasCompleted = (stepId) => {
    if (isDone) {
      if (stepId === "awaiting_decision") {
        return completed.has("human_approval_node") || completed.has("interrupt_event");
      }
      return completed.has(stepId);
    }
    if (stepId === "awaiting_decision") {
      return completed.has("human_approval_node");
    }
    return completed.has(stepId);
  };

  // Determine the currently active step index
  let activeIndex = -1;
  if (isAwaiting) {
    activeIndex = steps.findIndex((s) => s.id === "awaiting_decision");
  } else if (turn.status === "streaming") {
    const currentIdx = steps.findIndex((s) => s.id === turn.stage);
    if (currentIdx !== -1) {
      activeIndex = currentIdx;
    } else {
      const firstUncompleted = steps.findIndex((s) => !hasCompleted(s.id));
      activeIndex = firstUncompleted === -1 ? steps.length - 1 : firstUncompleted;
    }
  } else if (isError) {
    const failedIdx = steps.findIndex((s) => !hasCompleted(s.id));
    activeIndex = failedIdx === -1 ? steps.length - 1 : failedIdx;
  }

  return (
    <div className="workflow-stepper" aria-label="Analysis workflow progress">
      {steps.map((step, idx) => {
        let state = "pending";
        if (isDone && hasCompleted(step.id)) {
          state = "completed";
        } else if (isError && idx === activeIndex) {
          state = "error";
        } else if (isAwaiting && step.id === "awaiting_decision") {
          state = "active";
        } else if (turn.status === "streaming" && idx === activeIndex) {
          state = "active";
        } else if (hasCompleted(step.id) && (activeIndex === -1 || idx < activeIndex || isStopped)) {
          state = "completed";
        }

        return (
          <div key={step.id} className={`wf-step wf-${state}`}>
            <span className="wf-indicator" aria-hidden="true">
              {state === "completed" ? (
                <CheckIcon size={11} />
              ) : state === "active" ? (
                <span className="wf-pulse" />
              ) : state === "error" ? (
                "!"
              ) : (
                idx + 1
              )}
            </span>
            <span className="wf-label">{step.label}</span>
            {idx < steps.length - 1 && <span className="wf-connector" aria-hidden="true" />}
          </div>
        );
      })}
    </div>
  );
}
