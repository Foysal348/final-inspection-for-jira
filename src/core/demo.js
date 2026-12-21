// Example shipments for a first look. They go through the same rules as real ones.
import * as rules from './inspection.js';

const many = (n, type, severity, from) => Array.from({ length: n }, (_, i) => ({ type, severity, piece: from + i * 9 }));
export const DEMO = [
  { summary: 'Demo PO-2041: 3,000 denim jackets', supplier: 'Northwind Apparel', lotSize: 3000, cartonCount: 60, photo: true,
    rounds: [{ defects: [...many(6, 'Open seam', 'major', 4), ...many(2, 'Broken zip', 'major', 70), ...many(3, 'Loose thread', 'minor', 92)] }] },
  { summary: 'Demo PO-2042: 1,200 ceramic mugs', supplier: 'Blue Kiln Ceramics', lotSize: 1200, cartonCount: 50, rounds: [{ defects: [] }] },
  { summary: 'Demo PO-2043: 5,000 cotton shirts', supplier: 'Northwind Apparel', lotSize: 5000, cartonCount: 100, photo: true,
    rounds: [{ defects: [...many(9, 'Open seam', 'major', 3), ...many(3, 'Stain', 'major', 100)] }, { fixNote: 'Resewed all side seams and washed the stained shirts', defects: [] }] },
  { summary: 'Demo PO-2044: 800 desk lamps', supplier: 'Lumen Works', lotSize: 800, cartonCount: 40, rounds: [{ open: true, defects: [] }] },
  { summary: 'Demo PO-2045: 2,400 polo shirts (try this one yourself)', supplier: 'Northwind Apparel', rounds: [] },
];

export function buildDemo(demo, { photo, by, now, newId }) {
  const state = { ...rules.emptyState(), demo: true };
  const started = now - demo.rounds.length * 7_200_000;
  demo.rounds.forEach((round, i) => {
    const at = new Date(started + i * 7_200_000).toISOString();
    rules.startRound(state, { setup: demo, fixNote: round.fixNote, seed: newId(), by, at });
    if (round.defects.length) rules.addPhoto(state, { ...photo, by, at });
    round.defects.forEach((d, n) => rules.addDefect(state, { id: newId(), photoId: photo.id, x: 0.34 + (n % 4) * 0.1, y: 0.42 + Math.floor(n / 4) * 0.13, ...d, by, at }));
    const { cartons } = rules.lastRound(state);
    cartons.slice(0, round.open ? 3 : cartons.length).forEach((c) => rules.setCartonDone(state, { cartonId: c.id, done: true }));
    if (!round.open) rules.closeRound(state, { by, at: new Date(started + i * 7_200_000 + 5_400_000).toISOString() });
  });
  return state;
}
