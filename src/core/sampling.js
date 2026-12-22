import { createHash } from 'node:crypto';

// Deterministic random numbers from a stored seed: anyone can replay the draw
// later and confirm that the cartons were not hand-picked.
function* randomStream(seed) {
  for (let counter = 0; ; counter += 1) {
    const digest = createHash('sha256').update(`${seed}:${counter}`).digest();
    for (let offset = 0; offset < 32; offset += 4) yield digest.readUInt32BE(offset);
  }
}

function below(stream, n) {
  const limit = Math.floor(2 ** 32 / n) * n;
  for (;;) {
    const { value } = stream.next();
    if (value < limit) return value % n;
  }
}

// cartons: [{ id, pieces }]. Opens about the square root of the carton count
// (more if needed to reach the sample size) and spreads the sample evenly.
export function drawCartons({ cartons, sampleSize, seed }) {
  if (!seed) throw new Error('A seed is required');
  if (!Number.isInteger(sampleSize) || sampleSize < 1) throw new RangeError('Sample size must be a whole number of 1 or more');
  if (new Set(cartons.map((c) => c.id)).size !== cartons.length) throw new RangeError('Carton ids must be unique');
  if (cartons.some((c) => !Number.isInteger(c.pieces) || c.pieces < 1)) throw new RangeError('Each carton needs at least 1 piece');
  const total = cartons.reduce((sum, c) => sum + c.pieces, 0);
  if (total < sampleSize) throw new RangeError('The cartons hold fewer pieces than the sample needs');

  const stream = randomStream(seed);
  const shuffled = [...cartons];
  for (let i = shuffled.length - 1; i > 0; i -= 1) {
    const j = below(stream, i + 1);
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }

  let open = Math.min(Math.ceil(Math.sqrt(cartons.length)), sampleSize);
  const capacity = (n) => shuffled.slice(0, n).reduce((sum, c) => sum + c.pieces, 0);
  while (capacity(open) < sampleSize) open += 1;

  const picked = shuffled.slice(0, open).map((c) => ({ id: c.id, pieces: c.pieces, take: 0 }));
  let left = sampleSize;
  while (left > 0) {
    for (const carton of picked) {
      if (left > 0 && carton.take < carton.pieces) {
        carton.take += 1;
        left -= 1;
      }
    }
  }
  return picked.map(({ id, take }) => ({ id, take }));
}
