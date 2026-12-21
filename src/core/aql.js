// Single sampling plans for normal inspection (ISO 2859-1 / ANSI Z1.4 structure).
// The master table is diagonal: each acceptance number depends only on
// (code letter position + AQL position), so it is stored as one sequence.

export const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'J', 'K', 'L', 'M', 'N', 'P', 'Q', 'R'];
export const SAMPLE_SIZES = [2, 3, 5, 8, 13, 20, 32, 50, 80, 125, 200, 315, 500, 800, 1250, 2000];
export const AQLS = [0.065, 0.1, 0.15, 0.25, 0.4, 0.65, 1.0, 1.5, 2.5, 4.0, 6.5];

// [largest lot size, level I, level II, level III]
const LOT_ROWS = [
  [8, 'A', 'A', 'B'],
  [15, 'A', 'B', 'C'],
  [25, 'B', 'C', 'D'],
  [50, 'C', 'D', 'E'],
  [90, 'C', 'E', 'F'],
  [150, 'D', 'F', 'G'],
  [280, 'E', 'G', 'H'],
  [500, 'F', 'H', 'J'],
  [1200, 'G', 'J', 'K'],
  [3200, 'H', 'K', 'L'],
  [10000, 'J', 'L', 'M'],
  [35000, 'K', 'M', 'N'],
  [150000, 'L', 'N', 'P'],
  [500000, 'M', 'P', 'Q'],
  [Infinity, 'N', 'Q', 'R'],
];
const LEVELS = { I: 1, II: 2, III: 3 };

const UP = 'up';
const DOWN = 'down';
const DIAGONAL = [0, UP, DOWN, 1, 2, 3, 5, 7, 10, 14, 21];
const LAST = DIAGONAL.length - 1;

export function codeLetter(lotSize, level = 'II') {
  if (!Number.isInteger(lotSize) || lotSize < 2) throw new RangeError('Lot size must be a whole number of 2 or more');
  if (!Object.hasOwn(LEVELS, level)) throw new RangeError(`Unknown inspection level: ${level}`);
  return LOT_ROWS.find(([max]) => lotSize <= max)[LEVELS[level]];
}

function aqlIndex(aql) {
  const i = AQLS.indexOf(aql);
  if (i < 0) throw new RangeError(`Unsupported AQL: ${aql}`);
  return i;
}

function cell(letterIdx, aqlIdx) {
  const d = letterIdx + aqlIdx - 10;
  if (d < 0) return DOWN;
  if (d > LAST) return UP;
  return DIAGONAL[d];
}

// Follows the table's arrows to the first plan that has an acceptance number.
export function singlePlan(letter, aql) {
  let i = LETTERS.indexOf(letter);
  if (i < 0) throw new RangeError(`Unknown code letter: ${letter}`);
  const a = aqlIndex(aql);
  let value = cell(i, a);
  while (typeof value !== 'number') {
    i += value === UP ? -1 : 1;
    value = cell(i, a);
  }
  return { letter: LETTERS[i], sampleSize: SAMPLE_SIZES[i], accept: value, reject: value + 1 };
}

// One sample is drawn for all defect classes. When the arrows give the classes
// different sample sizes, the largest is used for every class.
export function inspectionPlan({ lotSize, level = 'II', majorAql = 2.5, minorAql = 4.0 }) {
  const startLetter = codeLetter(lotSize, level);
  const aqls = { major: majorAql, minor: minorAql };
  let i = Math.max(...Object.values(aqls).map((a) => LETTERS.indexOf(singlePlan(startLetter, a).letter)));

  const acceptAt = (idx, aql) => {
    const d = idx + aqlIndex(aql) - 10;
    if (d > LAST) return DIAGONAL[LAST]; // stricter than the table, never looser
    const value = cell(idx, aqlIndex(aql));
    if (value === UP) return 0; // ISO 2859-1 UP arrow at d=1 points to Ac=0
    return typeof value === 'number' ? value : null;
  };
  while (Object.values(aqls).some((a) => acceptAt(i, a) === null)) i += 1;

  const tableSize = SAMPLE_SIZES[i];
  const limits = { critical: { aql: 0, accept: 0, reject: 1 } };
  for (const [name, aql] of Object.entries(aqls)) {
    const accept = acceptAt(i, aql);
    limits[name] = { aql, accept, reject: accept + 1 };
  }
  return {
    lotSize,
    level,
    startLetter,
    letter: LETTERS[i],
    sampleSize: Math.min(tableSize, lotSize),
    fullInspection: tableSize >= lotSize,
    limits,
  };
}
