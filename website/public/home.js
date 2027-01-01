const $ = (selector) => document.querySelector(selector);
const menu = $('.menu');
function setNav(open) {
  menu.setAttribute('aria-expanded', String(open));
  $('#nav').classList.toggle('open', open);
}
menu.onclick = () => {
  const opening = menu.getAttribute('aria-expanded') !== 'true';
  setNav(opening);
  if (opening) $('#nav a').focus();
};
document.addEventListener('click', (e) => {
  if (!menu.contains(e.target)) setNav(false);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && $('#nav').classList.contains('open')) {
    setNav(false);
    menu.focus();
  }
});
const all = (selector) => [...document.querySelectorAll(selector)];
const icon = (name) => '<svg aria-hidden="true"><use href="/marks.svg#' + name + '"/></svg>';
const popup = $('#providers');
const trigger = $('.provider-trigger');
function positionPopup() {
  const anchor = trigger.getBoundingClientRect();
  const gap = 10;
  if (anchor.top >= innerHeight || anchor.bottom <= 0) {
    popup.hidePopover();
    return;
  }
  const below = innerHeight - anchor.bottom - gap * 2;
  const above = anchor.top - gap * 2;
  const flip = below < popup.scrollHeight + 2 && above > below;
  popup.style.maxHeight = Math.max(0, flip ? above : below) + 'px';
  popup.style.top = (flip ? anchor.top - gap - popup.offsetHeight : anchor.bottom + gap) + 'px';
}
popup.addEventListener('toggle', () => {
  const open = popup.matches(':popover-open');
  trigger.setAttribute('aria-expanded', String(open));
  if (open) {
    positionPopup();
    popup.scrollTop = 0;
    window.addEventListener('resize', positionPopup);
    window.addEventListener('scroll', positionPopup, { passive: true });
  } else {
    window.removeEventListener('resize', positionPopup);
    window.removeEventListener('scroll', positionPopup);
  }
});
const services = [
  ['github', 'GitHub', 'Read open issues and trace a change to its pull request.'],
  ['posthog', 'PostHog', 'Find where users drop out of a signup funnel.'],
  ['linear', 'Linear', 'Bring the issue and its acceptance criteria into chat.'],
  ['supabase', 'Supabase', 'Check the database schema before writing a migration.'],
  ['sentry', 'Sentry', 'Trace an exception from its stack trace to the source.'],
  ['figma', 'Figma', 'Compare a component with its design and spacing.'],
];
const info = $('.service-info');
const satellites = $('.satellites');
function selectService(index) {
  const [, label, description] = services[index];
  info.innerHTML = '<strong>' + label + '</strong> ' + description;
  for (const [i, button] of [...satellites.children].entries())
    button.setAttribute('aria-pressed', String(i === index));
}
services.forEach(([name, label], i) => {
  const button = document.createElement('button');
  button.setAttribute('aria-label', label);
  button.style.setProperty('--angle', i * 60 + 15 + 'deg');
  button.innerHTML = icon(name);
  button.onclick = () => selectService(i);
  satellites.append(button);
});
selectService(0);
const slides = {
  workspace: [
    'Chat',
    'Follow two delegated checks in Orbit while relay-api runs a test and trail-mobile waits for approval.',
  ],
  map: ['Agent map', 'Follow the weekly totals and CSV export checks while both sessions run.'],
  review: [
    'Code review',
    'Review the zero-visit fix and the weekly comparison as separate hunks in metrics.ts.',
  ],
  preview: [
    'Preview',
    'Open insights.html from the Orbit checkout to compare this week’s activity with last week’s.',
  ],
  staged: [
    'Staged fix',
    'Only the zero-visit check is staged. The weekly comparison is still in the working tree.',
  ],
  integrations: [
    'Shared MCP',
    'See which automations use PostHog, GitHub and Sentry, alongside the Linear and Figma server hosts.',
  ],
  automations: ['Automations', 'Run a monthly product insights review with PostHog.'],
  github: ['GitHub triage', 'Review open GitHub issues each morning and draft next steps.'],
  sentry: ['Sentry errors', 'Check unresolved production issues every six hours and surface regressions.'],
};
// Detail images open at the matching chapter without interrupting the main tour.
const chapter = { staged: 'review', github: 'automations', sentry: 'automations' };
const shotAlt = {
  workspace:
    'Orbit’s Launch readiness chat with the weekly totals and CSV export checks expanded in the sidebar',
  map: 'Agent map with two running checks and their activity feed',
  review: 'Split diff for metrics.ts with controls to stage each hunk',
  preview: 'The Orbit dashboard in Preview with visits, signups, conversion and a weekly chart',
  staged: 'Only the zero-visit guard is visible in the staged diff for metrics.ts',
  integrations: 'Integrations settings listing five enabled MCP servers and four available connections',
  automations: 'Automation editor showing Monthly product insights with PostHog and a monthly schedule',
  github: 'Automation editor showing Triage GitHub issues with a daily schedule',
  sentry: 'Automation editor showing Review production errors with Sentry every six hours',
};
const keys = Object.keys(slides).filter((key) => !Object.hasOwn(chapter, key));
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
const dialog = $('dialog'),
  range = $('.transport input'),
  toggle = $('.toggle');
const shots = $('.shots');
const zoom = $('.zoom-shot');
function magnify(on) {
  shots.classList.toggle('zoomed', on);
  zoom.textContent = on ? 'Fit' : 'Zoom in';
  shots.scrollTo(0, 0);
}
zoom.onclick = $('.shots img').onclick = () => {
  play(false);
  magnify(!shots.classList.contains('zoomed'));
};
const duration = 5200;
range.max = keys.length * duration - 1;
let frame = 0,
  start = 0,
  playing = false,
  current = -1;
let detail;
function seek(ms) {
  range.value = ms;
  const i = Math.floor(+range.value / duration);
  if (current !== -1 && i !== current) detail = undefined;
  if (i === current) return;
  magnify(false);
  current = i;
  $('.tour-download').hidden = i !== keys.length - 1;
  $('.next').hidden = i === keys.length - 1;
  const key = detail ?? keys[i];
  const [title, description] = slides[key];
  const image = $('.shots img');
  image.src = '/' + key + '.png';
  image.alt = shotAlt[key];
  $('.tourbar strong').textContent = i + 1 + ' / ' + keys.length + '   ' + title;
  $('dialog p').textContent = description;
  range.setAttribute('aria-valuetext', title);
  if (!reduce.matches) image.animate([{ opacity: 0.4 }, { opacity: 1 }], { duration: 260 });
}
function tick(time) {
  seek(Math.max(0, time - start));
  if (+range.value >= +range.max) {
    play(false);
    return;
  }
  frame = requestAnimationFrame(tick);
}
function play(go) {
  cancelAnimationFrame(frame);
  playing = go;
  toggle.textContent = go ? 'Pause' : 'Play';
  if (go) {
    magnify(false);
    if (+range.value >= +range.max) seek(0);
    start = performance.now() - Number(range.value);
    frame = requestAnimationFrame(tick);
  }
}
function openView(name, auto = false) {
  magnify(false);
  detail = chapter[name] ? name : undefined;
  current = -1;
  dialog.showModal();
  seek(keys.indexOf(chapter[name] ?? name) * duration);
  play(auto);
}
$('.tour-download').onclick = () => dialog.close();
$('.watch').onclick = () => openView('workspace', true);
$('.close').onclick = () => dialog.close();
dialog.onclose = () => play(false);
dialog.onclick = (e) => {
  if (e.target === dialog) dialog.close();
};
toggle.onclick = () => play(!playing);
range.oninput = () => {
  play(false);
  seek(range.value);
};
function step(n) {
  play(false);
  seek(((current + n + keys.length) % keys.length) * duration);
}
$('.back').onclick = () => step(-1);
$('.next').onclick = () => step(1);
dialog.onkeydown = (e) => {
  if (
    e.target !== range &&
    !shots.classList.contains('zoomed') &&
    ['ArrowLeft', 'ArrowRight'].includes(e.key)
  )
    step(e.key === 'ArrowLeft' ? -1 : 1);
};
for (const button of all('[data-see]')) button.onclick = () => openView(button.dataset.see);
// Highlight the visitor's platform without assuming a CPU architecture or starting a download.
const platform = navigator.userAgentData?.platform || navigator.platform;
const os = /^Win/.test(platform)
  ? 'win'
  : /^Mac/.test(platform) && navigator.maxTouchPoints < 2
    ? 'mac'
    : /^Linux/.test(platform) && !navigator.userAgent.includes('Android')
      ? 'linux'
      : null;
if (os) {
  const preferred = $('[data-os="' + os + '"]').closest('.platform');
  $('.downloads').prepend(preferred);
  preferred.classList.add('preferred');
}
const art = $('.automation-art');
for (const item of all('[data-example]')) {
  item.addEventListener('toggle', () => {
    if (!item.open) return;
    const key = item.dataset.example;
    const img = art.querySelector('img');
    art.dataset.see = key;
    art.setAttribute('aria-label', `Enlarge the ${slides[key][0]} screenshot`);
    img.alt = shotAlt[key];
    img.src = `/${key}.png`;
    if (!reduce.matches) img.animate([{ opacity: 0.55 }, { opacity: 1 }], { duration: 280 });
  });
}
const observer = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      entry.target.classList.toggle('running', entry.isIntersecting);
      if (entry.isIntersecting) entry.target.classList.add('seen');
    }
  },
  { threshold: 0.08 },
);
for (const section of all('.chapter,.automation,.connect,.install')) observer.observe(section);
// Say that it is the beta before the download starts. Without JavaScript the links simply download.
const notice = $('dialog.beta');
let chosen = null;
document.addEventListener(
  'click',
  (event) => {
    const link = event.target.closest?.('a[data-os]');
    if (!link || link === chosen || event.button) return;
    // Before the link's own listeners, so that only a confirmed download counts as one.
    event.preventDefault();
    event.stopPropagation();
    notice.returnValue = '';
    notice.onclose = () => {
      if (notice.returnValue !== 'ok') return;
      chosen = link;
      link.click();
      chosen = null;
    };
    notice.showModal();
  },
  true,
);
notice.onclick = (event) => {
  if (event.target === notice) notice.close();
};
