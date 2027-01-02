// Render the Alloy logo for the desktop builds and the window favicon.
//
//   npx electron scripts/make-icons.mjs
//
// Electron, because it is the one renderer this repo already has.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow } from 'electron';

const root = path.resolve(import.meta.dirname, '..');

const artwork = readFileSync(new URL('./alloy.svg', import.meta.url), 'utf8');
const ICONS = [
  // The margin and shadow macOS expects around an app's tile.
  {
    file: 'apps/desktop/resources/icon.png',
    size: 1024,
    inset: 100 / 1024,
  },
  // The beta (D140): the same tile with a badge.
  {
    file: 'apps/desktop/resources/icon-beta.png',
    size: 1024,
    inset: 100 / 1024,
    badge: true,
  },
  // The window's favicon and the mark on the first-run page.
  { file: 'packages/ui/public/icons/icon-192.png', size: 192, inset: 0 },
];

function svg({ size, inset, badge }) {
  const tile = size * (1 - 2 * inset);
  const mark = artwork.replace('width="1024" height="1024"', `width="${tile}" height="${tile}"`);
  if (!inset) return mark;
  // Only the desktop tile has a shadow. Keep the whole margin available to the filter.
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">
    <defs>
      <filter id="shadow" filterUnits="userSpaceOnUse" x="0" y="0" width="${size}" height="${size}">
        <feDropShadow dx="0" dy="${0.012 * tile}" stdDeviation="${0.012 * tile}" flood-opacity=".3"/>
      </filter>
    </defs>
    <g filter="url(#shadow)">
      <g transform="translate(${size * inset} ${size * inset})">${mark}</g>
    </g>
    ${
      badge
        ? `<rect x="${size / 2 - 0.2 * tile}" y="${size / 2 + 0.318 * tile}" width="${0.4 * tile}" height="${0.145 * tile}" rx="${0.0725 * tile}" fill="#fff"/>
    <text x="${size / 2 + 0.006 * tile}" y="${size / 2 + 0.43 * tile}" text-anchor="middle" font-family="Helvetica Neue, Arial, sans-serif" font-weight="700" font-size="${0.112 * tile}" letter-spacing="${0.012 * tile}" fill="#0c0c0c">BETA</text>`
        : ''
    }
  </svg>`;
}

async function draw() {
  const win = new BrowserWindow({ show: false });
  await win.loadURL('about:blank');
  for (const icon of ICONS) {
    const url = `data:image/svg+xml;base64,${Buffer.from(svg(icon)).toString('base64')}`;
    const png = await win.webContents.executeJavaScript(`(async () => {
      const img = new Image();
      img.src = ${JSON.stringify(url)};
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = ${icon.size};
      canvas.getContext('2d').drawImage(img, 0, 0);
      return canvas.toDataURL('image/png').split(',')[1];
    })()`);
    writeFileSync(path.join(root, icon.file), Buffer.from(png, 'base64'));
    console.log(icon.file);
  }
}

app.dock?.hide();
// Not awaited at the top level: Electron is ready only once this module has finished loading.
app
  .whenReady()
  .then(draw)
  .then(
    () => app.quit(),
    (e) => {
      console.error(e);
      app.exit(1);
    },
  );
