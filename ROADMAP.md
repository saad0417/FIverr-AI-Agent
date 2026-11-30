# Local Fiverr AI Account Manager

**Research date** 1 December 2026  
**Seller** [Saad Akhtar · saadakhtar680](https://www.fiverr.com/saadakhtar680)  
**Status** Conditionally approved for Phase 0. Phase 1 requires Saad's approval of the Phase 0 results.

[Phase 0 results and rerun instructions](phase0/README.md)

## Goal and first release

Help Saad turn relevant buyer requests into qualified conversations and genuine Fiverr orders. The first release will prioritize finding permitted opportunities, matching each one to a specific gig, and preparing a focused proposal for review. Listing improvements and performance analysis support that workflow. A single-user React and Vite frontend, local Express backend, and local MongoDB make the results reviewable and reproducible.

Initial additional operating cost is zero. Use the included Codex allowance, free authorized data sources, local MongoDB, and local rendering or seller-supplied artwork. Pause inference if included allowance cannot be confirmed or is exhausted. Disable automatic credit reload for this workflow wherever the account offers it. Exclude paid APIs, paid lead feeds, add-ons, cloud hosting, scheduled jobs, and background monitoring. Network reads and Codex inference run only within a manually started, approved run. Local imports, draft editing, rendering, and deterministic metrics remain usable offline.

## What the research established

### Fiverr marketplace and seller access

- Fiverr publishes a free, hosted MCP endpoint at `https://mcp.fiverr.com/mcp` using Streamable HTTP. Its public search and vetting calls require no seller login or API key. The documented tools cover freelancer search, public profiles, published gigs, and reviews, plus buyer-side project scoping and handoff to Mira. Use the public read tools only for inquiries within their documented scope. The buyer-side handoff has no role in this app. [Fiverr MCP technical documentation](https://www.fiverr.com/mcp/documentation)
- The official MCP documentation and available Fiverr connector expose no authenticated seller operations for private gigs, analytics, orders, inbox, account settings, publishing, or sending messages and offers. No documented general-purpose seller API for those functions was found. A partner-only integration would require separate evidence of access and permitted scopes before it could enter the design. Fiverr's terms restrict unauthorized automation and extraction. Seller approval is required for account actions and does not grant access to a Fiverr integration. [Fiverr MCP help](https://help.fiverr.com/hc/en-us/articles/52715474121361-Using-Fiverr-MCP-in-your-AI-agent), [Fiverr Terms of Service, section 8.8](https://www.fiverr.com/legal-portal/legal-terms/terms-of-service)
- The public profile describes MERN development, animated 3D websites, and AI automation and agents. The public page and Fiverr's official published-gigs connector both showed two live web-development gigs. Their packages were **$80 / $150 / $300** and **$80 / $150 / $250** in USD at the time of the lookup. Both start with a closely comparable MERN package and expand into similar dashboard, authentication, and payment work. The public title of the second listing contains a spelling error in “development.” This is enough to prioritize a differentiation and copy audit. Actual search performance, full seller-side fields, and unpublished inventory remain unknown. [Public seller profile](https://www.fiverr.com/saadakhtar680), [Published-gigs tool documentation](https://www.fiverr.com/mcp/documentation#available-tools)

### Codex and ChatGPT Plus

- The [Codex TypeScript SDK](https://learn.chatgpt.com/docs/codex-sdk) is `@openai/codex-sdk`. It starts a Codex CLI subprocess, exchanges structured events, and supports JSON Schema output. The CLI officially supports ChatGPT sign-in for subscription access and manages its own credential cache. The SDK source provides an optional API key and otherwise delegates execution to Codex. An SDK call reusing the signed-in user's supported CLI session is therefore the preferred route to validate for this personal local tool. The SDK docs emphasize coding and engineering workflows, so structured seller drafts, compatibility with the installed version, and subscription-backed execution are acceptance checks. [SDK implementation and examples](https://github.com/openai/codex/tree/main/sdk/typescript), [Codex authentication](https://learn.chatgpt.com/docs/auth)
- On this machine, Node.js **22.22.3**, npm **10.9.8**, MongoDB server binary **8.3.11**, and Codex CLI **0.172.0** are installed. `codex login status` reported `Logged in using ChatGPT` during planning. The Phase 0 report records the results of live checks separately from installation and login status.
- Plus includes Codex under plan-dependent limits. OpenAI API billing is separate, and Plus does not qualify for the current subscription API-credit grant. Leave the SDK's API-key and custom endpoint options unset. With the selected signed-in Codex mode, show a recoverable status when authorization or allowance fails and let Saad continue editing manually. The app should never purchase credits or switch to usage-based billing. Check account-level controls during validation if existing credits could be used after included quota. [Codex plan access](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan), [Codex usage limits](https://help.openai.com/en/articles/20001625-understanding-chatgpt-and-codex-usage-limits), [API-credit eligibility](https://help.openai.com/en/articles/20001626-api-credits-benefit-for-eligible-chatgpt-subscriptions)
- If the SDK cannot reliably use the supported signed-in session, evaluate the documented `codex exec` interface with schema-constrained output. A local `codex app-server` over stdio is another documented option if the app needs managed login, account status, or richer events. Verify current eligibility before adopting that path. OpenAI directs commercial or hosted integrations to Sign in with ChatGPT for approved integrations. The app should never read, copy, or replay Codex credentials or call private ChatGPT endpoints. Keep manual drafting available and consider a separately approved local model adapter if the supported Codex paths prove unsuitable. [Non-interactive Codex](https://learn.chatgpt.com/docs/non-interactive-mode), [App-server authentication](https://learn.chatgpt.com/docs/app-server#auth-endpoints), [Sign in with ChatGPT](https://developers.openai.com/siwc)

## Feature feasibility

| Capability | First-release workflow | Access and limitations |
| --- | --- | --- |
| Audit existing gigs | Pull the seller's published gigs through Fiverr MCP. Add seller-entered tags, package details, optional thumbnail files, and performance snapshots. Report clarity, positioning overlap, deliverables, pricing consistency, and evidence behind each finding. | Available for public listings. Private and unpublished fields require seller input. Label incomplete audits and link findings to the supporting evidence. |
| Research competitors, demand, and keywords | Run small, user-initiated, in-scope marketplace queries. Compare comparable offers by buyer intent, scope, price, currency, delivery, and positioning when those fields are available. Derive keyword candidates from observed gig language and recurring needs in genuine inquiries. Record query, date, sources, sample size, and how each signal was derived. | Marketplace matches, listed prices, and reviews are limited supply or activity signals. They do not establish Fiverr-wide demand, historical trends, keyword volume, or ranking. Use the seller's own advanced keyword data if already available and supplied. |
| Create new gigs relevant to skills | Use confirmed skills, portfolio evidence, and available delivery capacity to generate a complete local gig draft. Include category, title, tags, description, packages, delivery, revisions, exclusions, FAQ, requirements, and gallery brief. | Start with hypotheses such as a scoped MERN dashboard, a Three.js landing page, or an AI workflow integration. Confirm proof of skill and check each concept against the existing gigs and market sample. Publish manually after review. |
| Optimize titles, descriptions, tags, and pricing | Generate field-level before/after suggestions. Match buyer language to a concrete deliverable, remove overlap and vague claims, and compare tiers against equivalent scope. Check price floors using Saad's time estimate, direct costs, and confirmed Fiverr fees. | Fiverr documents up to five tags. Validate category, package fields, and constraints against the current gig editor before applying. Prices are recommendations grounded in comparable scopes and Saad's costs. |
| Prepare professional thumbnails | Support editable local templates and local uploads of AI-generated PNG or JPEG artwork supplied by Saad. Record provenance and usage rights, preview at marketplace card size, and export a checked Fiverr-ready image. | Fiverr recommends **1280 × 769 px**. The workflow uses local rendering and import. A live image-generation API is outside the initial budget. |
| Discover client acquisition opportunities | Merge permitted external freelance requests with seller-entered Fiverr Inbox and Mira matches, invitations, and referrals. Rank by gig fit, reply eligibility, scope, budget, timing, and evidence. Show a concrete next action and the matching Fiverr gig for each eligible lead. | External sources require approved read access and rules that permit the intended use. Fiverr points sellers to Mira Inbox conversations. No supported seller opportunity feed was verified. |
| Generate personalized proposals and replies | Use a redacted project brief or selected conversation excerpt and confirmed portfolio facts. Draft an opening, a short scope, milestones or delivery estimates where relevant, and the smallest set of clarifying questions. Review before copying a reply or custom offer into Fiverr. | The app cannot read the seller inbox through current MCP or send messages and offers. Use existing legitimate project discussions and the Fiverr Inbox for custom offers. |
| Track and analyze gig performance | On a successful form entry or CSV import, automatically recompute the funnel, compare available baselines, flag weak stages and coverage gaps, and suggest one testable next step. Save the analysis alongside the import and surface it in the acquisition run. | Accept a native export only after verifying availability and format. Standard metrics come from the seller's dashboard, and advanced data depend on plan and account features. |

[Creating a Gig](https://help.fiverr.com/hc/en-us/articles/360010451397-Creating-a-Gig), [Gig image guidelines](https://help.fiverr.com/hc/en-us/articles/15863342952977-Creating-Gig-images-and-tagging-your-Gig-gallery), [Fiverr search and recommendations](https://help.fiverr.com/hc/en-us/articles/37332082211217-Fiverr-s-search-and-recommendation-system), [Seller Plus analytics](https://help.fiverr.com/hc/en-us/articles/6523401252881-Advanced-Analytics-for-Seller-plus)

[Fiverr Mira for freelancers](https://help.fiverr.com/hc/en-us/articles/52443936155153-Finding-talent-with-Mira), [Legacy Briefs and transition](https://help.fiverr.com/hc/en-us/articles/4415608857745-Personalized-offers-Briefs-for-freelancers), [Custom offers](https://help.fiverr.com/hc/en-us/articles/360010559198-Creating-and-managing-custom-offers), [Managing gigs and gig statistics](https://help.fiverr.com/hc/en-us/articles/360011028318-Managing-your-Gigs)

## Architecture

```mermaid
flowchart LR
  Seller["Saad"] --> UI["React and Vite · review queue"]
  UI --> App["Express · loopback API"]
  Seller --> CLI["npm run acquire · manual start"]
  CLI --> Agent["Central agent orchestrator · bounded task graph"]
  App --> Agent
  App --> Store[("Local MongoDB")]
  App --> Export["Local thumbnails and approved draft bundles"]
  Agent --> Store
  Agent --> Research["Fiverr MCP client · public reads"]
  Research --> Fiverr["Official Fiverr MCP"]
  Agent --> Leads["Approved free lead-source adapters · read-only"]
  Agent --> AI["Codex adapter · confirmed prompts and structured output"]
  AI --> Codex["Signed-in local Codex runtime"]
  Codex --> Inference["OpenAI inference"]
  Seller --> Site["Fiverr seller interface · manual publishing and sending"]
```

- **Application.** React + Vite present a prioritized opportunity and approval queue, with gig evidence and performance available where needed. Express serves the production React build and API on `127.0.0.1`. Use a loopback-only Vite server and API proxy in development. Enforce the expected Host and Origin and protect mutating routes with a local session and CSRF tokens. Start manually and cancel active tasks on shutdown.
- **Central agent orchestrator.** One manual command, planned as `npm run acquire`, loads a preset and shows the approved read sources and Codex budget. It refreshes public gigs, discovers eligible leads, analyzes newly imported metrics, audits the relevant gigs, ranks matches, and drafts a short list of proposals or improvements. Fixed TypeScript workflow steps control sequencing, concurrency, timeouts, request limits, and cancellation. Codex performs bounded reasoning tasks. Store per-step results and duplicate-proof lead IDs so a failed source or exhausted quota leaves a usable partial report. The same orchestrator can serve the UI. It has read and local-draft capabilities only.
- **Fiverr adapter.** Use the official TypeScript MCP client against the documented Fiverr URL. Perform tool discovery during the approved compatibility check, and call only the allowlisted public read tools. Check tool input and output schemas, handle pagination and rate limits, and bound timeouts, pages, and results. Avoid repeat pulls with short-lived caching where permitted. Store only necessary source references and derived notes within Fiverr's permitted scope. Use seller-owned data as the durable record. Do not store a bulk competitor dataset, call private endpoints, or ask for Fiverr cookies, passwords, or session data. [Fiverr MCP documentation](https://www.fiverr.com/mcp/documentation), [Fiverr Terms of Service](https://www.fiverr.com/legal-portal/legal-terms/terms-of-service)
- **Codex adapter.** Send each requested task with just the relevant inputs, source references, and an explicit output schema. Validate the final response again in Node.js before saving it. Use isolated task workspaces, read-only permissions, a restricted environment without API keys, and no Fiverr connector, browser, or mutating tools in the Codex process. Verify that user configuration and hooks cannot open extra tool access and that the model cannot read seller files outside the intended context. Read-only mode by itself only addresses writes. Bound task duration and concurrency, and keep draft editing available after timeouts, quota errors, or invalid output.
- **Private data.** Show the exact redacted prompt for client or account material before sending it to Codex. Keep raw threads, credentials, personal contact details, and unrelated attachments out of prompts and application logs. Treat descriptions, reviews, and client excerpts as untrusted text. Escape displayed HTML, validate imports, and keep model output as a draft even if it contains links or requests to take an action. Keep files and database access restricted to the local user and exclude private data and exports from version control. [ChatGPT data controls](https://help.openai.com/en/articles/7730893-data-controls-in-chatgpt)
- **Persistence.** Use a dedicated MongoDB database and a least-privilege application user. Keep local assets in a restricted folder with metadata in MongoDB. Provide local export and deletion. Backup and restore are user-initiated. Planned data must work with standalone MongoDB, so single-document updates carry state transitions and related identifiers where an atomic decision is required. [MongoDB Node.js driver](https://www.mongodb.com/docs/drivers/node/current/)

### Review and approval

Starting a run authorizes only the selected source reads and the specified Codex input scope. Approve new sources before enabling them. Preview redacted private material before sending it to Codex. Publishing, account changes, public posts, replies, custom offers, and any external contact require a separate, exact-action approval per item.

1. Generate or edit a local draft. Create a review item with its action type, target gig or recipient, exact copy or settings diff, price and currency when relevant, and any asset versions.
2. Saad approves or rejects the exact version. Record the timestamp and version in MongoDB. A changed field, recipient, price, or attachment invalidates that approval. The app's approval record is separate from Codex runtime permissions.
3. After approval, enable copying or exporting the final material and provide a link to the relevant Fiverr screen. Saad signs in directly to Fiverr to publish a gig, edit an account setting, send a reply, or submit an offer. Mark completion only when Saad confirms the action.
4. Future automated writes require Fiverr's explicit authorization and verified endpoint scopes, a separate implementation decision, and a fresh approval bound to the exact action. Before adding retries, verify provider idempotency and how to reconcile an uncertain outcome.

The app supports legitimate inquiries and genuine orders. Exclude unsolicited promotional messages, bulk outreach, fake reviews, and artificial engagement. Keep Fiverr-origin communication and payment on the platform. [Fiverr Community Standards](https://help.fiverr.com/hc/en-us/articles/32242973123985-Our-Community-Standards), [Fiverr Terms of Service](https://www.fiverr.com/legal-portal/legal-terms/terms-of-service)

### External leads and thumbnail imports

- Start with seller-authorized referrals and request links. Candidate automated sources are free official APIs or publisher-provided feeds for opt-in freelance requests. For example, the official Hacker News API can expose human-selected freelance threads, subject to checking each thread and site's rules before enabling retrieval or replying. HN's guidelines prohibit generated comments, so that source would support discovery and human-written replies only. [Official Hacker News API](https://github.com/HackerNews/API), [Hacker News submission and commenting guidelines](https://news.ycombinator.com/newsguidelines.html)
- Record the approved source, access method, rate limit, retention rules, reply channel, and Fiverr-link eligibility. Screen for fresh, explicit requests for relevant services. Drop closed posts and duplicates. Store minimal request context and a source link. A public page alone does not establish authorization to collect contact details or promote a gig. Offer the Fiverr gig link only when the source and request permit it. Route each approved response through the permitted channel and have Saad send it manually.
- Accept uploaded artwork files rather than fetching arbitrary image URLs. Validate the actual file type, dimensions, and decoded size, strip metadata on export, and allow crop-and-fit to the Fiverr recommendation. Keep an asset record for whether it was AI-generated, its source or tool, and Saad's confirmation of commercial usage rights. Preview the asset alongside the gig text before approval. [Fiverr Gig image guidelines](https://help.fiverr.com/hc/en-us/articles/15863342952977-Creating-Gig-images-and-tagging-your-Gig-gallery)

### Data model and measurement

| MongoDB collection | Planned records |
| --- | --- |
| `sellerProfiles`, `gigs` | Confirmed skills and portfolio evidence, local gig ID, optional published URL and external ID, current fields, observed status, and source references. |
| `researchRuns` | Query, filter, timestamps, sample size, permitted source references, comparison notes, and confidence. Each recommendation links to the evidence that supports it. |
| `opportunities`, `acquisitionRuns` | Source, sanitized scope, fit and reasons, matched gig, reply eligibility, budget, timing, funnel status, and per-step run outcomes. |
| `drafts`, `assets` | Versioned gig audits, draft copy and offers, thumbnail metadata, asset rights and export references. |
| `approvalRecords` | Target and action, approved immutable version, status, decision time, and optional user-confirmed Fiverr completion time. |
| `metricSnapshots`, `metricAnalyses` | Gig, source, reporting window, counting definitions and metric values, plus a versioned automatic analysis of baseline deltas, funnel bottlenecks, coverage, and next-step suggestions. |

- Represent unavailable figures explicitly and preserve genuine zeroes. Update equivalent snapshots without double-counting repeated imports. Use a unique key for gig, source, and reporting window, and preserve capture time and correction history. Record whether the value is a daily count or a rolling aggregate. Do not sum overlapping aggregate windows.
- Calculate click-through rate as clicks ÷ impressions and the standard Fiverr Gig conversion measure as orders ÷ impressions. If showing orders ÷ clicks, label it **orders per click** and display only when the source supports a comparable period and population. Keep denominator-zero rates unavailable and flag low-volume comparisons. [Fiverr gig metric definitions](https://help.fiverr.com/hc/en-us/articles/360011028318-Managing-your-Gigs)
- Run deterministic analysis as part of every accepted import. Group by gig and comparable source and date window, calculate baseline deltas, and flag the stage that warrants inspection. Treat diagnoses as hypotheses. A corrected import recomputes affected results. Optional Codex explanations use the already-calculated figures under the approved allowance.
- Track discovered requests, qualified leads, user-confirmed replies or proposals, client responses, and genuine Fiverr orders. Record attributed orders only when Saad has supporting evidence, such as a confirmed conversation-to-order link. Retain unknown attribution and track conversion by source to decide where to spend the next manual run.
- Record a baseline before a published change and compare comparable windows by gig, date coverage, and traffic source where available. Record the changed fields alongside each experiment. Review visibility and clicks after 7–14 days when data is available and allow roughly 30 days for a keyword review. Track genuine orders alongside the leading indicators. Treat before/after changes as observational, since traffic mix, competition, seasonality, and platform ranking can also change. [Fiverr guidance on gig edits](https://help.fiverr.com/hc/en-us/articles/360010451397-Creating-a-Gig), [Fiverr keyword guidance](https://help.fiverr.com/hc/en-us/articles/6523401252881-Advanced-Analytics-for-Seller-plus)

## Proposed folder structure

```text
Fiverr AI Agent/
├── ROADMAP.md
├── README.md
├── package.json
├── package-lock.json
├── tsconfig.json
├── .env.example
├── .gitignore
├── phase0/                 # Standalone live integration checks and results
├── client/                 # React and Vite acquisition and review interface
├── src/                    # Express backend and local command entry points
│   ├── main.ts
│   ├── config.ts
│   ├── routes/             # Express API and production React serving
│   ├── orchestrator/       # Manual acquisition command and task execution
│   ├── workflows/          # Audits, research, gig drafts, leads, and replies
│   ├── integrations/
│   │   ├── codex/          # Auth preflight, structured calls, and error handling
│   │   ├── fiverr/         # Official MCP client and public-read allowlist
│   │   └── leads/          # Approved external lead-source adapters
│   ├── metrics/            # Form and CSV validation, snapshots, and comparisons
│   ├── approvals/          # Versioned review and export controls
│   ├── media/              # Templates, AI-art imports, rendering, and validation
│   └── db/                 # MongoDB connection, repositories, and indexes
├── tests/                  # Fixtures, workflow checks, and adapter contracts
└── data/                   # Ignored runtime files, thumbnails, and exports
```

## Dependencies

| Dependency | Role |
| --- | --- |
| Node.js 22, npm 10, local MongoDB Community Server 8.x | Start with installed runtimes and verify the Node driver and server combination. Commit the npm lockfile after versions are selected. |
| `typescript`, `tsx`, `@types/node` | Compile and type-check TypeScript and run the development entry point. Use the built JavaScript for normal local starts. |
| `react`, `react-dom`, `vite`, `@vitejs/plugin-react`, React type declarations | Local client build and development tooling. Introduced in Phase 1. |
| `express`, `@types/express` | Loopback JSON API and serving the production React build. Introduced in Phase 1. |
| `mongodb` | Official Node.js driver for local persistence and indexes. |
| `zod`, `csv-parse` | Validate configuration, input, and model output and parse app-format metric CSV files. |
| `@openai/codex-sdk` | Preferred Codex adapter. Pin a compatible release after testing its CLI and signed-in execution. Use the official CLI directly only if needed. |
| `@modelcontextprotocol/client` | Official v2 TypeScript MCP client for Streamable HTTP. Test interoperability with Fiverr before pinning a version. |
| `sharp` | Local template compositing, resizing, and PNG/JPEG export with preview checks. |
| `node:test` | Built-in test runner for schema, metrics, approval, and integration contract tests. |

[MongoDB Node.js driver](https://www.mongodb.com/docs/drivers/node/current/), [Codex SDK source](https://github.com/openai/codex/tree/main/sdk/typescript), [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)

## Implementation phases

| Phase | Deliverable | Exit criteria |
| --- | --- | --- |
| 0. Live integration checks | Implement a standalone check for keyless signed-in Codex SDK inference, schema-valid sample gig audit, official Fiverr MCP connection and published-gig retrieval, and local MongoDB ping. Record exact failures and fallback evidence. | Report each of the five outcomes separately. A connector fallback or CLI login alone does not satisfy the standalone SDK checks. Stop for Saad's approval before Phase 1. |
| 1. Local acquisition workspace | Add the manually started React + Vite and Express workspace, MongoDB stores, seller skills and portfolio intake, metrics form/CSV with automatic analysis, and the orchestrator entry point. | An import immediately surfaces comparable funnel signals. The command can resume safe local work or report partial results. Restart preserves data and reimports avoid duplicate counts. |
| 2. Lead discovery and gig fit | Add authorized external-source adapters and manual Mira/buyer intake. Match real requests to Saad's gigs, compare public market positioning, and prioritize qualified leads. | Every lead has provenance, objective fit reasons, reply eligibility, and a next action. Closed, duplicative, or ineligible requests are excluded. |
| 3. Proposals and approval workflow | Draft individualized replies, proposals, and custom offers for real matching requests. Require approval for each exact recipient, channel, price, message, and attachment before manual execution. | A one-command run produces a short, actionable review queue. Edits invalidate approval, and the app never sends or publishes on the user's behalf. |
| 4. Gig optimization and thumbnail workflows | Generate differentiated gig drafts and optimize existing listings from recorded evidence. Support local templates and AI-art uploads and export approved gig bundles. | Changes have an evidence-based rationale, images pass size and provenance checks, and Saad can publish approved material manually. |
| 5. Order measurement and operating checks | Track proposal and order outcomes, compare baselines and changes, verify backup/restore, and document normal operation. | Results distinguish attributed and unknown orders, manual workflows stay available offline, and partial or failed runs preserve recoverable state. |

## Limits and decisions to revisit

- Fiverr ranking, keyword volume, future demand, buyer identity, and order attribution cannot be inferred reliably from a small public sample. Success is measured using seller-provided impressions, clicks, qualified inquiries, and genuine orders over comparable periods. An order increase cannot be guaranteed.
- The account's current Seller Plus status, private gig fields, Mira availability, and export options are unverified. The first release works with the basic seller dashboard and manually entered data. No paid Fiverr add-ons are needed for the planned workflows.
- Included Codex allowance, supported model options, authentication rules, MCP tools, and Fiverr category constraints can change. Recheck them before pinning integrations and before adding any authenticated seller operation.
- Use a local renderer and approved artwork imports with the loopback React UI. Dedicated image generation, always-on monitoring, cloud deployment, paid lead sources, and seller-side write adapters each require a later scope decision.
