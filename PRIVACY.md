# Privacy Policy — Final Inspection for Jira

**Last updated:** December 22, 2026

Final Inspection for Jira is an Atlassian Forge application (**Runs on Atlassian** eligible).

## Data Storage & Processing
- **Zero external servers:** All inspection records, AQL plans, defect annotations, and compressed defect photos are stored exclusively inside your Atlassian cloud instance using **Atlassian Forge Key-Value Store (KVS)**.
- **No external egress:** The app makes no HTTP requests to third-party servers and does not transmit, sell, or share any Jira or user data outside Atlassian.
- **User identifiers:** Atlassian `accountId` values are recorded alongside inspection actions (started, closed, defect added/removed, confirmed quantity mismatch) solely for in-Jira quality audit trails. No email addresses, passwords, or external personal profiles are collected.

## Permissions
The app operates strictly under the signed-in Jira user's permissions (`api.asUser()`), so users and the Rovo agent can only view or modify shipments they already have permission to access in Jira.

## Data Retention & Removal
Inspection records remain in Atlassian Forge KVS for the lifetime of the app installation. Uninstalling the app removes access to its stored data according to Atlassian Forge's data retention lifecycle.

## Contact
For privacy or support questions, open an issue at: https://github.com/Foysal348/final-inspection-for-jira/issues
