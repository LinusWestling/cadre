// The site offers the beta until the official version is ready (D140). Then set this to false and remove the
// beta texts in index.html.
const beta = true;
fetch('https://api.github.com/repos/LinusWestling/cadre/releases?per_page=60')
  .then((response) => response.json())
  .then((releases) => {
    const kind = beta ? /^v\d+\.\d+\.\d+-beta\.\d+$/ : /^v\d+\.\d+\.\d+$/;
    const [release] = releases
      .filter(({ tag_name: tag }) => kind.test(tag))
      .sort((a, b) => b.tag_name.localeCompare(a.tag_name, 'en', { numeric: true }));
    if (!release) return;
    const { tag_name: tag, assets } = release;
    const v = tag.slice(1);
    const app = beta ? 'Cadre-Beta' : 'Cadre';
    const names = {
      mac: `${app}-${v}-mac-arm64.dmg`,
      win: `${app}-Setup-${v}.exe`,
      linux: `${app}-${v}-x86_64.AppImage`,
    };
    for (const link of document.querySelectorAll('[data-os]')) {
      const name = names[link.dataset.os];
      if (assets.some((asset) => asset.name === name))
        link.href = `https://github.com/LinusWestling/cadre/releases/download/${tag}/${name}`;
    }
    document.getElementById('version').textContent = tag;
  })
  .catch(() => {
    /* The releases page links work without the API. */
  });
