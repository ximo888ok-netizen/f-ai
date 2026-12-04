import { accessibleProject } from './merchant-projects.js';
import { ApiError, array, bool, choice, invalid, notFound, object, route, text, uuid } from './http.js';
import { row, rows } from './db.js';

export const groupColumn = 'CASE WHEN record_group_set THEN record_project_id ELSE project_id END';
export const recordFields = `record_title AS title, record_pinned AS pinned, record_archived_at AS "archivedAt",
  ${groupColumn} AS "groupProjectId"`;

export function registerTaskRecords(app, db) {
  route(app, 'PATCH', '/v1/tasks/:id/record', {
    tags:['Tasks'], summary:'Organize a personal task record', params:object({id:uuid}),
    body:object({title:text(160),pinned:bool,groupProjectId:{...uuid,type:['string','null']}},[]),
  }, request => db.transaction(async tx => {
    const {title,pinned,groupProjectId} = request.body;
    if (!Object.keys(request.body).length || title !== undefined && !title.trim()) throw invalid('Specify a task change');
    await accessibleProject(tx, request.context, groupProjectId, true, true);
    const result = await row(tx,`UPDATE tasks SET record_title=coalesce($4,record_title), record_pinned=coalesce($5,record_pinned),
      record_project_id=CASE WHEN $6 THEN $7 ELSE record_project_id END, record_group_set=record_group_set OR $6
      WHERE workspace_id=$1 AND account_id=$2 AND id=$3 AND record_deleted_at IS NULL
      RETURNING id, project_id AS "projectId", ` + recordFields,
      [request.context.workspaceId,request.context.accountId,request.params.id,title?.trim(),pinned,groupProjectId!==undefined,groupProjectId]);
    if (!result) throw notFound('Task');
    return result;
  }));

  route(app, 'POST', '/v1/tasks/records/batch', {
    tags:['Tasks'],summary:'Archive, restore or remove personal task records atomically',
    body:object({ids:{...array(uuid,100,1),uniqueItems:true},action:choice('archive','restore','delete')}),
  }, request => db.transaction(async tx => {
    const {ids,action} = request.body;
    const owned = await rows(tx,`SELECT id,state FROM tasks WHERE workspace_id=$1 AND account_id=$2 AND id=ANY($3::uuid[])
      AND record_deleted_at IS NULL ORDER BY id FOR UPDATE`,[request.context.workspaceId,request.context.accountId,ids]);
    if (owned.length !== ids.length) throw notFound('Task');
    if (action === 'delete' && owned.some(task => ['queued','running'].includes(task.state))) {
      throw new ApiError(409,'TASK_ACTIVE','Cancel or finish active tasks before deleting their records');
    }
    const update = {archive:'record_archived_at=coalesce(record_archived_at,now())',restore:'record_archived_at=NULL',
      delete:'record_deleted_at=now()'}[action];
    await tx.query('UPDATE tasks SET '+update+' WHERE id=ANY($1::uuid[])',[ids]);
    return {count:ids.length};
  }));
}
