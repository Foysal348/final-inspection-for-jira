import { createHash } from 'node:crypto';

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map((v) => canonical(v === undefined ? null : v)).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

// Each sealed report includes the previous seal, so a re-inspection
// cannot quietly replace the failed one before it.
export function seal(report, previousSeal = '') {
  return createHash('sha256').update(`${previousSeal}\n${canonical(report)}`).digest('hex');
}

// chain: [{ report, seal }], oldest first. Returns the index of the first
// altered report, or -1 when every seal matches.
export function firstBrokenSeal(chain) {
  let previous = '';
  for (let i = 0; i < chain.length; i += 1) {
    if (seal(chain[i].report, previous) !== chain[i].seal) return i;
    previous = chain[i].seal;
  }
  return -1;
}

function bitsApart(a, b) {
  let x = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let count = 0;
  for (; x; x >>= 1n) count += Number(x & 1n);
  return count;
}

const HEX = /^[0-9a-f]+$/i;

// photos: [{ id, sha256, dhash }], dhash = 64-bit image fingerprint in hex.
// "same" is certain (identical file). "similar" only asks a person to look:
// two honest photos of one style can also look alike.
export function findReusedPhotos(photo, earlier, maxBits = 4) {
  const hits = [];
  for (const old of earlier) {
    if (old.id === photo.id) continue;
    if (photo.sha256 && old.sha256 && old.sha256 === photo.sha256) hits.push({ id: old.id, match: 'same' });
    else if (
      typeof photo.dhash === 'string' && typeof old.dhash === 'string'
      && HEX.test(photo.dhash) && HEX.test(old.dhash)
      && bitsApart(photo.dhash, old.dhash) <= maxBits
    ) {
      hits.push({ id: old.id, match: 'similar' });
    }
  }
  return hits;
}
