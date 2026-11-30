import { createHash } from 'node:crypto';
import lexicon from './sales-content-lexicon.json' with { type:'json' };
import policy from './sales-content-policy.json' with { type:'json' };

const traditional = new Map('國国 級级 絕绝 對对 療疗 藥药 癒愈 銷销 險险 廠厂 賺赚 終终 優优 熱热 領领 價价 蘭兰 蘋苹 萬万 風风 無无 雙双 過过 豐丰 隨随 殺杀 際际 極极 證证 質质 時时 總总 狀状 穩稳 頂顶 虧亏 單单 萊莱 達达 麗丽 鷗鸥'.split(' ').map(pair=>Array.from(pair)));
export function fold(value) {
  return value.normalize('NFKC').toLowerCase().replace(/\p{Script=Han}/gu,char=>traditional.get(char) ?? char);
}

const compact=value=>fold(value).replace(/[^\p{L}\p{N}%]/gu,'');
const wordForm=value=>fold(value).normalize('NFD').replace(/\p{M}/gu,'').replace(/[\p{P}\p{Z}]+/gu,' ').trim();
function match(normalized,word) {
  if (/[a-z]/i.test(word) && !/\p{Script=Han}/u.test(word)) {
    return new RegExp('(^|[^a-z0-9])'+RegExp.escape(wordForm(word))+'([^a-z0-9]|$)','i').test(normalized.words);
  }
  const term=compact(word);
  return Boolean(term && normalized.compact.includes(term));
}

export function compliance(text, brands = [], forbidden = []) {
  const hits=[];
  const normalized={compact:compact(text),words:wordForm(text)};
  const add=(words,level,reason)=>words.filter(word=>match(normalized,word)).forEach(word=>{
    if (!hits.some(hit=>hit.word===word)) hits.push({word,level,reason});
  });
  add(lexicon.extreme,'A','extreme');
  add(lexicon.forbidden,'A','prohibited');
  add(forbidden,'A','workspace_rule');
  for (const aliases of lexicon.brands) {
    if (aliases.some(alias=>brands.some(brand=>wordForm(brand)===wordForm(alias)))) continue;
    add(aliases,'A','unauthorized_brand');
  }
  add(Object.keys(lexicon.rewrite),'B','rewrite');
  const severity=hits.some(hit=>hit.level==='A')?'A':hits.length?'B':'none';
  return {severity,hits,score:Math.max(0,1-hits.reduce((sum,hit)=>sum+(hit.level==='A'?1:0.3),0)),
    suggestions:hits.filter(hit=>hit.level==='B').map(({word})=>({word,replacement:lexicon.rewrite[word]}))};
}

export function rewriteCopy(text, review) {
  let result=text.normalize('NFKC').replace(/\p{Script=Han}/gu,char=>traditional.get(char) ?? char);
  for (const {word,replacement} of review.suggestions) {
    const split=Array.from(word).map(char=>RegExp.escape(char)).join('[\\s\\p{P}]*');
    result=result.replace(new RegExp(split,'gu'),()=>replacement);
  }
  return result;
}

export function lexiconInfo() {
  return {version:lexicon.version,counts:{extreme:lexicon.extreme.length,prohibited:lexicon.forbidden.length,
    brands:lexicon.brands.flat().length,rewrite:Object.keys(lexicon.rewrite).length}};
}

export function grams(text) {
  const points=Array.from(compact(text));
  if (!points.length) return new Set();
  const length=Math.min(points.length,policy.copy.ngram);
  return new Set(Array.from({length:points.length-length+1},(_,i)=>points.slice(i,i+length).join('')));
}

export function similarity(left,right) {
  let common=0;
  for (const value of left) if (right.has(value)) common++;
  return common/(left.size+right.size-common || 1);
}

export function fingerprint(values) {
  const sum=new Int32Array(64);
  for (const gram of values) {
    const hash=createHash('sha256').update(gram).digest().readBigUInt64BE();
    for (let bit=0;bit<64;bit++) sum[bit]+=hash & (1n<<BigInt(bit))?1:-1;
  }
  return sum.reduce((hash,n,i)=>hash | (n>0?1n<<BigInt(i):0n),0n);
}

export function near(left,right) {
  let remaining=left^right;
  for (let i=0;i<policy.copy.hammingDistance && remaining;i++) remaining&=remaining-1n;
  return remaining===0n;
}
