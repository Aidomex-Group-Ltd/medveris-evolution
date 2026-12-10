import { useState, type FormEvent } from "react";
import { CARE_PLAN_PROGRESS, CARE_PLAN_TEMPLATES } from "@medveris/domain";
import { Badge, Button, Card, EmptyState, ErrorState, Field, Input, LoadingState, Notice, Select, Textarea } from "@medveris/ui";
import { api } from "../../lib/api";
import { formatDate, formatDateTime } from "../../lib/format";
import { useAction } from "../../lib/useAction";
import { useQuery } from "../../lib/useQuery";

interface Review { id: string; progress: string; evaluation: string; status: string; nextReview: string | null; reviewedByName: string; createdAt: string }
interface CarePlan {
  id: string; problem: string; goal: string; interventions: string; priority: string; status: string; reviewDue: string | null;
  reviewOverdue: boolean; version: number; createdByName: string; createdAt: string; reviews: Review[];
}

const progressLabel = (id: string) => CARE_PLAN_PROGRESS.find((item) => item.id === id)?.label ?? id;

function ReviewForm({ admissionId, plan, onDone }: { admissionId: string; plan: CarePlan; onDone: () => void }) {
  const action = useAction();
  const [progress, setProgress] = useState("improving");
  const [evaluation, setEvaluation] = useState("");
  const [nextReview, setNextReview] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    const ok = await action.run("review", async () => {
      await api(`/admissions/${admissionId}/care-plans/${plan.id}/reviews`, {
        method: "POST", body: { progress, evaluation, nextReview: nextReview || null, expectedVersion: plan.version },
      });
    });
    if (ok) onDone();
  }

  return (
    <form className="mv-stack mv-note" onSubmit={submit} style={{ marginTop: 8 }}>
      {action.error ? <span className="mv-small" role="alert">{action.error}</span> : null}
      <div className="mv-form-grid">
        <Field label="Progress" htmlFor={`progress-${plan.id}`}><Select id={`progress-${plan.id}`} value={progress} onChange={(event) => setProgress(event.target.value)}>{CARE_PLAN_PROGRESS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</Select></Field>
        <Field label="Next review" htmlFor={`next-${plan.id}`}><Input id={`next-${plan.id}`} type="date" value={nextReview} onChange={(event) => setNextReview(event.target.value)} /></Field>
      </div>
      <Field label="Evaluation" htmlFor={`evaluation-${plan.id}`}><Textarea id={`evaluation-${plan.id}`} value={evaluation} onChange={(event) => setEvaluation(event.target.value)} required minLength={5} rows={2} /></Field>
      {progress === "goal_met" ? <span className="mv-small mv-muted">Goal met resolves the care plan.</span> : null}
      <Button type="submit" size="sm" disabled={action.busy !== null || evaluation.trim().length < 5}>Save review</Button>
    </form>
  );
}

export function CarePlansPanel({ admissionId, active }: { admissionId: string; active: boolean }) {
  const plans = useQuery<{ carePlans: CarePlan[] }>(`/admissions/${admissionId}/care-plans`);
  const action = useAction();
  const [problem, setProblem] = useState("");
  const [goal, setGoal] = useState("");
  const [interventions, setInterventions] = useState("");
  const [priority, setPriority] = useState("medium");
  const [reviewDue, setReviewDue] = useState("");
  const [reviewing, setReviewing] = useState<string | null>(null);

  function applyTemplate(index: string) {
    const template = CARE_PLAN_TEMPLATES[Number(index)];
    if (!template) return;
    setProblem(template.problem);
    setGoal(template.goal);
    setInterventions(template.interventions);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const ok = await action.run("plan", async () => {
      await api(`/admissions/${admissionId}/care-plans`, { method: "POST", body: { problem, goal, interventions, priority, reviewDue: reviewDue || null } });
      return "Care plan added.";
    });
    if (ok) {
      setProblem(""); setGoal(""); setInterventions(""); setReviewDue("");
      plans.reload();
    }
  }

  return (
    <div className="mv-stack">
      {action.error ? <ErrorState message={action.error} /> : null}
      {action.message ? <Notice tone="success">{action.message}</Notice> : null}
      {active ? (
        <Card title="Add a care plan" description="One nursing problem per plan, with its goal, interventions and review date.">
          <form className="mv-stack" onSubmit={submit}>
            <Field label="Start from a common problem (optional)" htmlFor="plan-template">
              <Select id="plan-template" value="" onChange={(event) => applyTemplate(event.target.value)}>
                <option value="">Choose a template…</option>
                {CARE_PLAN_TEMPLATES.map((template, index) => <option key={template.problem} value={index}>{template.problem}</option>)}
              </Select>
            </Field>
            <div className="mv-form-grid">
              <Field label="Problem" htmlFor="plan-problem"><Input id="plan-problem" value={problem} onChange={(event) => setProblem(event.target.value)} required minLength={3} maxLength={200} /></Field>
              <Field label="Priority" htmlFor="plan-priority"><Select id="plan-priority" value={priority} onChange={(event) => setPriority(event.target.value)}><option value="high">High</option><option value="medium">Medium</option><option value="low">Low</option></Select></Field>
              <Field label="Review by" htmlFor="plan-review"><Input id="plan-review" type="date" value={reviewDue} onChange={(event) => setReviewDue(event.target.value)} /></Field>
            </div>
            <Field label="Goal (expected outcome)" htmlFor="plan-goal"><Input id="plan-goal" value={goal} onChange={(event) => setGoal(event.target.value)} required minLength={3} maxLength={600} /></Field>
            <Field label="Interventions" htmlFor="plan-interventions"><Textarea id="plan-interventions" value={interventions} onChange={(event) => setInterventions(event.target.value)} required minLength={5} maxLength={2000} rows={3} /></Field>
            <Button type="submit" disabled={action.busy !== null || problem.trim().length < 3 || goal.trim().length < 3 || interventions.trim().length < 5}>{action.busy === "plan" ? "Saving…" : "Add care plan"}</Button>
          </form>
        </Card>
      ) : null}
      <Card title="Care plans">
        {plans.loading ? <LoadingState /> : plans.error ? <ErrorState message={plans.error} onRetry={plans.reload} /> : !plans.data?.carePlans.length ? (
          <EmptyState title="No care plans" description="Active and resolved nursing care plans appear here." />
        ) : (
          <div className="mv-stack">
            {plans.data.carePlans.map((plan) => (
              <div key={plan.id} className="mv-note">
                <div className="mv-spread">
                  <span><strong>{plan.problem}</strong> <Badge tone={plan.priority === "high" ? "danger" : plan.priority === "medium" ? "warning" : "neutral"}>{plan.priority}</Badge> <Badge tone={plan.status === "active" ? "info" : "success"}>{plan.status}</Badge>{plan.reviewOverdue ? <> <Badge tone="danger">review overdue</Badge></> : null}</span>
                  <span className="mv-small mv-muted">{plan.createdByName} · {formatDateTime(plan.createdAt)}</span>
                </div>
                <div className="mv-small"><strong>Goal:</strong> {plan.goal}</div>
                <div className="mv-small"><strong>Interventions:</strong> {plan.interventions}</div>
                {plan.reviewDue ? <div className="mv-small mv-muted">Review by {formatDate(plan.reviewDue)}</div> : null}
                {plan.reviews.length ? (
                  <ul className="mv-small" style={{ marginTop: 6 }}>
                    {plan.reviews.map((review) => <li key={review.id}>{formatDateTime(review.createdAt)} — {progressLabel(review.progress)}: {review.evaluation} ({review.reviewedByName})</li>)}
                  </ul>
                ) : null}
                {plan.status === "active" && active ? (
                  reviewing === plan.id
                    ? <ReviewForm admissionId={admissionId} plan={plan} onDone={() => { setReviewing(null); plans.reload(); }} />
                    : <Button size="sm" variant="secondary" onClick={() => setReviewing(plan.id)}>Review</Button>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
