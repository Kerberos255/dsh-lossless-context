window.__ModuleLoader__.load({ id: 'dsh-lossless-context', factory: require => {
const React = require('react');
// BEGIN GENERATED PLUGIN SETTINGS
// Embedded by build.mjs. React and the official Connection are provided by DSH.
const { Switch: DshSwitch, Button: DshButton } = require('@deepseek-ai/dsh-client-ui-primitives');
function createConfigScope(connection, endpoint) {
  let state = { status: 'loading', writable: connection.isLoopback !== false }, closed = false, serial = 0, saving = false;
  const listeners = new Set(), requests = new Set();
  const publish = next => { if (!closed) { state = next; for (const fn of listeners) fn(); } };
  const call = async (method, args) => {
    if (closed) throw new Error('插件已停用');
    const abort = new AbortController(); requests.add(abort);
    const timeout = setTimeout(() => abort.abort(), 15000);
    try {
      const result = await connection.rpc.call('/api', endpoint + '/' + method, { args }, abort.signal);
      if (!result.ok) throw Object.assign(new Error(result.error?.message || result.error?.code || '请求失败'), { code: result.error?.code });
      return result.value;
    } finally { clearTimeout(timeout); requests.delete(abort); }
  };
  const accept = value => publish({ ...value, status: 'ready', writable: connection.isLoopback !== false, requestError: '' });
  const scope = {
    getSnapshot: () => state,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    async reload() {
      const sequence = ++serial;
      try { const value = await call('getConfig', {}); if (sequence === serial) accept(value); return value; }
      catch (error) { if (sequence === serial) publish({ ...state, requestError: error.message }); throw error; }
    },
    async update(value, revision = state.revision) {
      if (saving) throw new Error('正在保存，请稍候');
      saving = true; ++serial;
      try { const result = await call('setConfig', { value, revision }); accept(result); return result; }
      finally { saving = false; }
    },
    set(key, value) { return scope.update({ ...state.value, [key]: value }); },
    call,
    async runAction() { const result = await call('runAction', {}); accept(result); return result; },
    close() { closed = true; ++serial; for (const abort of requests) abort.abort(); listeners.clear(); },
  };
  return scope;
}
function useFileConfig(scope) {
  return React.useSyncExternalStore(scope.subscribe, scope.getSnapshot, scope.getSnapshot);
}
const configValue=(value,key)=>key.split('.').reduce((current,part)=>current?.[part],value);
const configChange=(value,key,next)=>{
  const [head,...tail]=key.split('.');
  return {...value,[head]:tail.length?configChange(value[head],tail.join('.'),next):next};
};
function ModelPicker({ scope, kind='chat', provider, model, disabled, label, emptyLabel, onChange }) {
  const e=React.createElement, [catalog,setCatalog]=React.useState({groups:[]}), [error,setError]=React.useState('');
  React.useEffect(()=>{
    let active=true,sequence=0;
    const load=()=>{const current=++sequence;scope.call('modelCatalog',{kind}).then(value=>{if(active&&current===sequence){setCatalog(value);setError('');}}).catch(failure=>{if(active&&current===sequence)setError(failure.message);});};
    load();window.addEventListener('focus',load);return()=>{active=false;window.removeEventListener('focus',load);};
  },[scope,kind]);
  const encode=(provider,model)=>JSON.stringify([provider,model]),value=encode(provider||'',model||'');
  const known=catalog.groups.some(group=>group.models.some(entry=>group.id===provider&&entry.id===model));
  return e('div',null,e('select',{'aria-label':label,value,disabled,onChange:event=>{const [provider,model]=JSON.parse(event.target.value);onChange({provider,model});}},
    e('option',{value:encode('','')},emptyLabel || (kind==='embedding'?'词语检索（不使用向量模型）':'继承 DSH 默认模型')),
    provider&&model&&!known?e('option',{value},`${provider} / ${model}（当前配置）`):null,
    catalog.groups.map(group=>e('optgroup',{key:group.id,label:group.name||group.id},group.models.map(entry=>e('option',{key:entry.id,value:encode(group.id,entry.id)},entry.name||entry.id))))),
    error?e('small',{role:'status'},'模型目录暂不可用：'+error):kind==='embedding'&&!catalog.groups.length?e('small',null,'尚未注册向量模型。'):null);
}
function RolePicker({scope,value,disabled,label,onChange}) {
  const e=React.createElement,[catalog,setCatalog]=React.useState({available:false,roles:[]}),[error,setError]=React.useState('');
  React.useEffect(()=>{
    let active=true,sequence=0;
    const load=()=>{const current=++sequence;scope.call('roleCatalog',{}).then(result=>{if(active&&current===sequence){setCatalog(result);setError('');}}).catch(failure=>{if(active&&current===sequence)setError(failure.message);});};
    load();window.addEventListener('focus',load);
    return()=>{active=false;window.removeEventListener('focus',load);};
  },[scope]);
  const known=catalog.roles.some(role=>role.preset===value);
  return e('div',null,e('select',{'aria-label':label,value,disabled,onChange:event=>onChange(event.target.value)},
    e('option',{value:''},'自动关联预设与工作区（兼容原配置）'),
    value&&!known?e('option',{value},value+'（当前角色不可用）'):null,
    catalog.roles.map(role=>e('option',{key:role.preset,value:role.preset},role.name+' · '+(role.workspaceTitle||role.preset)))),
    error?e('small',{role:'status'},'角色目录读取失败：'+error):!catalog.available?e('small',null,'指令文件与角色插件不可用；原路径配置仍可使用。'):null);
}
function FileConfigPage({ scope, title, description, fields, actionLabel, credentialApi, credentials, credentialTitle='凭证', credentialsFirst=false }) {
  const e = React.createElement, snapshot = useFileConfig(scope);
  const [editor, setEditor] = React.useState({ base: null, draft: null, error: '', saved: false });
  const [busy, setBusy] = React.useState(false);
  const busyRef = React.useRef(false), alive = React.useRef(false);
  const dirty = !!editor.base && JSON.stringify(editor.draft) !== JSON.stringify(editor.base.value);
  const external = !!editor.base && snapshot.revision !== editor.base.revision;
  React.useEffect(() => {
    if (snapshot.status !== 'ready') return;
    setEditor(previous => !previous.base || (!busyRef.current && JSON.stringify(previous.draft) === JSON.stringify(previous.base.value))
      ? { base: snapshot, draft: structuredClone(snapshot.value), error: '', saved: previous.saved } : previous);
  }, [snapshot]);
  React.useEffect(() => {
    alive.current = true;
    let reloading = false;
    const reload = () => {
      if (busyRef.current || reloading) return;
      reloading = true;
      void scope.reload().catch(() => {}).finally(() => { reloading = false; });
    };
    reload(); window.addEventListener('focus', reload);
    const interval = actionLabel ? setInterval(() => { if (document.visibilityState !== 'hidden') reload(); }, 2000) : null;
    return () => { alive.current = false; window.removeEventListener('focus', reload); if (interval) clearInterval(interval); };
  }, [scope, actionLabel]);
  const work = async operation => {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true);
    try { await operation(); }
    catch (error) { if (alive.current) setEditor(previous => ({ ...previous, error: error.message, errorCode: error.code, saved: false })); }
    finally { busyRef.current = false; if (alive.current) setBusy(false); }
  };
  const replace = result => { if (alive.current) setEditor({ base: result, draft: structuredClone(result.value), error: '', saved: false }); };
  const change = (key, value) => setEditor(previous => ({ ...previous, draft: configChange(previous.draft,key,value), error: '', errorCode: '', saved: false }));
  const disabled = busy || !snapshot.writable || !editor.draft;
  const field = spec => {
    const value = configValue(editor.draft,spec.key), id = 'dsh-config-' + spec.key;
    const common = { id, disabled: disabled || spec.disabled, 'aria-label': spec.label };
    let input;
    if (spec.type === 'credential') return e('div',{className:'dpc-field dpc-credential',key:spec.key},
      e('div',{className:'dpc-label'},e('span',null,spec.label),e('small',null,'独立保存到 DSH 凭证管理，不会写入渠道配置文件。')),
      e('div',{className:'dpc-control'},credentialApi&&credentials&&snapshot.value
        ?e(CredentialsPage,{api:credentialApi,refs:credentials(snapshot.value),writable:snapshot.writable,title:spec.label,inline:true})
        :e('small',null,'凭证服务暂不可用')));
    if (spec.type === 'readonly') input = e('div', { className: 'dpc-status', id }, snapshot.details?.[spec.detail] ?? spec.placeholder ?? '—');
    else if (spec.type === 'boolean') input = e(DshSwitch, { label: spec.label, disabled: common.disabled, checked: value, onChange: next => change(spec.key, next) });
    else if (spec.type === 'multiline') {
      const editor=e('textarea', {...common,rows:5,value,onChange:event=>change(spec.key,event.target.value)});
      input=spec.defaultValue===undefined?editor:e('div',{className:'dpc-prompt-editor'},editor,
        e(DshButton,{type:'button',variant:'ghost',size:'sm',disabled:common.disabled||value===spec.defaultValue,
          onClick:()=>change(spec.key,spec.defaultValue)},'恢复默认'));
    }
    else if (spec.type === 'list') input = e('textarea', {...common, rows: Math.max(3,Math.min(8,value.length+1)), value:editor.listText?.[spec.key]??value.join('\n'),
      onChange:event=>{const text=event.target.value;setEditor(previous=>({...previous,draft:configChange(previous.draft,spec.key,text.split(/[\n,]/).map(item=>item.trim()).filter(Boolean)),listText:{...previous.listText,[spec.key]:text},error:'',errorCode:'',saved:false}));} });
    else if (spec.type === 'role') input = e(RolePicker,{scope,value,disabled:common.disabled,label:spec.label,onChange:next=>change(spec.key,next)});
    else if (spec.type === 'model') input = e(ModelPicker,{scope,kind:spec.kind,provider:configValue(editor.draft,spec.providerKey),model:value,emptyLabel:spec.emptyLabel,disabled:common.disabled,label:spec.label,onChange:selection=>setEditor(previous=>({...previous,draft:configChange(configChange(previous.draft,spec.providerKey,selection.provider),spec.key,selection.model),error:'',errorCode:'',saved:false}))});
    else if (spec.type === 'select') input = e('select', { ...common, value, onChange: event => change(spec.key, spec.numeric ? Number(event.target.value) : event.target.value) }, spec.options.map(([key, label]) => e('option', { key, value: key }, label)));
    else if (spec.type === 'order' || spec.type === 'providers') input = e('ol', { className: 'dpc-order' }, value.map((key, index) => e('li', { key },
      e('span', { className: 'dpc-rank', 'aria-hidden': true }, index + 1), e('span', { className: 'dpc-provider-name' }, spec.labels[key] || key),
      spec.type === 'providers' ? e(DshSwitch, { label: '启用 ' + (spec.labels[key] || key), checked: editor.draft.enabledProviders.includes(key), disabled,
        onChange: next => change('enabledProviders', next ? [...editor.draft.enabledProviders, key] : editor.draft.enabledProviders.filter(item => item !== key)) }) : null,
      e('div', { className: 'dpc-order-actions' }, ...[-1, 1].map(delta => e(DshButton, {
        key: delta, type: 'button', disabled: disabled || index + delta < 0 || index + delta >= value.length,
        variant: 'ghost', size: 'sm', className: 'dpc-arrow', title: delta < 0 ? '上移' : '下移',
        'aria-label': (delta < 0 ? '上移 ' : '下移 ') + (spec.labels[key] || key),
        onClick: () => { const next = [...value]; [next[index], next[index + delta]] = [next[index + delta], next[index]]; change(spec.key, next); },
      }, e('svg', { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, 'aria-hidden': true },
        e('path', { d: delta < 0 ? 'm6 15 6-6 6 6' : 'm6 9 6 6 6-6' }))))))));
    else if (spec.type === 'choices') input = e('div', null, Object.entries(spec.labels).map(([key, label]) => e('label', { className: 'dpc-choice', key }, e('input', {
      type: 'checkbox', checked: value.includes(key), disabled, onChange: event => change(spec.key, event.target.checked ? [...value, key] : value.filter(x => x !== key)),
    }), ' ', label)));
    else input = e('input', { ...common, type: spec.type === 'number' ? 'number' : 'text', value,
      min: spec.min, max: spec.max, step: spec.step ?? 1,
      onChange: event => change(spec.key, spec.type === 'number' ? Number(event.target.value) : event.target.value),
    });
    return e('div', { className: 'dpc-field dpc-' + spec.type, key: spec.key },
      e('div', { className: 'dpc-label' }, e('label', { htmlFor: spec.type === 'boolean' ? undefined : id }, spec.label), spec.help ? e('small', null, spec.help) : null, spec.emptyHelp&&Array.isArray(value)&&!value.length?e('small',null,spec.emptyHelp):null),
      e('div', { className: 'dpc-control' }, input));
  };
  const visible=spec=>!spec.when||(Array.isArray(spec.when)?spec.when:[spec.when]).some(condition=>Object.entries(condition).every(([key,value])=>configValue(editor.draft,key)===value));
  const grouped=advanced=>{
    const groups=[];
    for(const spec of fields.filter(spec=>!!spec.advanced===advanced&&visible(spec))){
      if(!groups.length||groups.at(-1).title!==(spec.group||''))groups.push({title:spec.group||'',fields:[]});
      groups.at(-1).fields.push(spec);
    }
    const items=specs=>{
      const result=[];
      for(let index=0;index<specs.length;){
        const spec=specs[index];
        if(!spec.fold){result.push(field(spec));index++;continue;}
        let end=index+1;
        while(end<specs.length&&specs[end].fold===spec.fold)end++;
        result.push(e('details',{className:'dpc-fold',key:'fold-'+spec.key},
          e('summary',null,spec.fold),...specs.slice(index,end).map(field)));
        index=end;
      }
      return result;
    };
    return groups.map((group,index)=>e('section',{className:'dpc-group',key:index},group.title?e('h4',null,group.title):null,items(group.fields)));
  };
  const embeddedCredentials=fields.some(spec=>spec.type==='credential');
  const credentialView=!embeddedCredentials&&credentialApi&&credentials&&snapshot.value?e(CredentialsPage,{api:credentialApi,refs:credentials(snapshot.value),writable:snapshot.writable,title:credentialTitle,expanded:credentialsFirst}):null;
  const reloadNeeded = external || snapshot.requestError || editor.errorCode?.includes('conflict');
  return e('form', { className: 'dpc-page', 'aria-label': title, onSubmit: event => { event.preventDefault(); if (disabled || external || (!dirty && !snapshot.error)) return;
    void work(async () => { const result = await scope.update(editor.draft, editor.base.revision); replace(result); if (alive.current) setEditor(previous => ({ ...previous, saved: true })); });
  } },credentialsFirst?credentialView:null,editor.draft?grouped(false):e('p',null,'正在读取配置…'),
    editor.draft&&fields.some(spec=>spec.advanced&&visible(spec))?e('details',{className:'dpc-advanced'},e('summary',null,'高级设置'),grouped(true)):null,
    snapshot.error ? e('p', { role: 'alert' }, '文件有误，运行时保留上一次有效设置。', snapshot.error.message, '；保存可修复文件。') : null,
    external ? e('p', { role: 'alert' }, '配置已被其他页面或文件编辑修改。重新载入后再保存，可避免覆盖外部修改。') : null,
    editor.error || snapshot.requestError ? e('p', { role: 'alert' }, editor.error || snapshot.requestError) : null,
    e('div', { className: 'dpc-actions' }, e(DshButton, { type: 'submit', variant: 'primary', disabled: disabled || external || (!dirty && !snapshot.error) }, busy ? '处理中…' : '保存'),
      reloadNeeded ? e(DshButton, { type: 'button', variant: 'outline', disabled: busy, onClick: () => void work(async () => replace(await scope.reload())) }, dirty ? '放弃草稿并重新载入' : '重新载入') : null,
      actionLabel ? e(DshButton, { type: 'button', variant: 'outline', disabled: busy || !snapshot.writable, onClick: () => void work(async () => { await scope.runAction(); }) }, actionLabel) : null,
      e('span', { role: 'status' }, editor.saved ? '已保存并生效' : dirty ? '尚未保存' : '')),
    snapshot.details ? e('p', { role: 'status' }, snapshot.details.message) : null,
    e('p', { className: 'dpc-note' }, '保存后自动应用，后续操作使用新配置。'),
    snapshot.configFile ? e('details', { className: 'dpc-path' }, e('summary', null, '配置文件'), e('code', null, snapshot.configFile)) : null,
    credentialsFirst?null:credentialView,
  );
}
function CredentialsPage({ api, refs, writable, title, expanded=false, inline=false }) {
  const e = React.createElement;
  const [status, setStatus] = React.useState({}), [drafts, setDrafts] = React.useState({}), [busy, setBusy] = React.useState(false), [error, setError] = React.useState('');
  const alive = React.useRef(false), running = React.useRef(false);
  const identity = JSON.stringify(refs);
  React.useEffect(() => {
    let active = true;
    alive.current = true;
    void api.describe(Object.keys(refs)).then(result => {
      if (!active) return;
      if (!result.ok) throw new Error(result.error?.message || '读取凭证状态失败');
      setStatus(result.value);
    }).catch(reason => { if (active) setError(reason.message); });
    return () => { active = false; alive.current = false; };
  }, [api, identity]);
  const save = async (ref, clear) => {
    if (running.current || !writable) return; running.current = true; setBusy(true); setError('');
    try {
      const result = clear ? await api.unset(ref) : await api.set(ref, drafts[ref]);
      if (!result.ok) throw new Error(result.error?.message || '保存凭证失败');
      if (!alive.current) return;
      setDrafts(previous => ({ ...previous, [ref]: '' }));
      setStatus(previous => ({ ...previous, [ref]: { configured: !clear } }));
    } catch (reason) { if (alive.current) setError(reason.message); }
    finally { running.current = false; if (alive.current) setBusy(false); }
  };
  return e(inline?'div':expanded?'section':'details', { className: inline?'dpc-credentials-inline':'dpc-credentials' },
    inline?null:e(expanded?'h4':'summary', null, title), e('fieldset', { disabled: busy || !writable },
    inline?null:e('p', null, '密钥单独保存到 DSH 凭证管理；已有密钥只显示配置状态。'),
    Object.entries(refs).map(([ref, label]) => e('div', { className: inline?'dpc-inline-secret':'dpc-field', key: ref },
      inline?e('small',{role:'status'},status[ref]?.configured?'密钥已配置':'密钥未配置'):e('label', null, label, ' · ', ref),
      e('input', { type: 'password', autoComplete: 'new-password', 'aria-label': label + ' 密钥', value: drafts[ref] || '', placeholder: status[ref]?.configured ? '已配置；留空保持' : '未配置',
        onChange: event => setDrafts(previous => ({ ...previous, [ref]: event.target.value })) }),
      e('div', { className: 'dpc-actions' }, e(DshButton, { type: 'button', variant: 'outline', disabled: !drafts[ref], onClick: () => void save(ref, false) }, '保存密钥'),
        e(DshButton, { type: 'button', variant: 'ghost', disabled: !status[ref]?.configured, onClick: () => void save(ref, true) }, '清除密钥')))),
    error ? e('p', { role: 'alert' }, error) : null));
}
function installConfigPage(ctx, options) {
  const scope = createConfigScope(ctx.connection, options.endpoint);
  ctx.effect(() => {
    const refresh = () => { void scope.reload().catch(() => {}); };
    refresh(); window.addEventListener?.('focus', refresh);
    if (typeof document === 'undefined') return () => { window.removeEventListener?.('focus', refresh); scope.close(); };
    const style = document.createElement('style'); style.dataset.pluginConfig = options.packageName;
    style.textContent = `
      .dpc-page{max-width:760px;color:var(--dsw-alias-label-primary);font-size:14px}
      .dpc-page p,.dpc-page small{line-height:1.65;color:var(--dsw-alias-label-secondary)}
      .dpc-page [role=alert]{color:var(--dsw-alias-state-error-primary,#d64545)}
      .dpc-group+.dpc-group{margin-top:28px}.dpc-group h4{margin:0 0 8px;font-size:14px;font-weight:600}
      .dpc-fold{margin:12px 0 0;padding:12px 16px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px}
      .dpc-fold>summary{font-size:13px;font-weight:500;color:var(--dsw-alias-label-secondary)}
      .dpc-fold[open]>summary{margin-bottom:8px}.dpc-fold .dpc-field:last-child{border-bottom:0}
      .dpc-field{display:grid;grid-template-columns:minmax(180px,1fr) minmax(160px,280px);gap:24px;padding:18px 0;border-bottom:1px solid var(--dsw-alias-border-l2);align-items:center}
      .dpc-label label{line-height:22px;font-weight:500}.dpc-label small{display:block;margin-top:4px;font-size:12px}
      .dpc-control{min-width:0}.dpc-boolean .dpc-control{justify-self:end}
      .dpc-status{font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-tertiary);word-break:break-word;line-height:1.6}
      .dpc-field input:not([type=checkbox]),.dpc-field select,.dpc-field textarea{box-sizing:border-box;width:100%;padding:9px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-2);color:inherit;font:inherit}.dpc-field textarea{resize:vertical;line-height:1.6}
      .dpc-actions{display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-top:24px}
      .dpc-order{margin:0;padding:0;list-style:none;display:grid;gap:4px}.dpc-order li{display:flex;align-items:center;gap:12px;padding:10px 12px;border-radius:10px;background:var(--dsw-alias-bg-layer-2)}
      .dpc-rank{font-size:12px;color:var(--dsw-alias-label-tertiary);width:20px;text-align:center;font-variant-numeric:tabular-nums}.dpc-provider-name{flex:1}.dpc-order-actions{display:flex;gap:2px}.dpc-arrow{min-width:28px;padding:0!important}
      .dpc-providers,.dpc-order{grid-template-columns:1fr;gap:12px}.dpc-choice{display:inline-flex;gap:4px;margin:4px 12px 4px 0}
      .dpc-note{font-size:12px}.dpc-path{overflow-wrap:anywhere;margin-top:16px;color:var(--dsw-alias-label-tertiary);font-size:12px}.dpc-path code{display:block;margin-top:8px;user-select:text}
      .dpc-credentials{border-top:1px solid var(--dsw-alias-border-l2);margin-top:24px;padding-top:18px}.dpc-credentials fieldset{border:0;padding:0;min-width:0}.dpc-page summary{cursor:pointer;line-height:22px}
      .dpc-credentials:first-child{border-top:0;margin-top:0;padding-top:0;margin-bottom:28px}.dpc-credentials h4{margin:0;font-size:14px;font-weight:600}
      .dpc-advanced{margin-top:28px;padding:18px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px}.dpc-advanced>summary{font-weight:500}.dpc-advanced[open]>summary{margin-bottom:20px}
      .dpc-credentials .dpc-field{grid-template-columns:140px minmax(0,1fr) auto;gap:14px}.dpc-credentials .dpc-actions{margin:0}
      .dpc-credentials-inline fieldset{border:0;padding:0;margin:0;min-width:0}.dpc-inline-secret{display:grid;gap:8px}.dpc-inline-secret .dpc-actions{display:flex;flex-wrap:wrap;gap:8px;margin:0}.dpc-inline-secret .dpc-actions button{font-size:12px}
      .dpc-page :is(select,input,textarea):focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#4d6bfe);outline-offset:3px}
      [data-plugin-detail="${options.packageName}"] [data-plugin-rows]:has(>ul>[data-plugin-row]:only-child):not(:has([data-state=failed],[data-state=off])){display:none}
      @media(max-width:620px){.dpc-field,.dpc-credentials .dpc-field{grid-template-columns:1fr;gap:10px}.dpc-boolean{grid-template-columns:1fr auto;gap:20px}}
    `;
    document.head.appendChild(style);
    return () => { window.removeEventListener?.('focus', refresh); scope.close(); style.remove(); };
  });
  ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({ name: 'plugins.bundle.config', key: options.packageName },
    ({ view }) => view === 'summary' ? options.description : React.createElement(React.Fragment, null,
      options.panel ? React.createElement(options.panel, { scope, connection: ctx.connection }) : null,
      React.createElement(FileConfigPage, { ...options, scope }))));
  return scope;
}

// END GENERATED PLUGIN SETTINGS


return { inject: ['slots', 'connection'], apply(ctx) { installConfigPage(ctx, { ...{"rowId":"lossless-context-settings","endpoint":"losslessContext","standalone":true,"title":"无损上下文（LCM）","description":"使用原生压缩引擎分层整理上下文，保留原始会话并提供检索与展开。","fields":[{"key":"enabled","label":"使用 LCM","type":"boolean","help":"关闭时继续使用原生压缩策略；原始会话日志保留。"},{"key":"automatic","label":"自动压缩","type":"boolean"},{"key":"compressionTiming","label":"正式压缩时机","group":"压缩与模型预算","type":"select","options":[["after-turn","任务结束后（推荐）"],["during-turn","执行中按压力压缩（原生）"]],"help":"推荐模式：任务结束后执行正常压缩；原生维护暂忙时有限重试。执行中仅在上下文接近容量边界或模型已报溢出时紧急压缩。紧急预留采用有界输出预测，避免超大的模型输出硬上限导致提前触发；原生溢出恢复仍然保留。"},{"key":"thresholdRatio","label":"任务结束压缩触发比例","group":"压缩与模型预算","type":"number","min":0.1,"max":0.95,"step":"any","help":"按实际模型窗口、输出预留与安全余量计算；执行中的紧急压缩只在接近容量边界时触发。"},{"key":"headroomMode","label":"安全余量模式","group":"压缩与模型预算","type":"select","options":[["auto","按模型窗口自适应（推荐）"],["fixed","使用固定数值"]],"help":"自适应：取窗口的 10%，最多使用下面设置的余量上限；按模型显式覆盖仍优先。"},{"key":"headroomTokens","label":"安全余量／自动上限（token）","group":"压缩与模型预算","type":"number","help":"自适应模式为上限（默认 65536），固定模式直接使用这个值。","min":0,"max":1048576},{"key":"retainRatio","label":"保留最近原文的比例","group":"压缩与模型预算","type":"number","min":0.01,"max":0.5,"help":"按实际模型窗口扣除输出预留后的比例保留最近原文，由 DSH 0.4 原生 retainTail 执行；设置固定保留 Token 时优先按固定值。工具调用和结果不会拆开。","step":"any"},{"key":"retainTokens","label":"固定保留原文 token","group":"压缩与模型预算","type":"number","min":0,"max":1048576,"help":"0 使用上方比例；大于 0 时改用固定保留量，原生引擎保持完整工具配对。"},{"key":"leafChunkTokens","label":"单个叶摘要的原文预算","group":"摘要与索引","type":"number","min":512,"max":131072,"help":"默认 24000 Token。此项限制单个叶摘要读取的输入规模，不是摘要输出上限；实际分块还受摘要模型上下文窗口限制，工具调用与结果保持完整配对。"},{"key":"condenseFanout","label":"合并摘要数量","group":"摘要与索引","type":"number","min":2,"max":16},{"key":"summaryConcurrency","label":"摘要并发数","group":"摘要与索引","type":"number","min":1,"max":3,"help":"默认 3；叶摘要和同一层的合并摘要最多同时执行 3 个请求。遇到供应商限流可调至 1–2。原生压缩提交仍保持单事务。"},{"key":"leafTargetTokens","label":"叶摘要目标长度（token）","type":"number","group":"摘要与索引","advanced":false,"help":"提示模型把每个叶摘要写到这个长度左右。写得太长会撞上输出上限而被截断，太短会丢信息。默认 2400。"},{"key":"condensedTargetTokens","label":"合并摘要目标长度（token）","type":"number","group":"摘要与索引","advanced":false,"help":"提示模型把合并摘要写到这个长度左右。默认 2000。"},{"key":"summaryMaxTokens","label":"首次摘要输出上限（token，0 不限制）","group":"摘要与索引","type":"number","min":0,"max":1048576,"help":"默认 0：不限制，首次请求使用模型自身输出上限与剩余上下文允许的最大额度。填入固定值才会限制输出预算；截断内容仍不提交并按下项有限重试。"},{"key":"summaryRetries","label":"截断后最多重试次数","group":"摘要与索引","type":"number","min":0,"max":3,"help":"0 关闭重试。只重试 token 上限截断；每次增长输出预算，取消和其他错误直接返回。"},{"key":"summaryRetryMaxTokens","label":"重试增长上限（token，0 不限制）","group":"摘要与索引","type":"number","min":0,"max":1048576,"help":"默认 0：截断重试时允许增长到模型与上下文可用上限。填入固定值才限制增长上限；不高于首次上限时不增长，重试调用也会产生模型费用。"},{"key":"compressionTimeoutMs","label":"单次摘要请求超时（毫秒）","group":"摘要与索引","type":"number","min":1000,"max":600000,"help":"默认 240000（四分钟）。较大的 24K 输入块和合并摘要可能需要更长时间；超时会取消当前请求，但不能保证底层传输立即释放。"},{"key":"compressionMaxRetries","label":"传输／超时最多重试次数","group":"摘要与索引","type":"number","min":0,"max":3,"help":"默认重试一次；仅针对传输中断和摘要请求超时。模型正常输出截断由上方独立的重试次数控制。"},{"key":"summaryGuidance","label":"默认摘要质量提示词","group":"摘要与索引","type":"multiline","resetToDefault":true,"help":"用于叶摘要和合并摘要，只补充信息保留重点，原生压缩协议不受影响。","defaultValue":"优先保留当前任务目标、项目与文件路径、版本和配置键、错误症状及已验证结果、关键决策与理由、未完成步骤及下一步。明确区分事实、计划、推测和已取消方案；同一事项有新进展时保留状态变化与时间，不要把旧“进行中”当作当前状态。保留必要的工具结果定位信息与原文检索线索，不能编造完成情况。"},{"key":"summaryModel.model","providerKey":"summaryModel.provider","label":"摘要模型","group":"摘要与索引","type":"model","kind":"chat","emptyLabel":"跟随当前会话模型","help":"未指定时跟随当前会话模型；选择其他模型则用于摘要。"},{"key":"modelPoliciesJson","label":"按模型覆盖压缩策略","group":"摘要与索引","type":"multiline","help":"JSON 数组，例如 [{\"provider\":\"opencode-go\",\"model\":\"deepseek-v4.1-flash\",\"thresholdRatio\":0.75}]。"},{"key":"deferred","label":"空闲预备叶摘要（非正式压缩）","group":"空闲整理与检索","type":"boolean","help":"原生 maintenance 在实际压缩阈值之前预备最多两个叶摘要；新输入优先，预备不提交压缩。"},{"key":"deferredRatio","label":"空闲整理触发比例","group":"空闲整理与检索","type":"number","min":0.1,"max":0.95,"step":"any","help":"预备按此比例与实际压缩阈值减去一个叶分块的提前量取较小值；默认 0.75。"},{"key":"postTurnStatus","label":"最近任务后正式压缩","group":"空闲整理与检索","type":"readonly","detail":"postTurnStatus"},{"key":"warmStatus","label":"空闲预备运行状态","group":"空闲整理与检索","type":"readonly","detail":"warmStatus"},{"key":"warmBudgetStatus","label":"最近预备预算","group":"空闲整理与检索","type":"readonly","detail":"warmBudgetStatus"},{"key":"warmFailure","label":"最近预备错误码","group":"空闲整理与检索","type":"readonly","detail":"warmFailure"},{"key":"recall","label":"启用当前会话检索工具","group":"空闲整理与检索","type":"boolean"},{"key":"promptAwareRecall","label":"压缩后提供检索提示","group":"空闲整理与检索","type":"boolean","help":"提示模型按需检索原文，使用次数与返回长度都受限制。"},{"key":"maxRecallChars","label":"单次原文返回字符上限","group":"空闲整理与检索","type":"number","min":1000,"max":65536},{"key":"maxIndexedChars","label":"单事件索引字符上限","group":"空闲整理与检索","type":"number","min":4096,"max":131072,"help":"索引只存检索词和事件引用；超长原文可用 lcm_expand 分页读取。"},{"key":"rotationMode","label":"自动轮转","group":"自动轮转与交接","type":"select","options":[["auto","达到阈值后自动交接"],["off","关闭自动轮转"]],"help":"仅在会话轮次结束且空闲、身份核验及 Dream 归档均成功时创建并切换新会话；失败保留旧会话。"},{"key":"rotationFileMiB","label":"历史文件轮转阈值（MiB）","group":"自动轮转与交接","type":"number","min":1,"max":2048,"when":{"rotationMode":"auto"},"help":"默认 20 MiB。以原生 .zstd 文件的真实大小为准，不是模型上下文长度。"},{"key":"rotationEventLimit","label":"会话事件数轮转阈值","group":"自动轮转与交接","type":"number","min":100,"max":1000000,"when":{"rotationMode":"auto"},"help":"默认 10000 条；来自原生事件序号和 LCM 已索引游标，停用索引时历史事件数可能滞后。"},{"key":"rotationStatus","label":"自动轮转运行状态","group":"自动轮转与交接","type":"readonly","detail":"rotationStatus","help":"只有通过主人身份核验的私聊会话能自动切换；无法完成交接时保留旧历史。"},{"key":"rotationLargestMiB","label":"最大的历史文件","group":"自动轮转与交接","type":"readonly","detail":"rotationLargestMiB"},{"key":"rotationLargestEvents","label":"观察到的最多事件数","group":"自动轮转与交接","type":"readonly","detail":"rotationLargestEvents"}],"packageName":"dsh-lossless-context"},  }); } };
} });
