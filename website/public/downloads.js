// Remember the first page in this tab, never query parameters or visitor identifiers.
(() => {
  let landing = location.pathname;
  try {
    landing = sessionStorage.getItem('cadre-landing') || landing;
    sessionStorage.setItem('cadre-landing', landing);
  } catch {
    // Storage may be disabled. The installer links still work.
  }
  for (const link of document.querySelectorAll('a[data-os]')) {
    link.addEventListener('click', () => {
      // JSON selects CORS mode so no-referrer still allows the Worker to verify Origin.
      const body = new Blob([JSON.stringify([landing, link.dataset.os])], { type: 'application/json' });
      navigator.sendBeacon?.('/download-click', body);
    });
  }
})();
