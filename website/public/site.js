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
