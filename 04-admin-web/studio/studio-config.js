globalThis.__FAI_CONFIG__ = Object.assign({
  apiBaseUrl: '',
  adminApiBaseUrl: '',
  workbenchUrl: '/workbench',
  merchantUrl: '',
  platformUrl: '',
  authMode: location.protocol === 'http:' ? 'bearer' : 'cookie',
}, globalThis.__FAI_CONFIG__ || {});
