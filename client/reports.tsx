import type { AiUse, Evidence, GigDraft, Step } from "../src/domain.ts";

export const labels = {
  profile: "Profile Manager", research: "Market Research", gigs: "Gig Manager", creative: "Creative Agent",
  leads: "Lead Hunter", sales: "Sales Agent", campaign: "Campaign Manager",
} as const;
export const stepLabels: Record<string, string> = {
  queued: "Waiting", pending: "Pending", running: "Running", completed: "Legacy completion",
  "completed-with-results": "Completed with results", "completed-with-no-matches": "Completed with no matches",
  "awaiting-approval": "Awaiting approval", skipped: "Skipped", blocked: "Blocked",
  paused: "Paused", stopped: "Stopped", failed: "Failed", cancelled: "Cancelled",
};
export const aiLabels: Record<AiUse["status"], string> = {
  unused: "No inference requested for this step", disabled: "AI disabled for this run",
  blocked: "AI unavailable", invalid: "AI responded, validation failed", inferred: "Validated AI response",
  cached: "Reused a validated AI response",
};
export function evidenceLink(fact: Evidence) {
  return fact.url?.startsWith("https://") ? <a href={fact.url} target="_blank" rel="noreferrer">{fact.label} ↗</a> : fact.label;
}
export function AgentExecution({ step, includeDrafts = false }: { step: Step; includeDrafts?: boolean }) {
  const run = step.execution;
  const output = step.result;
  return <div className="agent-execution">
    {step.error && <p className="error-text">{step.error}</p>}
    {run && <>
      <p>{run.input} · {(run.ms / 1000).toFixed(1)} s · {run.records} output records</p>
      <p><strong>{aiLabels[run.ai.status]}</strong>{run.ai.occurred && run.ai.driver ? ` · Codex ${run.ai.driver.toUpperCase()}` : ""}
        {run.ai.usage && ` · ${run.ai.usage.input} input / ${run.ai.usage.output} output tokens`}</p>
      {run.ai.detail && <p className="muted">{run.ai.detail}</p>}
      {run.ai.quota && <p className="muted">Included allowance used before inference · {run.ai.quota.primaryUsed}%{run.ai.quota.secondaryUsed !== undefined ? ` / ${run.ai.quota.secondaryUsed}%` : ""}</p>}
      {!!run.tools.length && <div className="tools-used"><h4>Tools and sources</h4><ul>{run.tools.map((tool, index) =>
        <li key={index}>{tool.source?.startsWith("https://") ? <a href={tool.source} target="_blank" rel="noreferrer">{tool.name}</a> : tool.name}
          { ` · ${tool.status}${tool.count === undefined ? "" : ` · ${tool.count} records`}${tool.detail ? ` · ${tool.detail}` : ""}`}</li>)}</ul></div>}
    </>}
    {output && <>
      <p className="result-summary">{output.summary}</p>
      {!!output.findings.length && <ul>{output.findings.map((finding, index) => <li key={index}>{finding}</li>)}</ul>}
      {output.marketReview && <>
        <h4>Keyword hypotheses</h4><p>{output.marketReview.keywords.join(", ") || "No supported keyword suggestions."}</p>
        {!!output.marketReview.hypotheses.length && <><h4>Ideas to validate</h4><ul>{output.marketReview.hypotheses.map((item, index) =>
          <li key={index}>{item}</li>)}</ul></>}
        <h4>Service opportunities</h4><ul>{output.marketReview.opportunities.map((item, index) =>
          <li key={index}><strong>{item.offer}</strong> · {item.gap} · {item.evidence.join(", ")}</li>)}</ul>
      </>}
      {!!output.comparisons?.length && <details><summary>Observed competitor offers and packages</summary><ul>{output.comparisons.map((item) => <li key={item.url}>
        <a href={item.url} target="_blank" rel="noreferrer">{item.title}</a> · {item.currency} {item.price}<p>{item.observation}</p>
        {item.packages?.map((p, index) => <div key={index}>{p.tier} · {p.currency} {p.price} · {p.title} · {p.description}</div>)}
      </li>)}</ul></details>}
      {output.profileReview && <details><summary>Profile review and suggested About section</summary>
        <div className="compare-grid"><div><h4>Observed About</h4><pre>{output.profileReview.before || "Unavailable for this run."}</pre></div>
          <div><h4>Suggested About</h4><pre>{output.profileReview.after || "A validated draft was unavailable."}</pre></div></div>
        {!!output.profileReview.skills.length && <p><strong>Confirmed skills</strong> {output.profileReview.skills.join(", ")}</p>}
        <ul>{[...output.profileReview.portfolio, ...output.profileReview.rationale].map((item, index) => <li key={index}>{item}</li>)}</ul>
      </details>}
      {output.gigReview?.existing.map((gig) => <details key={gig.id}><summary>Audit · {gig.title}</summary>
        <ul>{gig.findings.map((finding, index) => <li key={index}>{finding}</li>)}</ul></details>)}
      {output.gigReview?.newGig && <details><summary>New gig draft · {output.gigReview.newGig.title}</summary>
        <GigDetails gig={output.gigReview.newGig} /></details>}
      {includeDrafts && output.drafts.map((draft, index) => <details key={index}><summary>{draft.title}</summary><pre>{draft.content}</pre></details>)}
      {includeDrafts && output.assets?.map((asset) => <figure key={asset.id}>
        <img src={`/api/assets/${asset.id}`} alt={asset.title} loading="lazy" />
        {asset.prompt && <details><summary>AI image prompt</summary><p>{asset.prompt}</p></details>}
        <figcaption><a href={`/api/assets/${asset.id}`} download>Download {asset.title} ↓</a></figcaption>
      </figure>)}
      {output.plan && <><h4>Action plan</h4><p>{output.plan.goal}</p><ol>{output.plan.actions.map((item, index) =>
        <li key={index}><strong>{item.title}</strong> · {item.reason}</li>)}</ol></>}
    </>}
    {run && <>
      {!!run.limitations.length && <details><summary>Limitations</summary><ul>{run.limitations.map((item, index) => <li key={index}>{item}</li>)}</ul></details>}
      {!!run.evidence.length && <details><summary>Evidence used</summary><ul>{run.evidence.map((fact) => <li key={fact.id}>
        <strong>{fact.id} · {evidenceLink(fact)}</strong> <small>{fact.kind}</small><div>{fact.observation}</div>
      </li>)}</ul></details>}
      <p className="muted"><strong>Next step</strong> {run.next}</p>
    </>}
    {output && !run && <p className="muted">This run predates execution tracking. Its inference and source activity cannot be verified from the saved record.</p>}
    {!run && !output && <p className="muted">{step.status === "running" ? "Working on this task." :
      step.status === "completed" ? "The legacy step has no saved output." : "This step has no output yet."}</p>}
  </div>;
}

export function GigDetails({ gig }: { gig: GigDraft }) {
  return <div className="gig-details">
    <p>{gig.category} / {gig.subcategory}</p><p>{gig.description}</p>
    <p><strong>Tags</strong> {gig.tags.join(", ")}</p>
    <div className="package-grid">{gig.packages.map((tier) => <article key={tier.name}><h4>{tier.name} · USD {tier.usd}</h4>
      <p>{tier.days} days · {tier.revisions} revisions</p><ul>{tier.deliverables.map((item) => <li key={item}>{item}</li>)}</ul>
    </article>)}</div>
    <h4>Buyer requirements</h4><ul>{gig.requirements.map((item) => <li key={item}>{item}</li>)}</ul>
    <h4>Exclusions</h4><ul>{gig.exclusions.map((item) => <li key={item}>{item}</li>)}</ul>
    <h4>Frequently asked questions</h4><dl>{gig.faq.map(({ question, answer }) => <div key={question}><dt>{question}</dt><dd>{answer}</dd></div>)}</dl>
    <h4>Thumbnail concept</h4><p>{gig.thumbnail}</p>
    <h4>Positioning and rationale</h4><p>{gig.positioning} {gig.rationale}</p>
    <p className="muted">Evidence in the gig audit · {gig.evidence.join(", ")}</p>
  </div>;
}
