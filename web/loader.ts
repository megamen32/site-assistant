export {};
const tag = document.currentScript;
if (tag instanceof HTMLScriptElement) {
  const dev = tag.dataset.devProject && new URLSearchParams(location.search).get('sa') === 'dev';
  const sdk = document.createElement('script');
  Object.assign(sdk.dataset, tag.dataset);
  if (dev) sdk.dataset.project = tag.dataset.devProject;
  sdk.src = new URL(dev ? '/dev.js' : '/v1.js', tag.src).href;
  sdk.nonce = tag.nonce;
  document.head.append(sdk);
}
