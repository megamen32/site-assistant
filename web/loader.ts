export {};
const tag = document.currentScript;
if (tag instanceof HTMLScriptElement) {
  const channel = new URLSearchParams(location.search).get('sa');
  let dev = channel === 'dev';
  if (tag.dataset.devProject && tag.dataset.storage !== 'off') {
    const key = `sa:${tag.src}:${tag.dataset.project}:dev`;
    const nav = performance.getEntriesByType('navigation')[0] as
      PerformanceNavigationTiming | undefined;
    try {
      if (
        !channel &&
        (document.referrer.startsWith(location.origin + '/') ||
          nav?.type === 'reload' ||
          nav?.type === 'back_forward')
      )
        dev = sessionStorage.getItem(key) === 'true';
      sessionStorage.setItem(key, String(dev));
    } catch {
      /* Only explicit URLs can choose dev without storage. */
    }
  }
  const sdk = document.createElement('script');
  Object.assign(sdk.dataset, tag.dataset);
  if (dev && tag.dataset.devProject) sdk.dataset.project = tag.dataset.devProject;
  sdk.src = new URL(dev && tag.dataset.devProject ? '/dev.js' : '/v1.js', tag.src).href;
  sdk.nonce = tag.nonce;
  document.head.append(sdk);
}
