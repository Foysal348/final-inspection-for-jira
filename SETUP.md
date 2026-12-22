# Setup guide

Takes about 3 minutes. You need to be a Jira admin for step 2.

## 1. Install

Open the install link from the Devpost page, pick your Jira site and approve the permissions.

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

## 4. Ask Rovo

On a site with Rovo, open Rovo chat and pick **Final Inspection Analyst**. Try:
- "Why is this shipment blocked?" (while viewing a ticket)
- "Which shipments are currently blocked?"
- "Which defects keep coming back?"
- "Which supplier fails inspection most often?"

## Notes

- Only people who can edit the ticket can record an inspection. Only Jira admins can add example shipments.
- Every ticket in a protected workflow needs an inspection (fix tickets excepted). Keep other work in a different issue type or workflow.
- Fix tickets are allowed through the gate, so fixing work is never blocked.
- To stop blocking, press **Remove block** on the setup page before uninstalling the app.
