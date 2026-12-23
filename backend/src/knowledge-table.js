import { ApiError, invalid, object, route, text, uuid, choice, array } from './http.js';
import { rows } from './db.js';
import { documentVisible } from './knowledge-access-policy.js';
import { currentDocument } from './knowledge-retrieval.js';

const normalize = s => String(s).normalize('NFKC').trim().toLowerCase();
const operations = ['lookup','sum','avg','count','min','max','margin'];
const field = text(120);
const filter = object({column:field,value:text(200)});
const opMap = {毛利率:'margin',平均:'avg',合计:'sum',总和:'sum',求和:'sum',最大:'max',最高:'max',最小:'min',最低:'min',多少行:'count',数量统计:'count'};

// The parser can select known columns and fixed arithmetic only. The user's
// question, spreadsheet cells and headings never become SQL, JS or formulas.
function queryPlan(body,records) {
  const example=records[0].cells;
  const names=Object.keys(example);
  if(!names.length || records.some(r=>Object.keys(r.cells).length!==names.length || names.some(n=>!Object.hasOwn(r.cells,n))))
    throw invalid('表头不一致，请限定工作表。');
  const q=normalize(body.question??'');
  const operation=body.operation??Object.entries(opMap).find(([token])=>q.includes(token))?.[1]??'lookup';
  const filters=body.filters?.slice()??[];
  if(q && !filters.length) {
    const found=new Map();
    for(const name of names) {
      const candidates=new Map();
      for(const r of records){
        const value=r.cells[name], v=normalize(value);
        if(!v || /^[\d.]+$/.test(v) && !q.includes(normalize(name)+v))continue;
        const at=q.indexOf(v);
        if(at<0 || (/[0-9a-z]/.test(v[0]) && /[0-9a-z]/.test(q[at-1]??'')) ||
          (/[0-9a-z]/.test(v.at(-1)) && /[0-9a-z]/.test(q[at+v.length]??'')))continue;
        candidates.set(v,value);
      }
      const ordered=[...candidates].sort(([a],[b])=>b.length-a.length);
      if(ordered.some(([v])=>!ordered[0][0].includes(v)))throw invalid('匹配到多个条件，请明确指定筛选值。');
      if(ordered.length)found.set(name,ordered[0][1]);
    }
    for(const [column,value] of found)filters.push({column,value});
  }
  let residual=q;
  const recognized=[...filters.map(f=>normalize(f.value)),...names.map(normalize)].sort((a,b)=>b.length-a.length);
  for(const token of recognized)if(token)residual=residual.replaceAll(token,' ');
  if(/[a-z0-9]/.test(residual))throw invalid('未能确认型号或规格，请明确填写筛选条件。');
  const mentioned=names.filter(n=>q.includes(normalize(n))&&!filters.some(f=>f.column===n));
  const column=body.column??(mentioned.length===1?mentioned[0]:null);
  const cost=body.costColumn??names.find(n=>/^(成本价?|进价|采购价)$/.test(n));
  const price=body.priceColumn??names.find(n=>/^(售价|销售价|零售价|单价)$/.test(n));
  if(filters.some(f=>!names.includes(f.column)) || (column&&!names.includes(column)) ||
      (operation==='margin' && (!names.includes(cost)||!names.includes(price)||cost===price)) ||
      (!['lookup','count','margin'].includes(operation)&&!column))
    throw invalid('无法确认计算字段，请指定现有列名。');
  return {operation,column,cost,price,filters};
}

function number(value){
  const raw=normalize(value).replace(/^[¥￥]\s*/,'').replace(/元$/,'');
  if(!/^-?\d{1,10}(?:\.\d{1,6})?$/.test(raw))throw invalid('所选行存在空值、公式或非数值，无法可靠计算。');
  return Number(raw);
}

export function computeTable(body,records){
  if(!records.length)throw invalid('没有可用的结构化行，请先导入并发布表格。');
  const {operation,column,cost,price,filters}=queryPlan(body,records);
  const chosen=records.filter(r=>filters.every(f=>normalize(r.cells[f.column])===normalize(f.value)));
  if(!chosen.length)return {status:'empty',count:0,items:[]};
  if(operation==='margin'&&chosen.length!==1)throw invalid('请先将商品和规格限定到唯一一行。');
  const values=['margin','count','lookup'].includes(operation)?[]:chosen.map(r=>number(r.cells[column]));
  let value;
  if(operation==='margin'){
    const p=number(chosen[0].cells[price]);
    if(p<=0)throw invalid('售价必须大于零。');
    value=(p-number(chosen[0].cells[cost]))/p*100;
  }else if(operation==='count')value=chosen.length;
  else if(operation==='sum'||operation==='avg')value=values.reduce((a,b)=>a+b,0)/(operation==='avg'?values.length:1);
  else if(operation==='max')value=Math.max(...values);
  else if(operation==='min')value=Math.min(...values);
  return {status:'answered',operation,column,filters,count:chosen.length,
    ...(value===undefined?{}:{value:Number(value.toFixed(6))}),...(operation==='margin'?{unit:'%',costColumn:cost,priceColumn:price}:{}),
    items:chosen.slice(0,50),truncated:chosen.length>50};
}

export function registerTable(app,db) {
  route(app,'POST','/v1/knowledge/table/query',{tags:['Knowledge'],accountRateLimit:20,
    summary:'Filter authorized sheet rows and compute a bounded aggregate with cell references',
    body:object({documentId:uuid,sheet:field,question:text(300),filters:array(filter,12),operation:choice(...operations),
      column:field,priceColumn:field,costColumn:field},['documentId'])},async request=>{
    const {workspaceId,accountId}=request.context;
    const {documentId,sheet}=request.body;
    const matches=await rows(db,`SELECT d.id AS "documentId", d.revision,c.ordinal,c.source FROM documents d
      JOIN document_chunks c ON c.document_id=d.id
      WHERE d.workspace_id=$1 AND d.id=$3 AND ${currentDocument} AND ${documentVisible('d','$2')}
      AND c.source ? 'cells' AND (c.source->>'start')::int=0 AND ($4::text IS NULL OR c.source->>'sheet'=$4)
      ORDER BY c.ordinal LIMIT 5001`,[workspaceId,accountId,documentId,sheet??null]);
    if(new Set(matches.map(m=>m.source.sheet)).size>1)throw invalid('存在多个工作表，请指定工作表名称。');
    if(matches.length>5000)throw new ApiError(413,'SHEET_TOO_BIG','请拆分后计算。');
    return computeTable(request.body,matches.map(({documentId,revision,ordinal,source})=>({
      documentId,revision,ordinal,sheet:source.sheet,row:source.row,cells:source.cells,
    })));
  });
}
