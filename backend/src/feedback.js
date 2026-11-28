import { row, rows } from './db.js';
import { ApiError, array, bool, choice, invalid, notFound, object, page, paginate, route, text, uuid } from './http.js';
import { audit } from './merchant-audit.js';

const tags = ['Workspace support'];
const feedback = '/v1/feedback';
const feedbackFields = {
  id: uuid, category: choice('issue','suggestion'), message: text(4000),
};
const stamp = {type:'string',format:'date-time'};
const feedbackRecord = object({ ...feedbackFields, createdAt:stamp, sharedWithMerchant:bool,
  merchantReply:{anyOf:[text(4000),{type:'null'}]}, repliedAt:{anyOf:[stamp,{type:'null'}]} });
const columns = 'id,category,message,created_at AS "createdAt",shared_with_merchant AS "sharedWithMerchant",merchant_reply AS "merchantReply",replied_at AS "repliedAt"';
const merchant = {tags, manager:true, enterprise:true};

export function registerFeedback(app, db) {
  route(app, 'GET', feedback, { tags, summary:'List feedback submitted by this workspace member', querystring:page,
    response: {200: object({items:array(feedbackRecord,100)})} }, async request => ({
    items:await rows(db,`SELECT ${columns} FROM workspace_feedback WHERE workspace_id=$1 AND account_id=$2
      ORDER BY created_at DESC,id LIMIT $3 OFFSET $4`,[request.context.workspaceId,request.context.accountId,...paginate(request.query)]),
  }));

  route(app, 'POST', feedback, { tags, summary:'Record feedback with explicit merchant visibility', body:object({...feedbackFields, sharedWithMerchant:bool}, Object.keys(feedbackFields)),
    response:{200:feedbackRecord,201:feedbackRecord} }, async (request,reply) => {
    const { workspaceId, accountId } = request.context;
    const { id,category } = request.body;
    const shared = request.body.sharedWithMerchant === true;
    if (shared && request.context.kind !== 'enterprise') throw invalid('只有企业工作区支持发送给商家');
    const message = request.body.message.trim();
    if (!message) throw invalid('Feedback cannot be blank');
    const key = [workspaceId, accountId,id];
    const inserted = await row(db,`INSERT INTO workspace_feedback(workspace_id,account_id,id,category,message,shared_with_merchant)
      VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING ${columns}`,[...key,category,message,shared]);
    if (inserted) {
      reply.code(201);
      return inserted;
    }
    const existing = await row(db,`SELECT ${columns} FROM workspace_feedback WHERE workspace_id=$1 AND account_id=$2 AND id=$3`,key);
    if (existing.category !== category || existing.message !== message || existing.sharedWithMerchant !== shared) {
      throw new ApiError(409,'FEEDBACK_CONFLICT','The feedback ID is already in use');
    }
    return existing;
  });

  const inbox = '/v1/merchant/feedback';
  route(app, 'GET', inbox, {...merchant, summary:'Read feedback explicitly sent to this merchant',
    querystring:object({...page.properties, state:choice('pending','replied')},[]),
    response:{200:object({items:array(object({...feedbackRecord.properties,memberId:uuid,memberName:text(100)}),100),hasMore:bool})}},
    async request => {
      const [limit,offset] = paginate(request.query);
      const items = await rows(db,`SELECT f.*, a.display_name AS "memberName" FROM
        (SELECT ${columns}, account_id AS "memberId" FROM workspace_feedback
         WHERE workspace_id=$1 AND shared_with_merchant AND ($2::boolean IS NULL OR (replied_at IS NOT NULL)=$2)
         ORDER BY created_at DESC,id,account_id LIMIT $3 OFFSET $4) f JOIN accounts a ON a.id=f."memberId"
        ORDER BY f."createdAt" DESC,f.id,f."memberId"`,[request.context.workspaceId,
          request.query.state ? request.query.state === 'replied' : null,limit+1,offset]);
      return {items:items.slice(0,limit),hasMore:items.length>limit};
    });
  route(app, 'PUT', inbox+'/:memberId/:id/reply', {...merchant, summary:'Reply to explicitly shared feedback',
    params:object({memberId:uuid,id:uuid}),body:object({message:text(4000)}),response:{200:feedbackRecord}},
    request => db.transaction(async tx => {
      const reply = request.body.message.trim();
      if (!reply) throw invalid('请填写回复');
      const key = [request.context.workspaceId, request.params.memberId, request.params.id];
      const where = 'workspace_id=$1 AND account_id=$2 AND id=$3 AND shared_with_merchant';
      const existing = await row(tx, 'SELECT '+columns+' FROM workspace_feedback WHERE '+where+' FOR UPDATE',key);
      if (!existing) throw notFound('Feedback');
      if (existing.merchantReply === reply) return existing;
      if (existing.merchantReply !== null) throw new ApiError(409,'FEEDBACK_REPLIED','已有管理员回复，请刷新查看');
      const updated = await row(tx,'UPDATE workspace_feedback SET merchant_reply=$4,replied_at=now() WHERE '+where+' RETURNING '+columns,[...key,reply]);
      await audit(tx,request,'workspace','feedback.replied',request.params.id,{memberId:request.params.memberId});
      return updated;
    }));
}
