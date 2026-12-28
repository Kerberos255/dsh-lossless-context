import { defineConfig } from './plugin-settings/remote-config.js';
const integer=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
const ratio=v=>Number.isFinite(v)&&v>=0.1&&v<=0.95;
export const DEFAULT_SUMMARY_GUIDANCE='优先保留当前任务目标、项目与文件路径、版本和配置键、错误症状及已验证结果、关键决策与理由、未完成步骤及下一步。明确区分事实、计划、推测和已取消方案；同一事项有新进展时保留状态变化与时间，不要把旧“进行中”当作当前状态。保留必要的工具结果定位信息与原文检索线索，不能编造完成情况。';
const policyKeys=new Set(['provider','model','thresholdRatio','headroomTokens','retainTail','retainRatio','retainTokens','quoteRatio','quoteTokens','quoteBeforeSummary','includeFailedToolCalls','summarizationProvider','summarizationModel','maxTokens','minSummaryTokens','maxSummaryOmissions','summaryToolResultLimits','maxPressureFailures','maxOverflowRetries','compressionTimeoutMs','compressionMaxRetries']);
const nativePolicyKeys=new Set(['thresholdRatio','headroomTokens','retainTail','retainRatio','retainTokens','quoteRatio','quoteTokens','quoteBeforeSummary','includeFailedToolCalls','summarizationProvider','summarizationModel','maxTokens','minSummaryTokens','maxSummaryOmissions','summaryToolResultLimits','maxPressureFailures','maxOverflowRetries']);
export function policies(text){
 const value=JSON.parse(text);if(!Array.isArray(value)||value.length>100)throw new Error('model-policies-invalid');
 const seen=new Set();
 for(const p of value){if(!p||typeof p!=='object'||Array.isArray(p)||typeof p.provider!=='string'||typeof p.model!=='string'||!p.provider.trim()||!p.model.trim()||Object.keys(p).some(key=>!policyKeys.has(key)))throw new Error('model-policy-invalid');
  const key=p.provider+'\0'+p.model;if(seen.has(key))throw new Error('model-policy-duplicate');seen.add(key);
  for(const [key,val]of Object.entries(p)){
   if(['provider','model','summarizationProvider','summarizationModel'].includes(key)){if(typeof val!=='string'||val.length>256)throw new Error('model-policy-string');}
   else if(['retainTail','quoteBeforeSummary','includeFailedToolCalls'].includes(key)){if(typeof val!=='boolean')throw new Error('model-policy-boolean');}
   else if(key==='summaryToolResultLimits'){if(!val||typeof val!=='object'||Array.isArray(val))throw new Error('model-policy-object');}
   else if(key.endsWith('Ratio')){if(!Number.isFinite(val)||val<=0||val>=1)throw new Error('model-policy-ratio');}
   else if(!integer(val,key==='maxTokens'?1:0,1048576))throw new Error('model-policy-integer');
  }
  if(p.retainRatio!==undefined&&p.retainTokens!==undefined)throw new Error('model-policy-retention');
  if((p.summarizationProvider===undefined)!==(p.summarizationModel===undefined)||!!p.summarizationProvider?.trim()!==!!p.summarizationModel?.trim())throw new Error('model-policy-summary-pair');
 }
 return value;
}
const defaults={enabled:true,automatic:true,compressionTiming:'after-turn',thresholdRatio:0.8,headroomMode:'auto',headroomTokens:65536,retainRatio:0.16,retainTokens:0,leafChunkTokens:24000,condenseFanout:8,summaryConcurrency:3,leafTargetTokens:2400,condensedTargetTokens:2000,summaryMaxTokens:0,summaryGuidance:DEFAULT_SUMMARY_GUIDANCE,summaryRetryMaxTokens:0,summaryRetries:2,compressionTimeoutMs:240000,compressionMaxRetries:1,summaryModel:{provider:'',model:''},modelPoliciesJson:'[]',deferred:true,deferredRatio:0.75,recall:true,promptAwareRecall:true,maxRecallChars:16000,largeFileCharsThreshold:60000,maxIndexedChars:32768,rotationMode:'auto',rotationFileMiB:20,rotationEventLimit:10000};
export const schema=defineConfig(defaults,{
 compressionTiming:v=>['after-turn','during-turn'].includes(v),thresholdRatio:ratio,headroomMode:v=>['auto','fixed'].includes(v),headroomTokens:v=>integer(v,0,1048576),retainRatio:(v,c)=>Number.isFinite(v)&&v>0&&v<c.thresholdRatio,retainTokens:v=>integer(v,0,1048576),leafChunkTokens:v=>integer(v,512,131072),condenseFanout:v=>integer(v,2,16),summaryConcurrency:v=>integer(v,1,3),leafTargetTokens:v=>integer(v,128,16384),condensedTargetTokens:v=>integer(v,128,16384),summaryMaxTokens:v=>integer(v,0,1048576),summaryGuidance:v=>typeof v==='string'&&v.length<=3000,summaryRetryMaxTokens:v=>integer(v,0,1048576),summaryRetries:v=>integer(v,0,3),compressionTimeoutMs:v=>integer(v,1000,600000),compressionMaxRetries:v=>integer(v,0,3),
 summaryModel:v=>v!==null&&!Array.isArray(v)&&Object.keys(v).length===2&&Object.hasOwn(v,'provider')&&Object.hasOwn(v,'model')&&typeof v.provider==='string'&&typeof v.model==='string'&&v.provider.length<=256&&v.model.length<=256&&!!v.provider.trim()===!!v.model.trim(),modelPoliciesJson:(v,c)=>{try{for(const p of policies(v))if(p.retainTokens===undefined&&(p.retainRatio!==undefined||!c.retainTokens)&&(p.retainRatio??c.retainRatio)>=(p.thresholdRatio??c.thresholdRatio))return false;return true;}catch{return false;}},
 // The runtime caps deferred work at the effective compaction threshold.
 // Keeping this independent lets users lower thresholdRatio in one save.
 deferredRatio:ratio,maxRecallChars:v=>integer(v,1000,65536),maxIndexedChars:v=>integer(v,4096,131072),largeFileCharsThreshold:v=>integer(v,0,1000000),
 rotationMode:v=>['off','auto'].includes(v),rotationFileMiB:v=>integer(v,1,2048),rotationEventLimit:v=>integer(v,100,1000000),
});
export function nativeConfig(value){
 const modelPolicies=policies(value.modelPoliciesJson).map(policy=>{
  const target={provider:policy.provider,model:policy.model};
  for(const [key,val]of Object.entries(policy))if(nativePolicyKeys.has(key))target[key]=val;
  return target;
 });
 // DSH's base engine requires a positive maxTokens for validation; actual
 // summary requests use the configured cap or the model limit in summarize().
 const maxTokens=value.summaryMaxTokens>0?value.summaryMaxTokens:65536;
 // Return the complete resolved shape expected by DSH 0.4's BasicCompactionEngine.
 // LCM hot-reloads this.config from here without calling the unexported resolveConfig().
 return Object.freeze({
  thresholdRatio:value.thresholdRatio,
  headroomTokens:value.headroomTokens,
  retainTail:true,
  ...value.retainTokens>0?{retainTokens:value.retainTokens}:{retainRatio:value.retainRatio},
  quoteRatio:0.16,
  quoteTokens:32768,
  quoteBeforeSummary:false,
  includeFailedToolCalls:false,
  summarizationProvider:value.summaryModel.provider.trim(),
  summarizationModel:value.summaryModel.model.trim(),
  maxTokens,
  minSummaryTokens:Math.min(16384,maxTokens),
  maxSummaryOmissions:3,
  summaryToolResultLimits:{thresholdChars:2048,headChars:1536,tailChars:448},
  maxPressureFailures:3,
  maxOverflowRetries:1,
  modelPolicies,
  auto:true,
 });
}
