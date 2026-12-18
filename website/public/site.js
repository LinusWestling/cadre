const buttons = document.querySelectorAll('.switch button');
for (const button of buttons) {
  button.addEventListener('click', () => {
    for (const item of buttons) {
      item.setAttribute('aria-pressed', String(item === button));
      document.getElementById(item.getAttribute('aria-controls')).hidden = item !== button;
    }
  });
}

// Draw fine contour lines at the display resolution, once per size.
const canvas = document.querySelector('canvas');
new ResizeObserver(() => {
  const w = canvas.clientWidth,
    h = canvas.clientHeight;
  const scale = Math.min(devicePixelRatio, 2);
  canvas.width = w * scale;
  canvas.height = h * scale;
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  ctx.strokeStyle = '#23856c80';
  ctx.lineWidth = 0.85;
  for (let n = 0; n < 100; n++) {
    ctx.beginPath();
    for (let x = 0; x <= w + 4; x += 4) {
      const u = x / w;
      const y =
        h *
        (0.27 +
          0.007 * n +
          0.37 * Math.sin(Math.PI * u) ** 2 +
          0.073 * Math.sin(13 * u + n * 0.045) +
          0.037 * Math.sin(24 * u - n * 0.032));
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
}).observe(canvas);

fetch('https://api.github.com/repos/LinusWestling/cadre/releases/latest')
  .then((response) => response.json())
  .then(({ tag_name: tag, assets }) => {
    if (!/^v\d+\.\d+\.\d+$/.test(tag)) return;
    const v = tag.slice(1);
    const names = {
      mac: `Cadre-${v}-mac-arm64.dmg`,
      win: `Cadre-Setup-${v}.exe`,
      linux: `Cadre-${v}-x86_64.AppImage`,
    };
    for (const link of document.querySelectorAll('[data-os]')) {
      const name = names[link.dataset.os];
      if (assets.some((asset) => asset.name === name))
        link.href = `https://github.com/LinusWestling/cadre/releases/download/${tag}/${name}`;
    }
    document.getElementById('version').textContent = `Latest release · ${tag}`;
  })
  .catch(() => {
    /* The release page links work without the API. */
  });
