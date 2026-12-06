process.env.FAI_SERVICE_ROLE = 'user-api';
process.env.FAI_SERVE_STUDIO ??= 'none';
await import('./server.js');
