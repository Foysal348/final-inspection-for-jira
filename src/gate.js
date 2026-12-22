import { gateDecision } from './core/inspection.js';
import { loadState, isFixTicket } from './store.js';

function normalizeIssueId(issue) {
  if (!issue || typeof issue !== 'object') return null;
  const raw = issue.id;
  if (typeof raw === 'number' && Number.isInteger(raw) && raw > 0) return String(raw);
  if (typeof raw === 'string' && raw.trim()) return raw.trim();
  return null;
}

export function createValidator({ readState = loadState, checkFixTicket = isFixTicket } = {}) {
  return async function validate(payload) {
    try {
      const issue = payload && typeof payload === 'object' ? payload.issue : null;
      const transition = payload && typeof payload === 'object' ? payload.transition : null;
      const issueId = normalizeIssueId(issue);
      if (!issueId) {
        // Per Forge jira:workflowValidator contract, transition.from is omitted only on the initial Create transition.
        const isCreateTransition = Boolean(transition && typeof transition === 'object' && transition.to && !transition.from);
        if (isCreateTransition) return { result: true };
        return {
          result: false,
          errorMessage: 'The shipment ticket could not be identified, so the shipment stays blocked. Refresh Jira and try again.',
        };
      }
      const state = await readState(issueId);
      const { allow, reason } = gateDecision(state);
      // A fix ticket passes only while it has no inspection of its own.
      if (!allow && Array.isArray(state?.rounds) && state.rounds.length === 0 && await checkFixTicket(issueId)) {
        return { result: true };
      }
      return allow ? { result: true } : { result: false, errorMessage: reason };
    } catch (e) {
      console.error('gate failed', e);
      return { result: false, errorMessage: 'The final inspection could not be read, so the shipment stays blocked. Try again in a minute.' };
    }
  };
}

export const validate = createValidator();
