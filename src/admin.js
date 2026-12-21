import resolverPackage from '@forge/resolver';
import { route } from '@forge/api';
import { createHash, randomUUID } from 'node:crypto';
import { jira } from './jira.js';
import { DEMO, buildDemo } from './core/demo.js';
import { savePhotoWithState, saveState } from './store.js';

const Resolver = resolverPackage.default ?? resolverPackage;
const resolver = new Resolver();
const GATE = '/static/shipment-gate';
const isGate = (rule) => rule.parameters?.key?.endsWith(GATE);

// All calls run as the signed-in user: Jira itself refuses anyone who is not an admin.
function answer(name, work) {
  resolver.define(name, async (request) => {
    try { return await work(request.payload ?? {}, request.context); } catch (e) {
      console.error(name, e);
      return { error: / 40[13]:/.test(e.message) ? 'Jira says you need to be an admin to do this.' : 'Jira did not accept that. Try again, or add the rule by hand in the workflow editor.' };
    }
  });
}

async function workflowsOf(projectId) {
  const { issueTypes } = await jira(route`/rest/api/3/project/${projectId}`);
  const types = issueTypes.filter((t) => !t.subtask);
  const found = await jira(route`/rest/api/3/workflows`, { projectAndIssueTypes: types.map((t) => ({ projectId: String(projectId), issueTypeId: t.id })) });
  return { ...found, issueTypeId: types[0].id };
}

answer('spaces', async ({ query = '' }) => {
  const { values } = await jira(route`/rest/api/3/project/search?maxResults=50&orderBy=name&query=${String(query).slice(0, 80)}`);
  return { spaces: values.map(({ id, key, name }) => ({ id, key, name })) };
});

answer('transitions', async ({ projectId }) => {
  const { workflows, statuses } = await workflowsOf(projectId);
  const status = new Map(statuses.map((s) => [s.statusReference, s]));
  return { workflows: workflows.map((w) => ({
    id: w.id, name: w.name, editable: w.isEditable !== false,
    transitions: w.transitions.filter((t) => t.type !== 'INITIAL').map((t) => {
      const to = status.get(t.toStatusReference);
      return { id: t.id, name: t.name, to: to?.name, final: to?.statusCategory === 'DONE', on: (t.validators ?? []).some(isGate) };
    }),
  })) };
});

answer('protect', async ({ projectId, workflowId, transitionId, on }, context) => {
  const { workflows, statuses, issueTypeId } = await workflowsOf(projectId);
  const w = workflows.find((x) => x.id === workflowId);
  const t = w?.transitions.find((x) => x.id === transitionId);
  if (!t) return { error: 'That step no longer exists. Choose the space again.' };
  t.validators = (t.validators ?? []).filter((v) => !isGate(v));
  if (on) {
    const { forgeRules } = await jira(route`/rest/api/3/workflows/capabilities?projectId=${projectId}&issueTypeId=${issueTypeId}`);
    const rules = forgeRules.filter((r) => r.id.endsWith(GATE));
    const rule = rules.find((r) => context.environmentId && r.id.includes(context.environmentId)) ?? rules[0];
    if (!rule) return { error: 'Jira does not offer the inspection rule for this space yet. Wait a minute and try again.' };
    t.validators.push({ ruleKey: rule.ruleKey, parameters: { key: rule.id, config: '{}', id: randomUUID(), disabled: 'false' } });
  }
  const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));
  const payload = {
    statuses: statuses.map((s) => pick(s, ['id', 'statusReference', 'name', 'statusCategory', 'description'])),
    workflows: [{
      ...pick(w, ['id', 'version', 'description', 'startPointLayout', 'loopedTransitionContainerLayout', 'transitions']),
      statuses: w.statuses.map((s) => pick(s, ['statusReference', 'layout', 'properties'])),
    }],
  };
  const { errors = [] } = await jira(route`/rest/api/3/workflows/update/validation`, { payload, validationOptions: { levels: ['ERROR'] } });
  if (errors.length) { console.error('workflow validation', JSON.stringify(errors).slice(0, 1000)); return { error: `Jira would not save the workflow: ${errors[0].message}` }; }
  await jira(route`/rest/api/3/workflows/update`, payload);
  return { ok: true };
});

answer('demoList', () => ({ demos: DEMO.map((d) => ({ summary: d.summary, photo: !!d.photo })) }));

// Example shipments carry ready-made results, so only Jira admins may create them.
async function isAdmin() {
  const { permissions } = await jira(route`/rest/api/3/mypermissions?permissions=ADMINISTER`);
  return permissions?.ADMINISTER?.havePermission === true;
}

answer('demo', async ({ projectId, index, base64 }, context) => {
  if (!(await isAdmin())) return { error: 'Jira says you need to be an admin to do this.' };
  const demo = DEMO[index];
  if (!demo) return { error: 'That example does not exist.' };
  if (demo.photo && !(typeof base64 === 'string' && base64.startsWith('/9j/') && base64.length <= 235_000)) return { error: 'The example photo could not be made.' };
  const { issueTypes } = await jira(route`/rest/api/3/project/${projectId}`);
  const type = issueTypes.find((t) => t.name === 'Task') ?? issueTypes.find((t) => !t.subtask);
  const issue = await jira(route`/rest/api/3/issue`, { fields: { project: { id: String(projectId) }, issuetype: { id: type.id }, summary: demo.summary } });
  const photo = demo.photo && { id: randomUUID(), sha256: createHash('sha256').update(Buffer.from(base64, 'base64')).digest('hex'), dhash: null };
  const state = buildDemo(demo, { photo, by: context.accountId, now: Date.now(), newId: randomUUID });
  if (photo) await savePhotoWithState(issue.id, state, photo.id, photo.sha256, base64);
  else if (demo.rounds.length) await saveState(issue.id, state);
  return { key: issue.key };
});

export const handler = resolver.getDefinitions();
