# Setup guide

Takes about 3 minutes. You need to be a Jira admin for step 2, and an Atlassian organization admin if you want to opt in to external Atlassian MCP clients (step 6).

## 1. Install

Open the install link from the Devpost page, pick your Jira site and approve the permissions (`storage:app`, `read:jira-work`, `write:jira-work`, `manage:jira-configuration`, `read:graph:issue:jira`, and `read:graph:user:atlassian`).

If you are upgrading an existing installation after adding MCP or Teamwork Graph scopes, run:

```
forge install --upgrade
```

## 2. Protect a project

1. In Jira, go to **Settings (gear) → Apps → Final Inspection** (left menu).
2. **Step 1:** choose the space (project) that holds your shipments. Type in the search box if you have many.
3. **Step 2:** you see that space's workflow steps. Press **Block until passed** on the step that means "shipped" (usually **Done**).
   That step now needs a passed final inspection. Press **Remove block** to undo it at any time.
   If another step also reaches a finished status, the page warns you; block it too.
4. **Step 3 (optional):** press **Add example shipments**. Five tickets are created:

| Example | State | What to try |
|---|---|---|
| Jackets, Northwind Apparel | FAIL, 8 major (limit 7) | Try to move it to Done; read the reason |
| Mugs, Blue Kiln | PASS | Moves to Done |
| Shirts, Northwind Apparel | FAIL, fixed, then PASS | See the history and fix note |
| Lamps, Lumen Works | Inspection half done | Blocked: "36 of 80 pieces checked" |
| Polo shirts | Not inspected | Start an inspection yourself |

## 3. Inspect a shipment

1. Open a shipment ticket and click the **Final Inspection** app icon under the summary.
2. Enter supplier, lot size, number of cartons and AQL limits, then **Start inspection**. The app shows the sample size and which cartons to open.
3. For each carton, check the pieces. For a defect, add a photo, click where the defect is, pick its type and severity.
4. Mark cartons done and press **Close as passed** (or **Close as failed**).
5. On FAIL a fix ticket is created. After fixing, write what was fixed and press **Inspect again with new cartons**.

## 4. Open the Quality Control Dashboard & Teamwork Graph Impact Explorer

1. In Jira's top navigation, open **Apps → Quality Control Dashboard**.
2. Filter across projects, suppliers, and date ranges (`7d`, `30d`, `90d`, custom, or `all`) to inspect KPIs, supplier risk scorecards, defect Pareto, photo evidence, and integrity alerts.
3. Open the **Shipment Impact Explorer** to visualize relationships between suppliers, Jira projects, shipments, corrective fix tickets, and real assignees:
   - When Teamwork Graph scopes (`read:graph:issue:jira`, `read:graph:user:atlassian`) are active on the site, the explorer enriches work items and assignees directly from Atlassian Teamwork Graph (`source: teamwork-graph`).
   - If Teamwork Graph scopes are not yet enabled on the site, the explorer transparently falls back to authorized Jira relationships (`source: jira-authorized-fallback`) with an inline status banner.

## 5. Ask Rovo

On a site with Rovo, open Rovo chat and pick **Final Inspection Analyst**. Try:
- "Why is this shipment blocked?" (while viewing a ticket)
- "Which shipments are currently blocked?"
- "Which defects keep coming back?"
- "Give me a supplier quality report for Northwind Apparel over the last 30 days."
- "Is SHIP-1 ready to ship?"

## 6. Connect External AI Clients via Atlassian MCP (Org Admin Opt-In)

Final Inspection registers a read-only Atlassian MCP server (`rovo:mcp`, tag `finalqc`) exposing 5 `GET` tools:
`get-shipment-inspection`, `list-blocked-shipments`, `find-defect-patterns`, `get-supplier-quality-report`, and `get-shipment-readiness`.

1. **Org admin opt-in:** In **Atlassian Administration** (`admin.atlassian.com`), enable Atlassian Remote MCP Server access and allow third-party Forge MCP tools for **Final Inspection** (`finalqc`) on your Jira site.
2. **Client connection:** Connect your MCP-compatible client (e.g., Claude Desktop, Cursor, VS Code, or another agent) to Atlassian's Remote MCP Server (`https://mcp.atlassian.com/v1/mcp`) and complete the OAuth sign-in with your Jira account.
3. **Optional agent skill:** Load [skills/final-inspection/SKILL.md](skills/final-inspection/SKILL.md) into your AI client for structured ISO 2859-1 triage, supplier comparison, and prompt-injection hygiene instructions.

All MCP calls run as the signed-in user (`api.asUser()`), return structured JSON summaries only (no raw photo bytes), and cannot modify or release shipments.

## Notes

- Only people who can edit the ticket can record an inspection. Only Jira admins can add example shipments.
- Every ticket in a protected workflow needs an inspection (fix tickets excepted). Keep other work in a different issue type or workflow.
- Fix tickets are allowed through the gate, so fixing work is never blocked.
- To stop blocking, press **Remove block** on the setup page before uninstalling the app.
