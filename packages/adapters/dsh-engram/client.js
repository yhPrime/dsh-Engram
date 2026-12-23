// plan: K8c-2 Client bundle: real sidebar/main slots, Host View JSON binding and minimal Controls commands.
window.__ModuleLoader__.load({
  id: 'dsh-engram',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const WORKBENCHES = [
      ['star-map', 'workbench.star-map'], ['knowledge-tree', 'workbench.knowledge-tree'], ['inbox', 'workbench.inbox'],
      ['skill-manager', 'workbench.skill-manager'], ['runtime-trace', 'workbench.runtime-trace'], ['controls', 'workbench.controls'],
    ];
    const messages = {
      en: {
        'workbench.star-map': 'Star map', 'workbench.knowledge-tree': 'Knowledge map', 'workbench.inbox': 'Inbox', 'workbench.skill-manager': 'Skills', 'workbench.runtime-trace': 'Runtime trace', 'workbench.controls': 'Controls',
        'shell.subtitle': 'Host-connected workbench shell.', 'view.loading': 'Loading View data…', 'view.loadFailed': 'View load failed: {error}', 'command.running': 'Command: {action}', 'command.accepted': 'Command accepted: {action}', 'command.failed': 'Command failed: {error}',
        'reviewer.label': 'Reviewer', 'reviewer.placeholder': 'reviewer', 'reviewer.required': 'Enter reviewer first',
        'verb.promote': 'promote', 'verb.reject': 'reject', 'verb.retire': 'retire', 'verb.verify': 'verify', 'verb.activate': 'activate', 'verb.deprecate': 'deprecate', 'verb.restore': 'restore', 'verb.revise': 'revise',
        'action.enable': 'Enable', 'action.disable': 'Disable', 'action.clearOverride': 'Clear override',
        'skill.new.title': 'New skill draft', 'skill.new.name': 'name', 'skill.new.description': 'description', 'skill.new.whenToUse': 'whenToUse', 'skill.new.tags': 'tags', 'skill.new.body': 'body', 'skill.new.aria': 'New skill {field}', 'skill.new.template': 'Fill template', 'skill.new.create': 'Create draft',
        'skill.revise.title': 'Revise skill (complete replacement content)', 'skill.revise.field': 'New skill {field}', 'skill.revise.save': 'Save revision', 'skill.revise.cancel': 'Cancel',
        'external.title': 'External skills', 'external.ignore': 'Ignore', 'external.restore': 'Restore', 'external.fork': 'Fork draft', 'external.prefer': 'Prefer this', 'external.accept': 'Accept changes',
      },
      zh: {
        'workbench.star-map': '星图', 'workbench.knowledge-tree': '知识地图', 'workbench.inbox': '沉淀台', 'workbench.skill-manager': '技能管理', 'workbench.runtime-trace': '运行轨迹', 'workbench.controls': '控制台',
        'shell.subtitle': '已连接宿主的 Engram 工作台。', 'view.loading': '正在加载 View 数据…', 'view.loadFailed': 'View 加载失败：{error}', 'command.running': '命令：{action}', 'command.accepted': '命令已接受：{action}', 'command.failed': '命令失败：{error}',
        'reviewer.label': '复核人', 'reviewer.placeholder': '复核人', 'reviewer.required': '请先输入复核人',
        'verb.promote': '转正', 'verb.reject': '拒绝', 'verb.retire': '退役', 'verb.verify': '验证', 'verb.activate': '启用', 'verb.deprecate': '弃用', 'verb.restore': '恢复', 'verb.revise': '修订',
        'action.enable': '启用', 'action.disable': '禁用', 'action.clearOverride': '清除覆盖',
        'skill.new.title': '新建技能草案', 'skill.new.name': '名称', 'skill.new.description': '描述', 'skill.new.whenToUse': '适用时机', 'skill.new.tags': '标签（逗号分隔）', 'skill.new.body': '正文', 'skill.new.aria': '新技能{field}', 'skill.new.template': '填充模板', 'skill.new.create': '创建草案',
        'skill.revise.title': '修订技能（需重新输入完整内容）', 'skill.revise.field': '新技能{field}', 'skill.revise.save': '保存修订', 'skill.revise.cancel': '取消',
        'external.title': '外部技能', 'external.ignore': '忽略', 'external.restore': '恢复', 'external.fork': '复制为我的草稿', 'external.prefer': '优先此项', 'external.accept': '接受变更',
      },
    };
    function interpolate(template, params) { return params ? String(template).replace(/\{(\w+)\}/g, (match, name) => Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match) : String(template); }
    let localeRuntime = null;
    const fallback = (key, params) => interpolate(Object.prototype.hasOwnProperty.call(messages.en, key) ? messages.en[key] : key, params);
    let tr = fallback;
    function EngramIcon() {
      return h('span', { 'aria-hidden': true, style: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: '1em', height: '1em', fontWeight: 700, color: 'currentColor' } }, 'E');
    }
    function EngramPage() {
      if (localeRuntime && typeof React.useSyncExternalStore === 'function') React.useSyncExternalStore((notify) => localeRuntime.subscribe(notify), () => localeRuntime.getSnapshot().revision);
      const useState = React.useState || ((v) => [v, function () {}]);
      const useEffect = React.useEffect || function () {};
      const state = useState('star-map');
      const active = state[0]; const setActive = state[1];
      const viewState = useState({ status: 'loading', view: null, error: null });
      const payload = viewState[0]; const setPayload = viewState[1];
      const command = useState({ status: 'idle', message: '' });
      const commandState = command[0]; const setCommand = command[1];
      const reviewerState = useState('');
      const reviewer = reviewerState[0]; const setReviewer = reviewerState[1];
      const editState = useState(null);
      const edit = editState[0]; const setEdit = editState[1];
      const draftState = useState({ name: '', description: '', whenToUse: '', tags: '', body: '' });
      const draft = draftState[0]; const setDraft = draftState[1];
      useEffect(() => {
        let cancelled = false;
        setPayload({ status: 'loading', view: null, error: null });
        fetch('engram-api/view?name=' + encodeURIComponent(active), { credentials: 'same-origin', headers: { accept: 'application/json' } })
          .then(async (response) => {
            const body = await response.json().catch(() => null);
            if (!response.ok || !body || body.ok !== true) throw new Error((body && body.error) || ('HTTP ' + response.status));
            return body.view;
          })
          .then((view) => { if (!cancelled) setPayload({ status: 'ready', view, error: null }); })
          .catch((error) => { if (!cancelled) setPayload({ status: 'error', view: null, error: String(error && error.message || error) }); });
        return () => { cancelled = true; };
      }, [active]);
      async function runCommand(action, input) {
        setCommand({ status: 'running', message: tr('command.running', { action }) });
        try {
          const response = await fetch('engram-api/command', { method: 'POST', credentials: 'same-origin', headers: { accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify({ action, input }) });
          const result = await response.json().catch(() => null);
          if (!response.ok || !result || result.ok !== true) throw new Error((result && result.error) || ('HTTP ' + response.status));
          const fresh = await fetch('engram-api/view?name=' + encodeURIComponent(active), { credentials: 'same-origin', headers: { accept: 'application/json' } });
          const freshBody = await fresh.json().catch(() => null);
          if (fresh.ok && freshBody && freshBody.ok === true) setPayload({ status: 'ready', view: freshBody.view, error: null });
          setCommand({ status: 'ok', message: tr('command.accepted', { action }) });
          return true;
        } catch (error) { setCommand({ status: 'error', message: tr('command.failed', { error: String(error && error.message || error) }) }); return false; }
      }
      const body = payload.status === 'loading' ? tr('view.loading')
        : payload.status === 'error' ? tr('view.loadFailed', { error: payload.error })
          : JSON.stringify(payload.view, null, 2);
      const switches = active === 'controls' && payload.status === 'ready' && payload.view && payload.view.data && Array.isArray(payload.view.data.switches) ? payload.view.data.switches : null;
      const controls = switches ? h('div', { 'data-engram-controls': '', style: { marginBottom: '12px', maxHeight: '220px', overflow: 'auto' } },
        ...switches.map((sw) => h('div', { key: sw.id, 'data-engram-switch': sw.id, style: { display: 'flex', alignItems: 'center', gap: '8px', padding: '2px 0' } },
          h('span', { style: { minWidth: '240px', fontSize: '12px' } }, sw.id + ' = ' + String(sw.enabled)),
          h('button', { type: 'button', disabled: commandState.status === 'running', 'data-engram-command': 'controls.setEnabled:' + sw.id, onClick: () => runCommand('controls.setEnabled', { id: sw.id, enabled: !sw.enabled }) }, sw.enabled ? tr('action.disable') : tr('action.enable')),
          sw.override !== null && sw.override !== undefined ? h('button', { type: 'button', disabled: commandState.status === 'running', 'data-engram-command': 'controls.clearOverride:' + sw.id, onClick: () => runCommand('controls.clearOverride', { id: sw.id }) }, tr('action.clearOverride')) : null))) : null;
      const itemData = (active === 'inbox' || active === 'skill-manager') && payload.status === 'ready' && payload.view && payload.view.data && Array.isArray(payload.view.data.items) ? payload.view.data.items : null;
      const actionPrefix = active === 'inbox' ? null : 'skill';
      const actionUI = itemData ? h('div', { 'data-engram-action-items': '', style: { marginBottom: '12px' } },
        active === 'inbox' || active === 'skill-manager' ? h('label', { style: { display: 'block', fontSize: '12px', marginBottom: '6px' } }, tr('reviewer.label') + ' ', h('input', { type: 'text', value: reviewer, 'data-engram-reviewer': '', placeholder: tr('reviewer.placeholder'), onChange: (event) => setReviewer(event && event.target ? event.target.value : ''), style: { color: 'inherit', background: 'transparent', border: '1px solid currentColor', borderRadius: '4px', padding: '2px 6px' } })) : null,
        ...itemData.map((item) => {
          const prefix = item.typeId === 'memory.fact' ? 'memory' : item.typeId === 'experience.lesson' ? 'experience' : 'skill';
          const row = h('div', { key: item.id, 'data-engram-item': item.id, style: { padding: '4px 0', borderTop: '1px solid currentColor' } },
            h('div', { style: { fontSize: '12px', marginBottom: '4px' } }, (item.title || item.name || item.id) + ' · ' + item.state),
            ...(Array.isArray(item.actions) ? item.actions : []).map((verb) => {
              const action = prefix + '.' + verb; const needsReviewer = action === 'memory.promote' || action === 'memory.reject' || action === 'skill.activate';
              if (action === 'skill.revise') return h('button', { key: verb, type: 'button', disabled: commandState.status === 'running', 'data-engram-command': 'skill.revise.open', 'data-engram-node': item.id, onClick: () => setEdit({ nodeId: item.id, name: item.name || '', description: item.description || '', tags: Array.isArray(item.tags) ? item.tags.join(', ') : '', body: '' }), style: { marginRight: '6px' } }, tr('verb.' + verb));
              return h('button', { key: verb, type: 'button', disabled: commandState.status === 'running' || (needsReviewer && reviewer.trim().length === 0), 'data-engram-command': action, 'data-engram-node': item.id, title: needsReviewer && reviewer.trim().length === 0 ? tr('reviewer.required') : undefined, onClick: () => runCommand(action, { nodeId: item.id, expectedRevision: item.revision, ...(needsReviewer ? { reviewer: reviewer.trim() } : {}) }), style: { marginRight: '6px' } }, tr('verb.' + verb));
            }));
          const editor = prefix === 'skill' && edit && edit.nodeId === item.id ? (() => {
            const field = (key, multiline) => h(multiline ? 'textarea' : 'input', { type: multiline ? undefined : 'text', value: edit[key], 'data-engram-revise-field': key, 'aria-label': tr('skill.revise.field', { field: key }), onChange: (event) => setEdit({ ...edit, [key]: event && event.target ? event.target.value : '' }), style: { display: 'block', width: '100%', boxSizing: 'border-box', color: 'inherit', background: 'transparent', border: '1px solid currentColor', borderRadius: '4px', padding: '4px 6px', marginBottom: '4px' } });
            const tags = edit.tags.split(',').map((s) => s.trim()).filter(Boolean);
            const ready = edit.name.trim().length > 0 && edit.description.trim().length > 0 && edit.body.trim().length > 0;
            return h('div', { key: 'revise:' + item.id, 'data-engram-revise-form': item.id, style: { marginTop: '4px', padding: '6px', border: '1px dashed currentColor', borderRadius: '4px' } },
              h('div', { style: { fontSize: '12px', marginBottom: '4px' } }, tr('skill.revise.title')),
              field('name', false), field('description', false), field('tags', false), field('body', true),
              h('button', { type: 'button', disabled: commandState.status === 'running' || !ready, 'data-engram-command': 'skill.revise', 'data-engram-node': item.id, onClick: async () => { const ok = await runCommand('skill.revise', { nodeId: item.id, expectedRevision: item.revision, name: edit.name.trim(), description: edit.description.trim(), body: edit.body, ...(tags.length ? { tags } : {}) }); if (ok) setEdit(null); } }, tr('skill.revise.save')),
              h('button', { type: 'button', disabled: commandState.status === 'running', 'data-engram-command': 'skill.revise.cancel', onClick: () => setEdit(null), style: { marginLeft: '6px' } }, tr('skill.revise.cancel')));
          })() : null;
          return editor ? [row, editor] : row;
        })) : null;
      const externalData = active === 'skill-manager' && payload.status === 'ready' && payload.view && payload.view.external && Array.isArray(payload.view.external.entries) ? payload.view.external : null;
      const externalUI = externalData ? h('div', { 'data-engram-external-items': '', style: { marginBottom: '12px' } },
        h('div', { style: { fontSize: '12px', fontWeight: 600, marginBottom: '4px' } }, tr('external.title')),
        ...externalData.entries.map((entry) => {
          const status = entry.status; const id = entry.id; const buttons = [];
          if (status === 'ignored') buttons.push([tr('external.restore'), 'external.restore']);
          else if (status !== 'invalid') {
            buttons.push([tr('external.ignore'), 'external.ignore']);
            if (status === 'disabled') buttons.push([tr('action.enable'), 'external.enable']); else buttons.push([tr('action.disable'), 'external.disable']);
            if (status === 'active') buttons.push([tr('external.fork'), 'external.fork']);
            if (status === 'shadowed') buttons.push([tr('external.prefer'), 'external.prefer']);
            if (status === 'changed') buttons.push([tr('external.accept'), 'external.acceptChanges']);
          }
          return h('div', { key: 'external:' + id, 'data-engram-external-item': id, style: { padding: '4px 0', borderTop: '1px solid currentColor' } },
            h('div', { style: { fontSize: '12px', marginBottom: '4px' } }, (entry.name || entry.displayPath || id) + ' · ' + status + ' · ' + (entry.alias || '')),
            ...buttons.map(([label, action]) => h('button', { key: action, type: 'button', disabled: commandState.status === 'running', 'data-engram-command': action, 'data-engram-external-id': id, onClick: () => runCommand(action, action === 'external.acceptChanges' ? {} : { id }), style: { marginRight: '6px' } }, label)));
        })) : null;
      const newSkillUI = active === 'skill-manager' && payload.status === 'ready' ? h('div', { 'data-engram-skill-draft-form': '', style: { marginBottom: '12px', padding: '8px', border: '1px solid currentColor', borderRadius: '6px' } },
        h('div', { style: { fontSize: '12px', fontWeight: 600, marginBottom: '4px' } }, tr('skill.new.title')),
        ...['name', 'description', 'whenToUse', 'tags', 'body'].map((key) => h(key === 'body' ? 'textarea' : 'input', { key, type: key === 'body' ? undefined : 'text', value: draft[key], 'data-engram-draft-field': key, 'aria-label': tr('skill.new.aria', { field: key }), placeholder: tr('skill.new.' + key), onChange: (event) => setDraft({ ...draft, [key]: event && event.target ? event.target.value : '' }), style: { display: 'block', width: '100%', boxSizing: 'border-box', color: 'inherit', background: 'transparent', border: '1px solid currentColor', borderRadius: '4px', padding: '4px 6px', marginBottom: '4px' } })),
        h('button', { type: 'button', disabled: commandState.status === 'running', 'data-engram-command': 'skill.template', onClick: () => setDraft({ name: 'My workflow', description: 'A reusable workflow captured as an Engram skill.', whenToUse: 'When this workflow applies.', tags: 'engram, workflow', body: '## Purpose\nDescribe the outcome.\n\n## Steps\n1. First step.\n2. Second step.' }) }, tr('skill.new.template')),
        h('button', { type: 'button', disabled: commandState.status === 'running' || !draft.name.trim() || !draft.description.trim() || !draft.body.trim(), 'data-engram-command': 'skill.draft', onClick: async () => { const tags = draft.tags.split(',').map((s) => s.trim()).filter(Boolean); const input = { name: draft.name.trim(), description: draft.description.trim(), body: draft.body, ...(draft.whenToUse.trim() ? { whenToUse: draft.whenToUse.trim() } : {}), ...(tags.length ? { tags } : {}) }; const ok = await runCommand('skill.draft', input); if (ok) setDraft({ name: '', description: '', whenToUse: '', tags: '', body: '' }); }, style: { marginLeft: '6px' } }, tr('skill.new.create'))) : null;
      return h('section', { 'data-engram-client': 'bound', style: { boxSizing: 'border-box', padding: '24px', color: 'inherit', maxWidth: '960px', margin: '0 auto' } },
        h('h1', { style: { fontSize: '20px', fontWeight: 600, margin: '0 0 8px' } }, 'Engram'),
        h('p', { style: { opacity: 0.75, margin: '0 0 16px' } }, tr('shell.subtitle')),
        h('div', { role: 'tablist', style: { display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '16px' } },
          ...WORKBENCHES.map(([id, title]) => h('button', {
            key: id, type: 'button', role: 'tab', 'aria-selected': active === id ? 'true' : 'false',
            onClick: () => setActive(id),
            style: { background: 'transparent', color: 'inherit', font: 'inherit', padding: '6px 10px', borderRadius: '6px', border: active === id ? '1px solid currentColor' : '1px solid transparent', cursor: 'pointer', opacity: active === id ? 1 : 0.7 },
          }, tr(title)))),
        h('div', { role: 'tabpanel', 'data-engram-view-status': payload.status, style: { border: '1px solid currentColor', borderRadius: '8px', padding: '16px', opacity: 0.9 } },
          h('div', { style: { fontWeight: 600, marginBottom: '6px' } }, tr(WORKBENCHES.find(([id]) => id === active)[1])),
          h('div', { role: 'status', 'data-engram-command-status': commandState.status, style: { fontSize: '12px', marginBottom: '8px' } }, commandState.message),
          controls,
          newSkillUI,
          actionUI,
          externalUI,
          h('pre', { style: { margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: '520px', overflow: 'auto', fontSize: '12px' } }, body)));
    }
    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'engram' }, EngramPage));
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: 'engram', order: 90, label: 'Engram' }, EngramIcon));
        ctx.effect(() => {
          const dispose = ctx.locale.register('engram', messages);
          const bound = ctx.locale.bind('engram');
          localeRuntime = ctx.locale; tr = bound;
          return () => { dispose(); if (localeRuntime === ctx.locale) localeRuntime = null; if (tr === bound) tr = fallback; };
        }, 'dsh-engram: locale');
      },
    };
  },
});
