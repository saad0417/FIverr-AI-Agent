# Fiverr AI Account Manager

A local account manager for [saadakhtar680](https://www.fiverr.com/saadakhtar680). It reviews public gigs, prepares changes, searches approved lead sources and, with an authorized Fiverr connection, imports buyer messages, sends approved replies and shows seller orders.

## Start and stop

Requires Node.js 22.18+, npm, local MongoDB and n8n 2.35.7. The launcher uses `mongod` for the project-owned database when no local connection string is provided.

```bash
npm install
npm run setup:n8n
npm start
```

Skip `npm run setup:n8n` if `n8n --version` already works. Stop an older instance of this project's launcher with Ctrl+C before updating or restarting. Wait for the authenticated readiness message, then open `http://127.0.0.1:4317`. The sign-in page uses `fiverr` and the existing password in `data/dashboard-key`. **Sign out** ends your dashboard session. Ctrl+C stops the project processes, and a restart requires signing in again. Campaigns interrupted by shutdown are recovered as paused and wait for an explicit resume.

| Setting | Behavior |
| --- | --- |
| Dashboard | `127.0.0.1:4317` |
| n8n and internal task broker | Prefer `5678` and `5679` and select distinct available localhost ports if needed. The launcher logs the chosen n8n address. Optionally pin either through `FIVERR_N8N_PORT` or `FIVERR_N8N_BROKER_PORT`. |
| MongoDB | The project-managed instance prefers `27018` and can move to a free port. The database defaults to `fiverr_local`. Set `FIVERR_MONGODB_URI` to an existing, single loopback instance. |
| n8n binary and data | Use `FIVERR_N8N_BIN` to point at another executable. The launcher stores the dedicated n8n SQLite database and credential in `data/n8n`. |
| Codex cost gate | Under **Settings → AI drafting**, confirm automatic credit reload is off and save once. The optional launcher override is `FIVERR_CODEX_RELOAD_OFF=1` after the same check. Setting it to `0` keeps it off for that process. |

The launcher imports and publishes [campaign.json](workflows/campaign.json) and [connectivity.json](workflows/connectivity.json), validates the localhost callback, and keeps credentials private in `data/`. On restart after a definition change, it unpublishes those bundled workflows before importing and republishing them. Existing MongoDB campaign history and manually entered data are retained.

## Run a complete acquisition campaign

1. In **Settings**, choose your service focus and the outside sources the app may check. To enable AI drafts, check automatic credit reload in ChatGPT, then confirm it is off under **AI drafting** and click **Save settings**.
2. In **Home**, click **Run manager**. It reviews the public gigs, prepares drafts and images, and finds opportunities from enabled sources. If you connect your Fiverr account, it also imports recent buyer inquiries.
3. The results open automatically. Review a draft and choose **Approve & copy** to copy the reviewed version with one action. The seller dashboard is where you apply gig and profile changes. **Send reply on Fiverr** requires an approved reply and a connected account. **Research and run details** keeps the full evidence and logs available on demand. Use **Dark mode** at the top to save your display preference.
4. Use **Buyers & orders** to check for messages, draft replies, or see recent orders. **More tools** includes profile, publications, opportunities and performance data. Confirm real sales outcomes and import gig statistics to compare impressions, clicks and orders.

## Connect Fiverr for messages and orders

1. [Request an approved developer app](https://www.fiverr.com/docs/get-access) with `seller_read`, `inbox_read`, `inbox_write` and `order_read`. Ask Fiverr to register `http://127.0.0.1:4317/api/seller/callback` exactly. Fiverr must confirm that it accepts this loopback redirect for your app.
2. Set the issued values in a private `.env.fiverr` in the project folder. Create it with owner-only permissions. Never put these values in chat or commit them.

   ```dotenv
   FIVERR_API_CLIENT_ID=<issued client ID>
   FIVERR_API_CLIENT_SECRET=<issued client secret>
   ```

   If Fiverr grants a subset, set `FIVERR_API_SCOPES` to the approved, space-separated list. `seller_read` is required to verify the connected account. The app stores OAuth tokens in the ignored `data/fiverr-connection.json` file with owner-only access.

3. Restart, open **Settings**, and choose **Connect Fiverr**. Sign in on Fiverr as `saadakhtar680`. In **Buyers & orders**, check the inbox or open the latest 20 seller orders. **Settings → AI drafting options → Allow Codex to draft private buyer replies** lets the Sales Agent send the relevant buyer text to Codex with contact details removed where detected. The option starts off. The app checks that the latest buyer message still matches the draft before sending. If Fiverr does not confirm delivery, the app stops resending and asks you to check the conversation.

## Privacy

The dashboard, project-managed database and n8n listen on loopback. The dashboard requires its own password, and n8n callbacks use a separate secret. Browser requests from other sites and requests with proxy forwarding headers are rejected. Runtime data, build output and credential files are excluded from Git. Keep the localhost services on your machine and keep `data/` and `.env.fiverr` private. An independently configured MongoDB instance follows its own access controls.

Fiverr receives official marketplace and account requests. Codex receives the research, confirmed portfolio or other context it needs when AI is enabled. Private buyer messages stay local by default and only enter the Sales Agent's model input if you enable private buyer reply drafting. Drafts and order or buyer records are displayed in the signed-in local dashboard.

## What each section does

| Section | Purpose |
| --- | --- |
| Home | Run the manager and jump directly to work that needs review, buyers or setup. |
| AI agents | Active tasks, latest results, last successful executions, evidence, errors and duration. |
| Review work | Progress, pause, resume, stop, reports and exact-version approvals. |
| Buyers & orders | Recent buyer messages, reply drafting and seller orders through the approved Fiverr API. |
| Profile and Gigs | Public About and listings, observed packages, confirmed experience, individual audits, proposed copy, and complete new gig drafts when evidence and AI are available. |
| Leads | Sources, requirements, budget when exposed, fit score and its reasons, service match, permitted response method and sales stages. |
| Creative studio | Locally rendered 1280 × 769 PNG variations, AI concept prompts when available, and user-supplied PNG or JPEG imports. |
| Gig stats | Imported impressions, clicks, orders and comparison windows with deterministic recommendations and optional Codex interpretation in a performance run. |
| Settings | Source permissions, focus, inference request limit, diagnostics and seller capability detection. |

### Providers and costs

The app checks Codex through the installed CLI and its supported ChatGPT sign-in. It requires a readable Plus allowance and an explicit cost gate, strips API key variables from subprocesses, uses a read-only execution sandbox, never purchases credits and never switches to paid API billing. If the optional SDK module is missing, it can use the documented CLI with the same checks. The application records validated inference separately from cache reuse, failed validation and unavailability. The default budget is seven attempts per campaign and can be adjusted under Settings. [Codex SDK](https://learn.chatgpt.com/docs/codex-sdk) · [Non-interactive Codex CLI](https://learn.chatgpt.com/docs/non-interactive-mode) · [Usage and credit behaviour](https://help.openai.com/en/articles/12642688-using-credits-for-flexible-usage-in-chatgpt-plus-pro)

When Codex is paused or returns an invalid response, Profile Manager and Gig Manager can still create drafts from confirmed skills and retrieved listings. **Review work** labels these drafts **Based on existing information**. A new gig also needs an observed comparison that supports its scope and prices. When there is too little information to draft, the saved audit explains what is missing. The app pauses inference if Codex reports that included usage is unavailable or an available credit balance could be drawn.

When Codex sends an answer that fails validation, the agent shows which field or evidence reference failed without storing the rejected text. One correction can use spare requests within the campaign's limit. If a report says external lead discovery was off, choose your sources in **Settings** and save them. **Run again** uses the currently enabled sources.

Official Fiverr MCP provides public profile details, published gigs and comparable offers. The documented REST API provides private inbox and seller order access with approved OAuth credentials. Gig creation and publishing, profile changes, custom offers, order fulfillment and private gig analytics still use Fiverr's interface. Search performance can be improved through relevant listings and measured with real gig statistics. Fiverr controls search placement and buyers choose whether to order. [Official Fiverr MCP](https://es.fiverr.com/mcp/documentation) · [Seller API reference](https://www.fiverr.com/docs/sellers) · [Inbox API](https://www.fiverr.com/docs/inbox) · [Fiverr search](https://help.fiverr.com/hc/en-us/articles/37332082211217-Fiverr-s-search-and-recommendation-system)

**Hacker News** finds recent freelance threads via HN Search and verifies them through the official public API. Human-written responses are required. **Remotive** reads the attributed public feed, uses a six-hour cooldown and accepts recent, explicit contract or freelance postings relevant to the configured services and geography. Review the employer’s rules before enabling an AI-assisted application draft for a listing. Apply manually through the source if eligible. Public contract listings are opportunities, with no assumed Fiverr conversion. [HN Search API](https://hn.algolia.com/api) · [HN API](https://github.com/HackerNews/API) · [HN Guidelines](https://news.ycombinator.com/newsguidelines.html) · [Remotive public API terms](https://github.com/remotive-com/remote-jobs-api)

The Creative Agent may use Codex for design concepts and prompts. Its PNGs are composed by Sharp, with their origin marked as local layout. A genuine local model pipeline such as ComfyUI needs separate installation, compatible hardware, and licensed weights. It is outside the built-in runtime. [ComfyUI](https://github.com/Comfy-Org/ComfyUI)

### Import performance data

Use comparable dates. Blank values remain unknown. The dashboard replaces a repeated gig/source/window import and compares non-overlapping windows of equal length.

```csv
gig,source,start,end,impressions,clicks,orders
mern-dashboard,Fiverr,2026-11-01,2026-11-07,125,7,0
mern-dashboard,Fiverr,2026-11-08,2026-11-14,140,8,1
```

## Verify

```bash
npm run check
npm test
npm run build
npm run test:live -- --campaign
```

The live command attempts actual integrations. The campaign option adds a local smoke campaign with marketplace reads, external lead discovery and campaign inference disabled. It verifies a saved campaign report and downloads and inspects a generated PNG. The separate Codex probes enforce the cost gate. See [the implementation report](IMPLEMENTATION_REPORT.md) for observed results and remaining verification.
