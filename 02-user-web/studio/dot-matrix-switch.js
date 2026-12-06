/* Keep the native material buttons available until the interactive switch loads. */
(() => {
  const mount = () => import('./dot-matrix/mount.js').then(module => module.mountMaterialSwitches());
  if (document.readyState === 'complete') mount();
  else document.addEventListener('DOMContentLoaded', mount, { once: true });
})();
