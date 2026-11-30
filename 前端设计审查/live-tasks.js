export { downloadAsset } from './live-files.js';

const creationPage = name => async ctx => {
  const module = await import('./live-task-create.js');
  if (ctx.active()) await module[name](ctx);
};
const recordPage = name => async ctx => {
  const module = await import('./live-task-records.js');
  if (ctx.active()) await module[name](ctx);
};
const catalogPage = name => async ctx => {
  const module = await import('./live-catalog.js');
  if (ctx.active()) await module[name](ctx);
};

export const taskPages = {
  library:catalogPage('library'), manager:catalogPage('manager'),
  create:creationPage('create'), conversation:creationPage('conversation'),
  tasks:recordPage('tasks'), schedules:recordPage('schedules'), shops:recordPage('shops'),
};
