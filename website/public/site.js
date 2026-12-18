const views = document.querySelectorAll('.switch button');
for (const button of views) {
  button.addEventListener('click', () => {
    for (const view of views) {
      const active = view === button;
      view.setAttribute('aria-pressed', String(active));
      document.getElementById(view.getAttribute('aria-controls')).hidden = !active;
    }
  });
}
const viewer = document.querySelector('#viewer');
for (const trigger of document.querySelectorAll('.zoom')) {
  trigger.addEventListener('click', () => {
    const screen = trigger.querySelector('img');
    const enlarged = viewer.querySelector('img');
    enlarged.src = screen.src;
    enlarged.alt = screen.alt;
    viewer.showModal();
    viewer.querySelector('div').scrollLeft = 0;
  });
}
viewer?.addEventListener('click', (event) => {
  if (event.target === viewer) viewer.close();
});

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
