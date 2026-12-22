# Final Inspection for Jira

**A shipment cannot be moved to Done until it passes a real, sample-based final inspection.**

Final Inspection is an Atlassian Forge app for Jira. Before goods leave a factory or warehouse, an inspector checks a sample. Today that check usually lives in a spreadsheet or on paper. Jira never sees it, so a shipment can be marked shipped even when the inspection failed, or was never done.

This app puts the inspection inside the Jira ticket and makes the workflow obey the result.

## What it does

| | |
|---|---|
| **Sample plan from the standard** | Enter lot size and the acceptable quality limits (AQL). The app uses the ISO 2859-1 single-sampling table to decide how many pieces to check and how many defects are allowed. |
| **Random cartons** | The app picks which cartons to open. The inspector cannot choose the "good" ones. |
| **Defects with photos** | Each defect is pinned on a photo and marked critical, major or minor. |
| **PASS or FAIL by rule** | The verdict is calculated, never typed. Any critical defect fails the lot. |
| **Workflow gate** | A workflow validator blocks the "Done" transition until the latest inspection is a PASS, and tells the user exactly why: *"Final inspection failed: 8 major (limit 7)."* |
| **Fix and re-inspect** | A FAIL creates a fix ticket. Re-inspection is only allowed after a FAIL, needs a fix note and draws new cartons. Full history is kept. |
| **Hard to fake** | Every closed inspection is sealed with a hash chain, so a record changed after closing is detected and blocks the shipment. Removed defects stay in the report with who removed them. The same photo file cannot be used on two shipments. A PASS faster than 3 seconds per piece needs a written reason, which everyone can see. Two people editing at once cannot overwrite each other. |
| **Quality Control Dashboard** | Full-page Jira global dashboard (`Quality Control Dashboard`) with KPIs, supplier risk scorecards, defect Pareto, photo evidence gallery, integrity alerts, CSV export, and a **Teamwork Graph Shipment Impact Explorer**. |
| **Teamwork Graph Impact Explorer** | Maps suppliers, Jira projects, shipments, corrective fix tickets, and real assignees using Atlassian Teamwork Graph (`requestTeamworkGraph`), with an honest fallback to authorized Jira relationships when graph scopes are unavailable. |
| **Rovo Agent & Atlassian MCP** | *Final Inspection Analyst* (`rovo:agent`) and the **Final Inspection MCP server** (`rovo:mcp`, tag `finalqc`) expose 5 read-only (`GET`) tools for Rovo Chat and org-admin-approved external MCP clients. |

Works for any goods: garments, ceramics, electronics, furniture. The demo data uses jackets, mugs, shirts and lamps.

## Atlassian MCP Tools (`rovo:mcp`)

All 5 tools are read-only (`actionVerb: GET`), execute under the signed-in user's Jira permissions (`api.asUser()`), and never approve or release shipments:

| Tool Key | Purpose |
|---|---|
| `get-shipment-inspection` | Full round-by-round inspection record, AQL limits, defective piece counts, defects, seal integrity, and visible fix tickets for one shipment. |
| `list-blocked-shipments` | Prioritized list of all currently blocked shipments (`TAMPERED` → `FAIL` → `IN_PROGRESS`) with blocker reasons and visible fix tickets. |
| `find-defect-patterns` | Cross-shipment defect Pareto, severity distribution, supplier failure counts, fast-pass flags, and tampered records. |
| `get-supplier-quality-report` | Structured supplier scorecard (first-pass yield, latest pass rate, re-inspection rate, defect breakdown, risk level with `< 3` shipment limited-sample guard). |
| `get-shipment-readiness` | ISO 2859-1 release eligibility check (`PASS`, `FAIL`, `IN_PROGRESS`, `NOT_STARTED`, `TAMPERED`, `FIX_TICKET`), counts vs limits, corrective action key, and next steps. |

An open-source agent skill for external MCP clients is included at [skills/final-inspection/SKILL.md](skills/final-inspection/SKILL.md).

### Enabling Atlassian MCP (Org Admin Opt-In)

1. Install and upgrade the app on your Jira site (`forge install --upgrade` if upgrading an existing installation).
2. In **Atlassian Administration** (`admin.atlassian.com`), open **Apps → AI settings / Rovo MCP Server** (or your organization's Atlassian MCP controls).
3. Explicitly enable third-party Forge MCP tool access for **Final Inspection** (`finalqc`) and authorize the external MCP clients your team uses (such as Claude Desktop, Cursor, or VS Code).
4. Users connect via Atlassian's Remote MCP Server using OAuth under their own Jira account so every tool call respects their exact Jira project and issue permissions.

## How it is built

- **Forge modules:** `jira:issuePanel` (Custom UI), `jira:workflowValidator`, `jira:adminPage`, `jira:globalPage` (`Quality Control Dashboard`), `rovo:agent`, `rovo:mcp`, and 5 read-only `action`s.
- **Storage & Privacy:** All inspection records and defect photos live in Atlassian Forge Key-Value Store (KVS) with zero app-initiated external egress. If an organization admin opts in to external Atlassian MCP access, read-only inspection summaries (never raw photo bytes or secrets) may be returned to that authorized user's connected MCP client under Atlassian's MCP controls. See [PRIVACY.md](PRIVACY.md).
- **Permissions:** `storage:app`, `read:jira-work`, `write:jira-work` (fix tickets), `manage:jira-configuration` (only to add the gate from the setup page), `read:graph:issue:jira`, and `read:graph:user:atlassian` (Teamwork Graph Impact Explorer). Jira and Teamwork Graph calls run as the current user (`api.asUser()`).
- **Logic** lives in plain, tested JavaScript (`src/core/`). The AQL table, sampling, verdict, seals, dashboard analytics, MCP reports, and impact graph all have unit tests (`npm test`).

## Install and try it

See [SETUP.md](SETUP.md). In short: install the app, open **Jira settings → Apps → Final Inspection**, pick a project, block its "Done" transition, and press **Add example shipments**.

## Develop

```
npm install
npm test
npm run build        # builds the panel, setup page, and Quality Control Dashboard
forge deploy
forge install
```

`node dev-preview.js` runs the panel locally at http://localhost:4178 with mocked Jira and storage.

## Limits

- The block applies to the transitions you choose. The setup page warns if another transition still reaches a finished status.
- Every ticket in a protected workflow needs an inspection, except the fix tickets the app creates. Use a separate issue type or workflow for non-shipment work.
- The seal detects changed records; it is a change check, not a digital signature.
- The table follows ISO 2859-1 single sampling, normal inspection, general levels I–III. Tightened/reduced switching is not automated.
- Photos are stored as compressed JPEGs (up to about 170 KB each).
- Rovo and Atlassian MCP require a site with Rovo enabled and org-admin MCP opt-in for external clients.
- Teamwork Graph enrichment requires `read:graph:issue:jira` and `read:graph:user:atlassian` consent (`forge install --upgrade`); otherwise the Impact Explorer falls back cleanly to authorized Jira relationships.
