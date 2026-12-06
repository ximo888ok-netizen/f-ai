process.env.FAI_SERVICE_ROLE = 'admin-api';
process.env.FAI_SERVE_STUDIO ??= 'none';
process.env.WORKER_CONCURRENCY ??= '1';
await import('./server.js');
