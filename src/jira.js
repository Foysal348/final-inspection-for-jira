import apiPackage, { route } from '@forge/api';

const api = apiPackage.default ?? apiPackage; // CommonJS package, see panel.js

export async function jira(path, body) {
  const response = await api.asUser().requestJira(path, body && {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`Jira answered ${response.status}: ${(await response.text()).slice(0, 300)}`);
  return response.json();
}

export async function canEdit(issueId) {
  const { permissions } = await jira(route`/rest/api/3/mypermissions?issueId=${issueId}&permissions=EDIT_ISSUES`);
  return permissions?.EDIT_ISSUES?.havePermission === true;
}

export async function issueSummary(issueId) {
  const { fields } = await jira(route`/rest/api/3/issue/${issueId}?fields=summary`);
  return fields?.summary ?? '';
}

const paragraph = (text) => ({ type: 'paragraph', content: [{ type: 'text', text }] });

// Creates the repair ticket under the shipment (or beside it when the space has no sub-tasks).
export async function createFixTicket(issueId, round) {
  const { key, fields } = await jira(route`/rest/api/3/issue/${issueId}?fields=project,issuetype,summary`);
  const { issueTypes = [] } = await jira(route`/rest/api/3/project/${fields.project.id}`);
  const isStandardType = (t) => !t.subtask && (t.hierarchyLevel ?? 0) === 0;
  const isStandard = isStandardType(fields.issuetype);
  const subtask = isStandard ? issueTypes.find((t) => t.subtask) : null;
  const type = subtask ?? issueTypes.find((t) => t.name === 'Task' && isStandardType(t)) ?? issueTypes.find(isStandardType) ?? issueTypes.find((t) => !t.subtask);
  if (!type) throw new Error('This space has no issue type available for a fix ticket.');
  const reason = round.broken.map((s) => `${round.counts[s]} ${s} (limit ${round.plan.limits[s].accept})`).join(', ');
  const defectItems = (round.defects ?? []).slice(0, 100).map((d) => ({ type: 'listItem', content: [paragraph(`Piece ${d.piece}: ${d.type} (${d.severity})`)] }));
  const created = await jira(route`/rest/api/3/issue`, {
    fields: {
      project: { id: fields.project.id },
      issuetype: { id: type.id },
      ...(subtask && { parent: { id: String(issueId) } }),
      summary: `Fix defects found in ${key}: ${fields.summary ?? ''}`.slice(0, 250),
      description: {
        type: 'doc', version: 1,
        content: [
          paragraph(`Final inspection ${round.no} of ${key} failed: ${reason}.`),
          ...(defectItems.length ? [{ type: 'bulletList', content: defectItems }] : []),
          paragraph('Fix the goods, then inspect the shipment again from its Final Inspection panel.'),
        ],
      },
    },
  });
  return { id: created.id, key: created.key };
}
