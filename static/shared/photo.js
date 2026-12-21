const MAX_SIDE = 1000;
const MAX_CHARS = 230_000;

function canvasOf(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
export function paint(canvas, bitmap) { canvas.width = bitmap.width; canvas.height = bitmap.height; canvas.getContext('2d').drawImage(bitmap, 0, 0); }

// Shrinks the photo until it fits in one stored value, and takes a fingerprint of how it looks.
const QUALITIES = [0.82, 0.7, 0.58, 0.46, 0.34, 0.22, 0.12];
export async function prepare(source) {
  let scale = Math.min(1, MAX_SIDE / Math.max(source.width, source.height));
  let canvas;
  let base64 = '';
  for (let pass = 0; pass < 5; pass += 1) {
    canvas = canvasOf(Math.max(1, Math.round(source.width * scale)), Math.max(1, Math.round(source.height * scale)));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    for (const quality of QUALITIES) {
      base64 = canvas.toDataURL('image/jpeg', quality).split(',')[1];
      if (base64.length <= MAX_CHARS) break;
    }
    if (base64.length <= MAX_CHARS) break;
    scale *= 0.75;
  }
  if (base64.length > MAX_CHARS) throw new Error('Photo is too large even after compression.');
  return { base64, dhash: dhash(canvas), bitmap: await createImageBitmap(canvas) };
}

function dhash(source) {
  const c = canvasOf(9, 8); const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high'; ctx.drawImage(source, 0, 0, 9, 8);
  const { data } = ctx.getImageData(0, 0, 9, 8);
  const grey = (x, y) => { const i = (y * 9 + x) * 4; return data[i] * 0.3 + data[i + 1] * 0.59 + data[i + 2] * 0.11; };
  let bits = '';
  for (let y = 0; y < 8; y += 1) for (let x = 0; x < 8; x += 1) bits += grey(x, y) > grey(x + 1, y) ? '1' : '0';
  return BigInt(`0b${bits}`).toString(16).padStart(16, '0');
}

// A drawn shirt with a random stain, so the app can be tried without a camera.
export async function samplePhoto() {
  const c = canvasOf(900, 680); const g = c.getContext('2d'); const r = (a, b) => a + Math.random() * (b - a);
  g.fillStyle = '#cfc6b8'; g.fillRect(0, 0, 900, 680);
  g.save(); g.translate(450, 345); g.rotate(r(-0.07, 0.07)); g.translate(-450, -345);
  const hue = Math.round(r(195, 225));
  g.fillStyle = `hsl(${hue} 42% 66%)`; g.strokeStyle = `hsl(${hue} 40% 44%)`; g.lineWidth = 4; g.lineJoin = 'round';
  g.beginPath(); g.moveTo(350, 90); g.lineTo(215, 150); g.lineTo(95, 330); g.lineTo(195, 395); g.lineTo(262, 305); g.lineTo(262, 620); g.lineTo(638, 620); g.lineTo(638, 305); g.lineTo(705, 395); g.lineTo(805, 330); g.lineTo(685, 150); g.lineTo(550, 90); g.quadraticCurveTo(450, 170, 350, 90); g.closePath(); g.fill(); g.stroke();
  g.beginPath(); g.moveTo(450, 132); g.lineTo(450, 620); g.stroke();
  g.fillStyle = '#f6f3ec'; for (let y = 180; y < 600; y += 72) { g.beginPath(); g.arc(462, y, 7, 0, 7); g.fill(); }
  g.strokeRect(520, 235, 78, 88);
  g.fillStyle = 'rgba(92,58,24,.55)'; const x = r(300, 600), y = r(340, 560);
  for (let i = 0; i < 9; i += 1) { g.beginPath(); g.ellipse(x + r(-20, 20), y + r(-15, 15), r(8, 22), r(6, 17), r(0, 3), 0, 7); g.fill(); }
  g.restore();
  return c;
}
