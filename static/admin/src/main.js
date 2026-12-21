import { invoke, router, view } from '@forge/bridge';
import { h } from '../../shared/dom.js';
import { prepare, samplePhoto } from '../../shared/photo.js';

const app = document.getElementById('app');
const ui = { spaces: null, projectId: '', workflows: null, busy: '', error: '', made: [] };

async function ask(name, payload) {
  const answer = await invoke(name, payload);
  if (answer.error) throw Object.assign(new Error(answer.error), { shown: true });
  return answer;
}
async function run(label, work) {
  if (ui.busy) return;
  ui.busy = label; ui.error = ''; render();
  try { await work(); } catch (e) { console.error(e); ui.error = e.shown ? e.message : 'That did not go through. Check your connection and try again.'; }
  ui.busy = ''; render();
}
const loadSpaces = async () => { ui.spaces = (await ask('spaces', { query: ui.query ?? '' })).spaces; if (ui.spaces.length === 1) { ui.projectId = ui.spaces[0].id; await loadSteps(); } };
const loadSteps = async () => { ui.workflows = null; ui.workflows = (await ask('transitions', { projectId: ui.projectId })).workflows; };
const button = (label, onclick, props = {}) => h('button', { type: 'button', onclick, ...props, disabled: !!ui.busy }, label);

function spacePicker() {
  return h('section', { class: 'stack' }, h('h2', {}, '1. Choose the space that holds your shipments'),
    h('label', {}, 'Find a space by name or key', h('input', { type: 'search', value: ui.query ?? '', placeholder: 'Shipments, SHIP…',
      onchange: (e) => { ui.query = e.target.value.trim(); run('Searching…', loadSpaces); } })),
    h('label', {}, 'Space', h('select', { disabled: !!ui.busy, onchange: (e) => { ui.projectId = e.target.value; ui.made = []; run('Reading the workflow…', loadSteps); } },
      h('option', { value: '', selected: !ui.projectId, disabled: true }, 'Choose a space'),
      ui.spaces.map((s) => h('option', { value: s.id, selected: s.id === ui.projectId }, `${s.name} (${s.key})`)))));
}

function steps() {
  if (!ui.workflows) return null;
  return h('section', { class: 'stack' }, h('h2', {}, '2. Choose which step needs a passed inspection'),
    h('p', { class: 'muted' }, 'Pick the step that means the goods leave, such as “Shipped” or “Done”. Jira will refuse it until the shipment passes.'),
    ui.workflows.map((w) => h('div', { class: 'stack' }, h('h3', {}, w.name),
      h('ul', { class: 'list' }, [...w.transitions].sort((a, b) => b.final - a.final).map((t) => h('li', {},
        h('div', {}, t.name, h('div', { class: 'muted small' }, t.on ? 'Blocked until the inspection passes' : `Moves the ticket to ${t.to}`)),
        button(t.on ? 'Remove block' : 'Block until passed', () => run(t.on ? 'Removing the block…' : 'Adding the block…', async () => {
          await ask('protect', { projectId: ui.projectId, workflowId: w.id, transitionId: t.id, on: !t.on }); await loadSteps();
        }), { class: t.on || !t.final ? '' : 'primary' })))))),
    unblocked().length > 0 && ui.workflows.some((w) => w.transitions.some((t) => t.on)) && h('p', { class: 'notice' },
      `These steps still reach a finished status without an inspection: ${unblocked().join(', ')}. Block them too, or remove them from the workflow.`),
    h('p', { class: 'muted small' }, 'Other spaces that share this workflow get the same block.'));
}
const unblocked = () => ui.workflows.flatMap((w) => w.transitions.filter((t) => t.final && !t.on).map((t) => `${t.name} (${w.name})`));

function demo() {
  if (!ui.workflows) return null;
  const make = () => run('Creating example shipments…', async () => {
    ui.made = [];
    const { demos } = await ask('demoList');
    for (let index = 0; index < demos.length; index += 1) {
      const base64 = demos[index].photo ? (await prepare(await samplePhoto())).base64 : undefined;
      const { key } = await ask('demo', { projectId: ui.projectId, index, base64 });
      ui.made.push({ key, summary: demos[index].summary }); render();
    }
  });
  return h('section', { class: 'stack' }, h('h2', {}, '3. Try it with example shipments'),
    h('p', { class: 'muted' }, 'Adds five tickets to the chosen space: one failed, two passed, one half checked and one for you to inspect. Delete them whenever you like.'),
    h('div', {}, button('Add example shipments', make)),
    ui.made.length > 0 && h('ul', { class: 'list' }, ui.made.map((m) => h('li', {}, h('div', {}, m.summary), button(m.key, () => router.open(`/browse/${m.key}`))))),
    ui.made.length > 0 && h('p', { class: 'muted' }, 'On a ticket, click the apps icon beside the title and choose Final Inspection.'));
}

function render() {
  app.replaceChildren(...[
    ui.busy && h('p', { class: 'muted', role: 'status' }, ui.busy),
    ui.error && h('p', { class: 'notice', role: 'alert' }, ui.error),
    ui.spaces ? (ui.spaces.length || ui.query ? spacePicker() : h('p', { class: 'notice' }, 'Create a Jira space for your shipments first, then come back here.')) : !ui.busy && h('div', {}, button('Try again', () => run('Loading setup…', loadSpaces))),
    steps(), demo(),
  ].filter(Boolean));
}

(async () => {
  try { await view.theme.enable(); } catch { /* the light colours in the stylesheet apply */ }
  await run('Loading setup…', loadSpaces);
})();
