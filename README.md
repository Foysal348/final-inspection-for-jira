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
| **Rovo agent** | *Final Inspection Analyst* answers "Why is this shipment blocked?" and "Which supplier fails most often?" using numbers the app computed. It cannot change a result or release goods. |

Works for any goods: garments, ceramics, electronics, furniture. The demo data uses jackets, mugs, shirts and lamps.

## How it is built

- **Forge modules:** `jira:issuePanel` (Custom UI), `jira:workflowValidator`, `jira:adminPage`, `rovo:agent` with three `action`s.
- **Storage:** Forge Key-Value Store. Inspection data never leaves Atlassian; the app makes no external calls.
- **Permissions:** `storage:app`, `read:jira-work`, `write:jira-work` (fix tickets), `manage:jira-configuration` (only to add the gate from the setup page). Jira calls run as the current user, so people only see and change what Jira already lets them.
- **Logic** lives in plain, tested JavaScript (`src/core/`). The AQL table, sampling, verdict and seals have unit tests (`npm test`).

## Install and try it

See [SETUP.md](SETUP.md). In short: install the app, open **Jira settings → Apps → Final Inspection**, pick a project, block its "Done" transition, and press **Add example shipments**.

## Develop

```
npm install
npm test
npm run build        # builds the panel and setup page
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
- The Rovo agent needs a site with Rovo enabled.
