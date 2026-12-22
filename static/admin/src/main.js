import { invoke, router, view } from '@forge/bridge';
import { h } from '../../shared/dom.js';
import { prepare, samplePhoto } from '../../shared/photo.js';

const app = document.getElementById('app');
const ui = { spaces: null, projectId: '', workflows: null, busy: '', error: '', made: [], query: '', demoStep: -1, lastMadeKey: null };

async function ask(name, payload) {
  const answer = await invoke(name, payload);
  if (answer.error) throw Object.assign(new Error(answer.error), { shown: true });
  return answer;
}
async function run(label, work) {
  if (ui.busy) return;
  ui.busy = label; ui.error = ''; render();
  try { await work(); } catch (e) { console.error(e); ui.error = e.shown ? e.message : 'That did not go through. Check your connection and try again.'; }
  ui.busy = ''; ui.demoStep = -1; render();
}
async function loadSpaces() {
  ui.spaces = (await ask('spaces', { query: ui.query ?? '' })).spaces;
  if (ui.spaces.length === 1) {
    if (ui.projectId !== ui.spaces[0].id) ui.made = [];
    ui.projectId = ui.spaces[0].id;
    await loadSteps();
  } else if (!ui.spaces.some((s) => s.id === ui.projectId)) {
    ui.projectId = '';
    ui.workflows = null;
    ui.made = [];
  }
}
const loadSteps = async () => { ui.workflows = null; ui.workflows = (await ask('transitions', { projectId: ui.projectId })).workflows; };
const button = (label, onclick, props = {}) => h('button', { type: 'button', onclick, ...props, disabled: !!ui.busy || !!props.disabled }, label);

function stepCard(num, titleText, done, active, ...body) {
  const cls = `wizard-step ${done ? 'is-done' : active ? 'is-active' : ''}`;
  return h('section', { class: cls },
    h('div', { class: 'step-head' }, h('span', { class: 'step-badge' }, done ? '✓' : String(num)), h('h2', {}, titleText)),
    ...body);
}

function spacePicker() {
  const search = (e) => { e.preventDefault(); ui.query = (ui.query ?? '').trim(); run('Searching spaces…', loadSpaces); };
  const done = !!ui.projectId;
  return stepCard(1, 'Choose the space that holds your shipments', done, !done,
    h('form', { class: 'row', onsubmit: search },
      h('label', { style: 'flex: 1; min-width: 200px;' }, 'Find a space by name or key',
        h('input', { type: 'search', disabled: !!ui.busy, value: ui.query ?? '', placeholder: 'Shipments, SHIP…', oninput: (e) => { ui.query = e.target.value; } })),
      h('button', { type: 'submit', disabled: !!ui.busy, style: 'align-self: end;' }, 'Search')),
    ui.spaces.length === 0 && ui.query && h('p', { class: 'muted small' }, `No spaces matched “${ui.query}”. Clear the search to see all spaces.`),
    ui.spaces.length > 0 && h('label', {}, 'Space', h('select', { disabled: !!ui.busy, onchange: (e) => { ui.projectId = e.target.value; ui.made = []; run('Reading the workflow…', loadSteps); } },
      h('option', { value: '', selected: !ui.projectId, disabled: true }, 'Choose a space'),
      ui.spaces.map((s) => h('option', { value: s.id, selected: s.id === ui.projectId }, `${s.name} (${s.key})`)))));
}

function steps() {
  if (!ui.workflows) {
    return ui.projectId && !ui.busy
      ? stepCard(2, 'Choose which step needs a passed inspection', false, true, h('div', {}, button('Retry reading workflow', () => run('Reading the workflow…', loadSteps))))
      : null;
  }
  const hasGate = ui.workflows.some((w) => w.transitions.some((t) => t.on));
  if (!ui.workflows.length) return stepCard(2, 'Choose which step needs a passed inspection', false, true, h('p', { class: 'notice' }, 'No editable workflows were found for this space.'));
  return stepCard(2, 'Choose which step needs a passed inspection', hasGate, !hasGate,
    h('p', { class: 'muted' }, 'Pick the step that means the goods leave, such as “Shipped” or “Done”. Jira will refuse it until the shipment passes.'),
    ui.workflows.map((w) => h('div', { class: 'stack' }, h('h3', {}, w.name),
      !w.editable && h('p', { class: 'muted small' }, 'This workflow is read-only and cannot be edited here.'),
      h('ul', { class: 'list' }, [...w.transitions].sort((a, b) => b.final - a.final).map((t) => h('li', {},
        h('div', {},
          h('div', { class: 'row' }, h('strong', {}, t.name), h('span', { class: `pill ${t.on ? 'good' : ''}` }, h('span', { class: 'pill-dot' }), t.on ? 'Protected' : 'Unprotected')),
          h('div', { class: 'muted small' }, t.on ? 'Blocked until the inspection passes' : `Moves the ticket to ${t.to}`)),
        button(t.on ? 'Remove block' : 'Block until passed', () => run(t.on ? 'Removing the block…' : 'Adding the block…', async () => {
          await ask('protect', { projectId: ui.projectId, workflowId: w.id, transitionId: t.id, on: !t.on }); await loadSteps();
        }), { class: t.on || !t.final ? '' : 'primary', disabled: !w.editable })))))),
    unblocked().length > 0 && hasGate && h('p', { class: 'notice' },
      `These steps still reach a finished status without an inspection: ${unblocked().join(', ')}. Block them too, or remove them from the workflow.`),
    h('p', { class: 'muted small' }, 'Other spaces that share this workflow get the same block.'));
}
const unblocked = () => ui.workflows.flatMap((w) => w.transitions.filter((t) => t.final && !t.on).map((t) => `${t.name} (${w.name})`));

function demo() {
  if (!ui.workflows) return null;
  const hasGate = ui.workflows.some((w) => w.transitions.some((t) => t.on));
  const done = ui.made.length >= 5;
  const make = () => run('Creating example shipments…', async () => {
    ui.made = [];
    const { demos } = await ask('demoList');
    for (let index = 0; index < demos.length; index += 1) {
      ui.demoStep = index;
      ui.busy = `Creating example ${index + 1} of ${demos.length}…`; render();
      let base64;
      if (demos[index].photo) {
        const prepared = await prepare(await samplePhoto());
        base64 = prepared.base64;
        prepared.bitmap?.close?.();
      }
      const { key } = await ask('demo', { projectId: ui.projectId, index, base64 });
      ui.lastMadeKey = key;
      ui.made.push({ key, summary: demos[index].summary }); render();
    }
  });
  return stepCard(3, 'Try it with example shipments', done, hasGate && !done,
    h('p', { class: 'muted' }, 'Adds five tickets to the chosen space: one failed (with a fix ticket), two passed, one half checked and one for you to inspect. Delete them whenever you like.'),
    h('div', {}, button(ui.busy.startsWith('Creating') ? ui.busy : 'Add example shipments', make, { class: ui.made.length ? '' : 'primary' })),
    (ui.demoStep >= 0 || ui.made.length > 0) && h('div', { class: 'demo-segments', 'aria-label': `Created ${ui.made.length} of 5 examples` },
      Array.from({ length: 5 }, (_, i) => h('span', { class: `demo-seg ${i < ui.made.length ? 'done' : i === ui.demoStep ? 'active' : ''}` }))),
    ui.made.length > 0 && h('ul', { class: 'list' }, ui.made.map((m) => h('li', { class: m.key === ui.lastMadeKey ? 'row-new' : '' }, h('div', {}, m.summary), button(`${m.key} ↗`, () => router.open(`/browse/${m.key}`))))),
    ui.made.length > 0 && h('p', { class: 'muted small' }, 'On a ticket, click the Final Inspection app icon under the summary.'));
}

function render() {
  const selectedSpace = ui.spaces?.find((s) => s.id === ui.projectId);
  const protectedCount = (ui.workflows ?? []).reduce((sum, w) => sum + w.transitions.filter((t) => t.on).length, 0);
  app.replaceChildren(...[
    ui.busy && h('div', { class: 'busy-wrap' }, h('div', { class: 'busy-bar' }), h('p', { class: 'muted small', role: 'status' }, ui.busy)),
    ui.error && h('p', { class: 'notice', role: 'alert' }, ui.error),
    selectedSpace && h('div', { class: 'row between filter-bar small' },
      h('span', {}, h('strong', {}, `${selectedSpace.name} (${selectedSpace.key})`)),
      h('span', { class: `pill ${protectedCount > 0 ? 'good' : ''}` }, h('span', { class: 'pill-dot' }), protectedCount > 0 ? `${protectedCount} transition${protectedCount === 1 ? '' : 's'} protected` : 'Not protected yet')),
    ui.spaces
      ? (ui.spaces.length || ui.query
        ? h('div', { class: 'wizard-rail' }, spacePicker(), steps(), demo())
        : h('p', { class: 'notice' }, 'Create a Jira space for your shipments first, then come back here.'))
      : !ui.busy && h('div', {}, button('Try again', () => run('Loading setup…', loadSpaces))),
  ].filter(Boolean));
  ui.lastMadeKey = null;
}

(async () => {
  try { await view.theme.enable(); } catch { /* the light colours in the stylesheet apply */ }
  await run('Loading setup…', loadSpaces);
})();
