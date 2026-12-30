// The same surface is sampled by the filaments and their travelling highlights.
(() => {
  const canvas = document.querySelector('#waves');
  const ctx = canvas.getContext('2d');
  const field = canvas.parentElement;
  const control = document.querySelector('.motion');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let width, height, amplitude, strand, fade;
  let time = 0,
    last = 0,
    frame = 0,
    visible = false,
    paused = reduced.matches;
  let seed = 833;
  const random = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const dust = Array.from({ length: 760 }, () => ({
    x: random(),
    y: random(),
    z: random() ** 3,
    drift: random() * 6.28,
  }));
  function resize() {
    width = field.clientWidth;
    height = field.clientHeight;
    const dpr = Math.min(devicePixelRatio, width > 1550 ? 1.25 : 1.75);
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    ctx.scale(dpr, dpr);
    amplitude = width < 690 ? Math.min(width * 0.33, 150) : Math.min(width * 0.235, 378);
    strand = width * 0.56;
    fade = ctx.createLinearGradient(0, 0, strand, 0);
    fade.addColorStop(0, '#52d3ce');
    fade.addColorStop(0.21, '#adffe1');
    fade.addColorStop(0.54, '#55c9bb');
    fade.addColorStop(0.81, '#17645744');
    fade.addColorStop(1, '#0e333200');
    ctx.globalCompositeOperation = 'lighter';
    draw();
  }
  function draw() {
    const t = time,
      baseline = height - 164;
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = '#beffeb';
    for (const p of dust) {
      const x = p.x * width + Math.sin(p.drift + t * 0.2) * 12;
      const y = (p.y * height + height - ((t * (3 + p.z * 11)) % height)) % height;
      const size = 0.45 + p.z * 1.35;
      ctx.globalAlpha = (0.28 + 0.17 * Math.sin(t + p.drift)) * Math.min(1, y / 140) * Math.abs(p.x * 2 - 1);
      ctx.fillRect(x, y, size, size);
    }
    for (const side of [-1, 1]) {
      ctx.save();
      if (side === 1) {
        ctx.translate(width, 0);
        ctx.scale(-1, 1);
      }
      const phase = t * 0.54 + side * 1.4;
      const peak = (side < 0 ? 0.035 : 0.14) + 0.08 * Math.sin(phase * 0.83);
      const swell = 0.68 + 0.16 * Math.cos(phase * 0.75);
      const skew = 0.26 + 0.12 * Math.sin(phase * 0.69);
      const columns = width < 700 ? 80 : 150;
      const rows = width < 700 ? 74 : 112;
      ctx.strokeStyle = ctx.fillStyle = fade;
      for (let j = 0; j < rows; j++) {
        const u = j / (rows - 1),
          lead = peak - u * skew;
        const softness = 0.048 + 0.016 * Math.sin(u * 4 + phase * 0.6);
        const angle = u * 5 + phase;
        const rise = swell * (1 - 0.45 * u);
        const ripple = Math.sin(phase + u * 5) * 0.045;
        function y(x) {
          const ridge = rise * Math.exp(-((x - lead) ** 2) / softness);
          const fold =
            0.18 * Math.sin(x * 8.6 + angle) + 0.085 * Math.sin(11 * x - 6 * u - phase * 0.8 + side) + ripple;
          return baseline + amplitude * (0.37 * x - 0.18 - ridge - fold + u * 0.44) + x * 75;
        }
        ctx.globalAlpha = 0.095 + 0.35 * (1 - u) ** 5 + 0.09 * Math.sin(u * 11 + phase) ** 8;
        ctx.lineWidth = j % 11 === 0 ? 1 : 0.64;
        ctx.beginPath();
        for (let i = 0; i <= columns; i++) ctx.lineTo((strand * i) / columns, y(i / columns));
        ctx.stroke();
        if (j === 0 || j === Math.floor(rows * 0.38)) {
          const x = (t * 0.105 + (side > 0 ? 0.14 : 0.47) + j * 0.014) % 1;
          const radius = Math.min(108, width * 0.09);
          const glow = ctx.createRadialGradient(x * strand, y(x), 0, x * strand, y(x), radius);
          glow.addColorStop(0, '#b5fff6');
          glow.addColorStop(0.35, '#83fada85');
          glow.addColorStop(1, '#5892ab00');
          ctx.globalAlpha = Math.min(1, x * 8, (1 - x) * 5) * 0.8;
          ctx.strokeStyle = glow;
          ctx.shadowColor = '#69f2c9';
          ctx.shadowBlur = 9;
          ctx.lineWidth = 1.6;
          ctx.stroke();
          ctx.shadowBlur = 0;
          ctx.strokeStyle = fade;
        }
        // Stable offsets keep motes attached to the moving crest without flicker.
        for (let k = 0; k < 11; k++) {
          const n = j * 11 + k;
          const p = dust[n % dust.length];
          const x = (p.x + t * (0.019 + 0.012 * p.z)) % 1;
          const size = 0.45 + 1.15 * p.z;
          ctx.globalAlpha = (0.18 + 0.65 * p.z) * Math.min(1, x * 15);
          ctx.fillRect(strand * x, y(x) + (p.y - 0.5) * amplitude * 0.37 * p.z, size, size);
        }
      }
      ctx.restore();
    }
  }
  function tick(now) {
    if (!last || now - last >= 1000 / 32) {
      if (last) time += Math.min(0.08, (now - last) / 1000);
      last = now;
      draw();
    }
    frame = requestAnimationFrame(tick);
  }
  // Carry the hero's fine lines into the two full-width product scenes.
  for (const ribbon of document.querySelectorAll('.ribbon')) {
    for (let i = 0; i < 42; i++) {
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      const u = i / 41;
      const sweep = 106 * Math.sin(3 * u);
      path.setAttribute(
        'd',
        `M-20 ${70 + 150 * u} C280 ${510 + sweep},420 ${400 - 235 * u},800 ${315 + 130 * u} S1350 ${100 - sweep},1620 ${340 + 180 * u}`,
      );
      path.setAttribute('opacity', String(0.07 + 0.35 * (1 - u) ** 5));
      path.setAttribute('pathLength', '1000');
      ribbon.append(path);
    }
  }
  const film = document.querySelector('.screen video');
  const filmToggle = document.querySelector('.film-toggle');
  let onscreen = false;
  let filmPaused = paused;
  let playback = 0;
  filmToggle.onclick = () => {
    filmPaused = !filmPaused;
    syncFilm();
  };
  function syncFilm() {
    const attempt = ++playback;
    filmToggle.setAttribute('aria-label', filmPaused ? 'Play Agent map' : 'Pause Agent map');
    filmToggle.querySelector('use').setAttribute('href', filmPaused ? '#play' : '#pause');
    if (!onscreen || filmPaused || document.hidden || document.querySelector('dialog[open]')) {
      film.pause();
      return;
    }
    // With media playback blocked, the original desktop capture stays visible.
    film.play().catch((error) => {
      if (attempt !== playback || error.name === 'AbortError') return;
      filmPaused = true;
      syncFilm();
    });
  }
  new IntersectionObserver(([entry]) => {
    onscreen = entry.isIntersecting;
    syncFilm();
  }).observe(film);
  function sync() {
    syncFilm();
    cancelAnimationFrame(frame);
    document.documentElement.classList.toggle('still', paused);
    last = 0;
    control.setAttribute('aria-label', paused ? 'Play page animations' : 'Pause page animations');
    control.querySelector('use').setAttribute('href', paused ? '#play' : '#pause');
    if (visible && !paused && !document.hidden && !document.querySelector('dialog[open]'))
      frame = requestAnimationFrame(tick);
  }
  control.onclick = () => {
    paused = !paused;
    filmPaused = paused;
    sync();
  };
  reduced.onchange = () => {
    paused = reduced.matches;
    filmPaused = paused;
    sync();
  };
  document.addEventListener('visibilitychange', sync);
  new MutationObserver(sync).observe(document.querySelector('dialog'), {
    attributes: true,
    attributeFilter: ['open'],
  });
  new ResizeObserver(resize).observe(field);
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    sync();
  }).observe(field);
  resize();
  sync();
})();
