// Dynamic multi-layer drifting starfield + interactive constellation particles.
// Renders twinkling parallax stars, 4-point star glints, occasional meteor trails,
// and cursor-reactive constellation links. Adapts to Dark Telemetry & Light modes,
// pauses when tab is hidden, and respects prefers-reduced-motion.

const PALETTE = [
  { rgb: '248, 250, 252', color: '#f8fafc' }, // Starlight white
  { rgb: '0, 229, 255', color: '#00e5ff' },   // Electric cyan
  { rgb: '255, 138, 61', color: '#ff8a3d' },  // Molten amber
  { rgb: '24, 224, 158', color: '#18e09e' },  // Emerald
  { rgb: '147, 197, 253', color: '#93c5fd' }, // Ice blue
];

const LIGHT_PALETTE = [
  { rgb: '24, 104, 219', color: '#1868db' },  // Jira brand blue
  { rgb: '6, 182, 212', color: '#06b6d4' },   // Cyan
  { rgb: '229, 105, 16', color: '#e56910' },  // Amber
  { rgb: '31, 132, 90', color: '#1f845a' },   // Emerald
];

export function mountAmbientCanvas() {
  if (document.getElementById('fi-ambient-canvas')) return () => {};
  const canvas = document.createElement('canvas');
  canvas.id = 'fi-ambient-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  canvas.className = 'fi-ambient-canvas';
  document.body.prepend(canvas);

  const ctx = canvas.getContext('2d');
  if (!ctx) return () => canvas.remove();

  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  let width = window.innerWidth;
  let height = window.innerHeight;
  let dpr = Math.min(window.devicePixelRatio || 1, 2);
  let rafId = 0;
  let time = 0;
  let frameCount = 0;

  const pointer = { x: width / 2, y: height / 2, active: false };
  const stars = [];
  const nodes = [];
  const pulses = [];
  const meteors = [];

  const initParticles = () => {
    stars.length = 0;
    nodes.length = 0;
    pulses.length = 0;
    meteors.length = 0;

    // 1) Multi-layer drifting starfield across the entire viewport
    const starCount = Math.min(210, Math.max(110, Math.floor((width * height) / 7200)));
    for (let i = 0; i < starCount; i += 1) {
      const layer = i % 3; // 0 = far tiny, 1 = mid drift, 2 = bright foreground glint
      const speedScale = layer === 0 ? 0.14 : layer === 1 ? 0.3 : 0.52;
      const angle = Math.random() * Math.PI * 2;
      stars.push({
        x: Math.random() * width,
        y: Math.random() * height,
        vx: Math.cos(angle) * speedScale * (0.6 + Math.random() * 0.7),
        vy: Math.sin(angle) * speedScale * (0.6 + Math.random() * 0.7) - 0.08 * (layer + 1),
        r: layer === 0 ? 0.7 + Math.random() * 0.8 : layer === 1 ? 1.1 + Math.random() * 1.0 : 1.7 + Math.random() * 1.2,
        layer,
        colorIdx: i % PALETTE.length,
        phase: Math.random() * Math.PI * 2,
        twinkleSpeed: 1.4 + Math.random() * 2.4,
        hasCross: layer === 2 && i % 4 === 0,
      });
    }

    // 2) Interactive constellation nodes
    const nodeCount = Math.min(48, Math.max(26, Math.floor((width * height) / 34000)));
    for (let i = 0; i < nodeCount; i += 1) {
      nodes.push({
        x: Math.random() * width,
        y: Math.random() * height,
        vx: (Math.random() - 0.5) * 0.42,
        vy: (Math.random() - 0.5) * 0.42,
        r: 2.0 + Math.random() * 1.6,
        colorIdx: (i % 3) + 1,
        phase: Math.random() * Math.PI * 2,
      });
    }
  };

  let drawFrame = null;
  const resize = () => {
    width = window.innerWidth;
    height = window.innerHeight;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    initParticles();
    if (reducedMotion && drawFrame) drawFrame(false);
  };

  const onMouseMove = (e) => { pointer.x = e.clientX; pointer.y = e.clientY; pointer.active = true; };
  const onMouseLeave = () => { pointer.active = false; };

  resize();
  window.addEventListener('resize', resize);
  window.addEventListener('mousemove', onMouseMove, { passive: true });
  document.documentElement.addEventListener('mouseleave', onMouseLeave);

  const linkDist = 155;
  const pointerDist = 190;

  const drawStarCross = (x, y, size, rgb, alpha) => {
    ctx.strokeStyle = `rgba(${rgb}, ${alpha.toFixed(3)})`;
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.moveTo(x - size, y);
    ctx.lineTo(x + size, y);
    ctx.moveTo(x, y - size);
    ctx.lineTo(x, y + size);
    ctx.stroke();
  };

  drawFrame = (animate) => {
    ctx.clearRect(0, 0, width, height);
    const isDark = document.documentElement.getAttribute('data-theme') === 'telemetry';
    const pal = isDark ? PALETTE : LIGHT_PALETTE;
    const edgeScale = isDark ? 0.2 : 0.12;

    // 1. Update & draw drifting twinkling starfield
    for (const s of stars) {
      if (animate) {
        if (pointer.active && s.layer > 0) {
          const dx = pointer.x - s.x;
          const dy = pointer.y - s.y;
          const dist = Math.hypot(dx, dy);
          if (dist > 14 && dist < pointerDist) {
            const pull = (1 - dist / pointerDist) * (s.layer === 2 ? 0.022 : 0.01);
            s.x += (dx / dist) * pull * 8;
            s.y += (dy / dist) * pull * 8;
          }
        }
        s.x += s.vx;
        s.y += s.vy;
        if (s.x < -12) s.x = width + 12;
        if (s.x > width + 12) s.x = -12;
        if (s.y < -12) s.y = height + 12;
        if (s.y > height + 12) s.y = -12;
      }

      const pick = pal[s.colorIdx % pal.length];
      const twinkle = 0.42 + 0.58 * (0.5 + 0.5 * Math.sin(time * s.twinkleSpeed + s.phase));
      const baseAlpha = isDark
        ? (s.layer === 0 ? 0.55 : s.layer === 1 ? 0.78 : 0.96) * twinkle
        : (s.layer === 0 ? 0.22 : s.layer === 1 ? 0.34 : 0.48) * twinkle;

      if (s.layer >= 1) {
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r * (isDark ? 3.2 : 2.2), 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${pick.rgb}, ${(baseAlpha * (isDark ? 0.22 : 0.12)).toFixed(3)})`;
        ctx.fill();
      }

      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${pick.rgb}, ${baseAlpha.toFixed(3)})`;
      ctx.fill();

      if (s.hasCross && twinkle > 0.72) {
        drawStarCross(s.x, s.y, s.r * 3.8, pick.rgb, baseAlpha * (isDark ? 0.65 : 0.35));
      }
    }

    // 2. Frequent shooting stars + occasional large glowing hero meteors in Telemetry Dark Mode
    if (animate && isDark && (frameCount === 18 || frameCount % 55 === 0) && meteors.length < 6) {
      const isHero = Math.random() < 0.28;
      const startX = Math.random() * width * 0.9;
      const startY = Math.random() * height * 0.5;
      const speed = isHero ? 8.5 + Math.random() * 4.5 : 6.5 + Math.random() * 4;
      const angle = 0.32 + Math.random() * 0.34;
      const paletteChoices = ['0, 229, 255', '255, 138, 61', '248, 250, 252', '24, 224, 158'];
      meteors.push({
        x: startX,
        y: startY,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        len: isHero ? 135 + Math.random() * 75 : 58 + Math.random() * 48,
        width: isHero ? 3.0 + Math.random() * 0.9 : 1.5 + Math.random() * 0.4,
        headR: isHero ? 3.4 : 1.7,
        isHero,
        life: 0,
        maxLife: isHero ? 50 + Math.random() * 20 : 36 + Math.random() * 18,
        rgb: paletteChoices[Math.floor(Math.random() * paletteChoices.length)],
      });
    }
    for (let m = meteors.length - 1; m >= 0; m -= 1) {
      const met = meteors[m];
      const progress = met.life / met.maxLife;
      const alpha = Math.sin(progress * Math.PI) * (met.isHero ? 0.95 : 0.8);
      const mag = Math.hypot(met.vx, met.vy) || 1;
      const tailX = met.x - (met.vx / mag) * met.len;
      const tailY = met.y - (met.vy / mag) * met.len;
      const grad = ctx.createLinearGradient(met.x, met.y, tailX, tailY);
      grad.addColorStop(0, `rgba(255, 255, 255, ${alpha.toFixed(3)})`);
      grad.addColorStop(0.22, `rgba(${met.rgb}, ${(alpha * 0.85).toFixed(3)})`);
      grad.addColorStop(1, `rgba(${met.rgb}, 0)`);
      ctx.strokeStyle = grad;
      ctx.lineWidth = met.width;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(met.x, met.y);
      ctx.lineTo(tailX, tailY);
      ctx.stroke();

      // Glowing star head (+ 4-point flare on large hero shooting stars)
      ctx.beginPath();
      ctx.arc(met.x, met.y, met.headR * (met.isHero ? 3.4 : 2.2), 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${met.rgb}, ${(alpha * (met.isHero ? 0.34 : 0.22)).toFixed(3)})`;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(met.x, met.y, met.headR, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(255, 255, 255, ${alpha.toFixed(3)})`;
      ctx.fill();
      if (met.isHero) {
        drawStarCross(met.x, met.y, met.headR * 3.6, '255, 255, 255', alpha * 0.82);
      }

      if (animate) {
        met.x += met.vx;
        met.y += met.vy;
        met.life += 1;
        if (met.life >= met.maxLife) meteors.splice(m, 1);
      }
    }

    // 3. Interactive constellation nodes & subtle edges
    if (animate) {
      for (const n of nodes) {
        if (pointer.active) {
          const dx = pointer.x - n.x;
          const dy = pointer.y - n.y;
          const dist = Math.hypot(dx, dy);
          if (dist > 18 && dist < pointerDist) {
            const force = (1 - dist / pointerDist) * 0.014;
            n.vx += (dx / dist) * force;
            n.vy += (dy / dist) * force;
          }
        }
        n.vx *= 0.992;
        n.vy *= 0.992;
        const speed = Math.hypot(n.vx, n.vy);
        if (speed < 0.14) {
          n.vx += (Math.random() - 0.5) * 0.04;
          n.vy += (Math.random() - 0.5) * 0.04;
        } else if (speed > 0.78) {
          n.vx = (n.vx / speed) * 0.78;
          n.vy = (n.vy / speed) * 0.78;
        }
        n.x += n.vx;
        n.y += n.vy;
        if (n.x < -20) n.x = width + 20;
        if (n.x > width + 20) n.x = -20;
        if (n.y < -20) n.y = height + 20;
        if (n.y > height + 20) n.y = -20;
      }
    }

    const edges = [];
    for (let i = 0; i < nodes.length; i += 1) {
      const a = nodes[i];
      for (let j = i + 1; j < nodes.length; j += 1) {
        const b = nodes[j];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        if (dist < linkDist) {
          const alpha = (1 - dist / linkDist) * edgeScale;
          const pickA = pal[a.colorIdx % pal.length];
          ctx.strokeStyle = `rgba(${pickA.rgb}, ${alpha.toFixed(3)})`;
          ctx.lineWidth = 0.9;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
          edges.push([i, j]);
        }
      }
      if (pointer.active) {
        const pDist = Math.hypot(a.x - pointer.x, a.y - pointer.y);
        if (pDist < pointerDist) {
          const alpha = (1 - pDist / pointerDist) * (isDark ? 0.34 : 0.18);
          ctx.strokeStyle = `rgba(${isDark ? '0, 229, 255' : '24, 104, 219'}, ${alpha.toFixed(3)})`;
          ctx.lineWidth = 1.0;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(pointer.x, pointer.y);
          ctx.stroke();
        }
      }
    }

    if (animate && frameCount % 32 === 0 && edges.length > 0 && pulses.length < 8) {
      const [fromIdx, toIdx] = edges[Math.floor(Math.random() * edges.length)];
      const pick = pal[nodes[fromIdx].colorIdx % pal.length];
      pulses.push({ fromIdx, toIdx, t: 0, speed: 0.016 + Math.random() * 0.01, color: pick.color });
    }

    for (let p = pulses.length - 1; p >= 0; p -= 1) {
      const pulse = pulses[p];
      const a = nodes[pulse.fromIdx];
      const b = nodes[pulse.toIdx];
      if (!a || !b) { pulses.splice(p, 1); continue; }
      const px = a.x + (b.x - a.x) * pulse.t;
      const py = a.y + (b.y - a.y) * pulse.t;
      ctx.beginPath();
      ctx.arc(px, py, 2.6, 0, Math.PI * 2);
      ctx.fillStyle = pulse.color;
      ctx.globalAlpha = Math.sin(pulse.t * Math.PI) * (isDark ? 0.92 : 0.55);
      ctx.fill();
      ctx.globalAlpha = 1;
      if (animate) {
        pulse.t += pulse.speed;
        if (pulse.t >= 1) pulses.splice(p, 1);
      }
    }

    for (const n of nodes) {
      const pick = pal[n.colorIdx % pal.length];
      const breathe = 0.55 + 0.4 * Math.sin(time * 1.4 + n.phase);
      ctx.beginPath();
      ctx.arc(n.x, n.y, n.r * 2.8, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${pick.rgb}, ${(breathe * (isDark ? 0.24 : 0.12)).toFixed(3)})`;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(n.x, n.y, n.r, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${pick.rgb}, ${(isDark ? 0.88 : 0.45) * (0.65 + breathe * 0.35)})`;
      ctx.fill();
    }
  };

  const tick = () => {
    if (!document.hidden) {
      time += 0.016;
      frameCount += 1;
      drawFrame(true);
    }
    rafId = window.requestAnimationFrame(tick);
  };

  let themeObserver = null;
  if (typeof MutationObserver !== 'undefined') {
    themeObserver = new MutationObserver(() => {
      if (reducedMotion && drawFrame) drawFrame(false);
    });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  }

  if (reducedMotion) drawFrame(false);
  else rafId = window.requestAnimationFrame(tick);

  return () => {
    window.cancelAnimationFrame(rafId);
    window.removeEventListener('resize', resize);
    window.removeEventListener('mousemove', onMouseMove);
    document.documentElement.removeEventListener('mouseleave', onMouseLeave);
    themeObserver?.disconnect();
    canvas.remove();
  };
}
