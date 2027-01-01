// The Cadre logo (D41: three linked dots on a mint tile) as code: draws every icon file from one definition.
//
//   npx electron scripts/make-icons.mjs
//
// Electron, because it is the one renderer this repo already has.
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow } from 'electron';

const root = path.resolve(import.meta.dirname, '..');

/** `inset` and `radius` as a share of the icon; the mark follows the tile's size. */
const ICONS = [
  // The margin and shadow macOS expects around an app's tile.
  {
    file: 'apps/desktop/resources/icon.png',
    size: 1024,
    inset: 100 / 1024,
    radius: 185 / 1024,
    shadow: true,
  },
  // The beta (D140): the same tile with a badge.
  {
    file: 'apps/desktop/resources/icon-beta.png',
    size: 1024,
    inset: 100 / 1024,
    radius: 185 / 1024,
    shadow: true,
    badge: true,
  },
  // The window's favicon and the mark on the first-run page.
  { file: 'packages/ui/public/icons/icon-192.png', size: 192, inset: 0, radius: 0.225 },
];

/** The mark, as shares of the tile: dot radius, half the base, the height, and how far it sits above the middle. */
const MARK = { dot: 0.118, half: 0.197, height: 0.366, lift: 0.015, line: 0.056 };

function svg({ size, inset, radius, shadow, badge }) {
  const w = size * (1 - 2 * inset);
  const at = (x, y) => [size / 2 + x * w, size / 2 + (y - MARK.lift) * w];
  const top = at(0, -MARK.height / 2);
  const left = at(-MARK.half, MARK.height / 2);
  const right = at(MARK.half, MARK.height / 2);
  const tile = `x="${size * inset}" y="${size * inset}" width="${w}" height="${w}" rx="${size * radius}"`;
  // The filter region is the whole icon: a tighter one cuts the shadow off in a visible box.
  const drop = (id, dy, blur, opacity) =>
    `<filter id="${id}" filterUnits="userSpaceOnUse" x="0" y="0" width="${size}" height="${size}">
      <feDropShadow dx="0" dy="${dy * w}" stdDeviation="${blur * w}" flood-color="#000" flood-opacity="${opacity}"/>
    </filter>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
    <defs>
      <linearGradient id="mint" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="#29b18d"/><stop offset=".5" stop-color="#1b7f67"/><stop offset="1" stop-color="#0b4a3e"/>
      </linearGradient>
      <linearGradient id="light" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#fff" stop-opacity=".22"/><stop offset=".5" stop-color="#fff" stop-opacity="0"/>
      </linearGradient>
      ${drop('tile', 0.012, 0.012, 0.3)}${drop('dots', 0.015, 0.02, 0.28)}
    </defs>
    <rect ${tile} fill="url(#mint)"${shadow ? ' filter="url(#tile)"' : ''}/>
    <rect ${tile} fill="url(#light)"/>
    <path d="M${top}L${left}L${right}Z" fill="none" stroke="#fff" stroke-opacity=".6" stroke-linejoin="round" stroke-width="${MARK.line * w}"/>
    <g fill="#fff" filter="url(#dots)">
      ${[top, left, right].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="${MARK.dot * w}"/>`).join('')}
    </g>
    ${
      badge
        ? `<rect x="${size / 2 - 0.2 * w}" y="${size / 2 + 0.318 * w}" width="${0.4 * w}" height="${0.145 * w}" rx="${0.0725 * w}" fill="#fff"/>
    <text x="${size / 2 + 0.006 * w}" y="${size / 2 + 0.43 * w}" text-anchor="middle" font-family="Helvetica Neue, Arial, sans-serif" font-weight="700" font-size="${0.112 * w}" letter-spacing="${0.012 * w}" fill="#0b4a3e">BETA</text>`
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
