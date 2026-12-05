# Fiverr AI Account Manager roadmap

**Scope** Local research, client acquisition, draft generation, and approved Fiverr inbox replies for [saadakhtar680](https://www.fiverr.com/saadakhtar680).

The upgraded implementation is in this repository. [Setup and operating instructions](README.md) and [audit and verification report](IMPLEMENTATION_REPORT.md) distinguish running local checks, live provider checks, and the integration work still pending.

## Architecture

| Layer | Responsibility |
| --- | --- |
| Local n8n | Dispatch the selected objective through an authenticated localhost workflow. Call agents in evidence dependency order and finalize the report. |
| Node.js and TypeScript | Select steps, run official reads, deduplicate opportunities, score fit, calculate metrics, validate outputs and enforce limits. |
| Codex SDK and documented CLI | Share one serialized reasoning lane. Apply role-specific instructions and JSON schemas. Recheck the included signed-in allowance before uncached inference. CLI fallback applies only when the SDK module is absent. |
| MongoDB | Keep campaigns, leases, step executions, evidence, approvals, seller snapshots, provider diagnostics, settings and bounded caches. |
| Express and React/Vite | Serve the localhost command center, diagnostics, agent outputs, lead pipeline, assets, and draft-review controls. |

Marketplace evidence precedes profile and lead work. The Lead Hunter passes newly qualified buyer requests to Gig Manager and Sales. Gig results inform creative concepts. The Campaign Manager combines actual upstream output with recent run and imported performance evidence. Objective-specific runs skip unrelated steps explicitly. One active campaign at a time keeps queued model requests inside the workflow and agent timeouts.

## Implemented

- An objective picker for a full acquisition run, client discovery, account optimization, offer research, new gigs, existing gig improvements, and performance analysis.
- Seven agent roles with evidence-based structured inference where available. Local auditing, source filtering, metrics and rendering still produce usable records when inference is disabled or blocked.
- Owned-public-profile and gig reads and bounded comparable packages through the official Fiverr MCP. Read-only detected capabilities are visible in Settings.
- An approved Fiverr REST account connection with PKCE, seller identity verification, inbox imports, approved replies, and seller order reads. Home, Review work, and Buyers & orders expose these actions directly.
- Opt-in automatic discovery from Hacker News Search and the official Hacker News API, plus the public Remotive feed. Filters check recency, explicit freelance or contract intent, supported locations when known, niche relevance and duplicates.
- Manual acquisition controls, exact-version approvals, copy and download actions, and manual seller links. External outreach stays in its permitted channel.
- New status and execution records. They distinguish completed results, no matches, blocked tools, skipped work, cached answers, validated inference, runtime failures, approval pending and cancellation.
- The command center shows actual outputs, recent origin and status information, reported pipeline stages, current public artifacts, profiles and gig comparisons, prompts, artwork and uploaded performance data.

## Remaining verification and optional integrations

| Item | Acceptance condition |
| --- | --- |
| Laptop live verification | Start the stack from a network-enabled terminal, run the integration checks, then finish a complete campaign with evidence and provider traces. Verify MongoDB retention across an application restart. |
| Signed-in Codex | Confirm Plus inference and role-specific schema responses under included allowance on the laptop. This environment blocked the account preflight before inference. |
| Genuine lead generation | Check approved live feeds from the laptop. A successful run reports checked sources even when genuine applicable requests are absent. |
| Live Fiverr account access | Obtain approved OAuth client credentials and confirm the local callback URI with Fiverr. Verify read access before sending a user-approved reply. The app currently has no live credentials. |
| Seller operations outside the published API | Publish or edit gigs, change the profile, create custom offers and fulfill orders using Fiverr. Use imported statistics for visibility analysis. |
| Local generative imagery | Evaluate a local ComfyUI model only after confirming compatible hardware, model rights and an offline workflow. Current PNG variants use deterministic layout rendering, with AI concepts when inference works and user-provided artwork imports. |

[Official Fiverr MCP](https://www.fiverr.com/mcp/documentation) · [Codex SDK](https://learn.chatgpt.com/docs/codex-sdk) · [Codex CLI](https://learn.chatgpt.com/docs/non-interactive-mode) · [Official Hacker News API](https://github.com/HackerNews/API) · [Remotive API terms](https://github.com/remotive-com/remote-jobs-api) · [ComfyUI](https://github.com/Comfy-Org/ComfyUI)
