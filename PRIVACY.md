# Privacy Policy — Final Inspection for Jira

**Last updated:** December 22, 2026

Final Inspection for Jira is an Atlassian Forge application (**Runs on Atlassian** eligible).

## Data Storage & Processing
- **Atlassian-hosted storage only:** All inspection records, AQL plans, defect annotations, and compressed defect photos are stored exclusively inside your Atlassian cloud instance using **Atlassian Forge Key-Value Store (KVS)**.
- **Zero app-initiated external egress:** The app makes no outbound HTTP requests to third-party servers, has no external backend or database, and does not transmit, sell, or share Jira or user data to any external vendor.
- **Optional external MCP access (org-admin opt-in):** Final Inspection registers a read-only Atlassian MCP server (`rovo:mcp`). If an Atlassian organization administrator explicitly opts in to enabling external Atlassian MCP access for an authorized user, read-only inspection summaries (shipment status, AQL counts vs limits, defect types, supplier scorecards, and visible fix ticket keys — **never** raw defect photo bytes, credentials, or secrets) may be returned to that user's connected MCP client under Atlassian's MCP authentication and authorization controls.
- **User identifiers:** Atlassian `accountId` values are recorded alongside inspection actions (started, closed, defect added/removed, confirmed quantity mismatch) solely for in-Jira quality audit trails. When Teamwork Graph enrichment is enabled, assignee display names and `accountId` values are read transiently to render the Shipment Impact Explorer and are not copied to external systems. No email addresses, passwords, or external personal profiles are collected.

## Permissions
The app operates strictly under the signed-in Jira user's permissions (`api.asUser()`):
- Jira REST API calls (`read:jira-work`, `write:jira-work`, `manage:jira-configuration`) only access or modify issues the signed-in user is already permitted to access in Jira.
- Teamwork Graph queries (`read:graph:issue:jira`, `read:graph:user:atlassian`) execute via `api.asUser().requestTeamworkGraph(...)` and respect Atlassian's graph permissions.
- Rovo and MCP tools are strictly read-only (`actionVerb: GET`) and filter both shipments and linked corrective-action fix tickets against the requesting user's Jira issue visibility.

## Data Retention & Removal
Inspection records remain in Atlassian Forge KVS for the lifetime of the app installation. Uninstalling the app removes access to its stored data according to Atlassian Forge's data retention lifecycle.

## Contact
For privacy or support questions, open an issue at: https://github.com/Foysal348/final-inspection-for-jira/issues
