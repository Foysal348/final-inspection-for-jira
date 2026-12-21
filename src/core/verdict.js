export const SEVERITIES = ['critical', 'major', 'minor'];

// Counts defective pieces: a piece with several defects counts once,
// under its most serious defect.
export function countDefectivePieces(defects) {
  const worst = new Map();
  for (const { piece, severity } of defects) {
    const rank = SEVERITIES.indexOf(severity);
    if (rank < 0) throw new RangeError(`Unknown severity: ${severity}`);
    if (!worst.has(piece) || rank < worst.get(piece)) worst.set(piece, rank);
  }
  const counts = { critical: 0, major: 0, minor: 0 };
  for (const rank of worst.values()) counts[SEVERITIES[rank]] += 1;
  return counts;
}

// FAIL as soon as a limit is crossed. PASS only after the whole sample is checked.
export function judge({ plan, inspected, defects }) {
  if (!Number.isInteger(inspected) || inspected < 0) throw new RangeError('Inspected must be a whole number');
  for (const { piece } of defects) {
    if (!Number.isInteger(piece) || piece < 1 || piece > plan.sampleSize) throw new RangeError(`Defect on a piece outside the sample: ${piece}`);
  }
  const counts = countDefectivePieces(defects);
  const broken = SEVERITIES.filter((s) => counts[s] >= plan.limits[s].reject);
  const remaining = Math.max(0, plan.sampleSize - inspected);
  let result = 'IN_PROGRESS';
  if (broken.length) result = 'FAIL';
  else if (remaining === 0) result = 'PASS';
  return { result, counts, broken, remaining };
}
