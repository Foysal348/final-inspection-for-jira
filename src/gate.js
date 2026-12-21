import { gateDecision } from './core/inspection.js';
import { loadState, isFixTicket } from './store.js';

export async function validate({ issue }) {
  try {
    if (!issue?.id) return { result: true };
    const state = await loadState(issue.id);
    const { allow, reason } = gateDecision(state);
    // A fix ticket passes only while it has no inspection of its own.
    if (!allow && state.rounds.length === 0 && await isFixTicket(issue.id)) return { result: true };
    return allow ? { result: true } : { result: false, errorMessage: reason };
  } catch (e) {
    console.error('gate failed', e);
    return { result: false, errorMessage: 'The final inspection could not be read, so the shipment stays blocked. Try again in a minute.' };
  }
}
