globalThis.__FAI_CONFIG__ = Object.assign({
  apiBaseUrl: '',
  adminApiBaseUrl: '',
  workbenchUrl: ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) ? location.protocol + '//' + location.hostname + '/' : '',
  merchantUrl: '',
  platformUrl: '',
  authMode: location.protocol === 'http:' ? 'bearer' : 'cookie',
}, globalThis.__FAI_CONFIG__ || {});
