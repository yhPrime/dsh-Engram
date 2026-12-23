// plan: K8c-2 Client bundle: real sidebar/main slots, Host View JSON binding and minimal Controls commands.
window.__ModuleLoader__.load({
  id: 'dsh-engram',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const WORKBENCHES = [
      ['star-map', 'Star map'], ['knowledge-tree', 'Knowledge map'], ['inbox', 'Inbox'],
      ['skill-manager', 'Skills'], ['runtime-trace', 'Runtime trace'], ['controls', 'Controls'],
    ];
    function EngramIcon() {
      return h('span', { 'aria-hidden': true, style: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: '1em', height: '1em', fontWeight: 700, color: 'currentColor' } }, 'E');
    }
    function EngramPage() {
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
        setCommand({ status: 'running', message: 'Command: ' + action });
        try {
          const response = await fetch('engram-api/command', { method: 'POST', credentials: 'same-origin', headers: { accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify({ action, input }) });
          const result = await response.json().catch(() => null);
          if (!response.ok || !result || result.ok !== true) throw new Error((result && result.error) || ('HTTP ' + response.status));
          const fresh = await fetch('engram-api/view?name=' + encodeURIComponent(active), { credentials: 'same-origin', headers: { accept: 'application/json' } });
          const freshBody = await fresh.json().catch(() => null);
          if (fresh.ok && freshBody && freshBody.ok === true) setPayload({ status: 'ready', view: freshBody.view, error: null });
          setCommand({ status: 'ok', message: 'Command accepted: ' + action });
        } catch (error) { setCommand({ status: 'error', message: 'Command failed: ' + String(error && error.message || error) }); }
      }
      const body = payload.status === 'loading' ? 'Loading View data…'
        : payload.status === 'error' ? ('View load failed: ' + payload.error)
          : JSON.stringify(payload.view, null, 2);
      const switches = active === 'controls' && payload.status === 'ready' && payload.view && payload.view.data && Array.isArray(payload.view.data.switches) ? payload.view.data.switches : null;
      const controls = switches ? h('div', { 'data-engram-controls': '', style: { marginBottom: '12px', maxHeight: '220px', overflow: 'auto' } },
        ...switches.map((sw) => h('div', { key: sw.id, 'data-engram-switch': sw.id, style: { display: 'flex', alignItems: 'center', gap: '8px', padding: '2px 0' } },
          h('span', { style: { minWidth: '240px', fontSize: '12px' } }, sw.id + ' = ' + String(sw.enabled)),
          h('button', { type: 'button', disabled: commandState.status === 'running', 'data-engram-command': 'controls.setEnabled:' + sw.id, onClick: () => runCommand('controls.setEnabled', { id: sw.id, enabled: !sw.enabled }) }, sw.enabled ? 'Disable' : 'Enable'),
          sw.override !== null && sw.override !== undefined ? h('button', { type: 'button', disabled: commandState.status === 'running', 'data-engram-command': 'controls.clearOverride:' + sw.id, onClick: () => runCommand('controls.clearOverride', { id: sw.id }) }, 'Clear override') : null))) : null;
      const itemData = (active === 'inbox' || active === 'skill-manager') && payload.status === 'ready' && payload.view && payload.view.data && Array.isArray(payload.view.data.items) ? payload.view.data.items : null;
      const actionPrefix = active === 'inbox' ? null : 'skill';
      const actionUI = itemData ? h('div', { 'data-engram-action-items': '', style: { marginBottom: '12px' } },
        active === 'inbox' || active === 'skill-manager' ? h('label', { style: { display: 'block', fontSize: '12px', marginBottom: '6px' } }, 'Reviewer ', h('input', { type: 'text', value: reviewer, 'data-engram-reviewer': '', onChange: (event) => setReviewer(event && event.target ? event.target.value : ''), style: { color: 'inherit', background: 'transparent', border: '1px solid currentColor', borderRadius: '4px', padding: '2px 6px' } })) : null,
        ...itemData.map((item) => {
          const prefix = item.typeId === 'memory.fact' ? 'memory' : item.typeId === 'experience.lesson' ? 'experience' : 'skill';
          return h('div', { key: item.id, 'data-engram-item': item.id, style: { padding: '4px 0', borderTop: '1px solid currentColor' } },
            h('div', { style: { fontSize: '12px', marginBottom: '4px' } }, (item.title || item.name || item.id) + ' · ' + item.state),
            ...(Array.isArray(item.actions) ? item.actions : []).map((verb) => {
              const action = prefix + '.' + verb; const needsReviewer = action === 'memory.promote' || action === 'memory.reject' || action === 'skill.activate';
              return h('button', { key: verb, type: 'button', disabled: commandState.status === 'running' || (needsReviewer && reviewer.trim().length === 0), 'data-engram-command': action, 'data-engram-node': item.id, title: needsReviewer && reviewer.trim().length === 0 ? 'Enter reviewer first' : undefined, onClick: () => runCommand(action, { nodeId: item.id, expectedRevision: item.revision, ...(needsReviewer ? { reviewer: reviewer.trim() } : {}) }), style: { marginRight: '6px' } }, verb);
            }));
        })) : null;
      const externalData = active === 'skill-manager' && payload.status === 'ready' && payload.view && payload.view.external && Array.isArray(payload.view.external.entries) ? payload.view.external : null;
      const externalUI = externalData ? h('div', { 'data-engram-external-items': '', style: { marginBottom: '12px' } },
        h('div', { style: { fontSize: '12px', fontWeight: 600, marginBottom: '4px' } }, 'External skills'),
        ...externalData.entries.map((entry) => {
          const status = entry.status; const id = entry.id; const buttons = [];
          if (status === 'ignored') buttons.push(['Restore', 'external.restore']);
          else if (status !== 'invalid') {
            buttons.push(['Ignore', 'external.ignore']);
            if (status === 'disabled') buttons.push(['Enable', 'external.enable']); else buttons.push(['Disable', 'external.disable']);
            if (status === 'active') buttons.push(['Fork draft', 'external.fork']);
            if (status === 'shadowed') buttons.push(['Prefer this', 'external.prefer']);
            if (status === 'changed') buttons.push(['Accept changes', 'external.acceptChanges']);
          }
          return h('div', { key: 'external:' + id, 'data-engram-external-item': id, style: { padding: '4px 0', borderTop: '1px solid currentColor' } },
            h('div', { style: { fontSize: '12px', marginBottom: '4px' } }, (entry.name || entry.displayPath || id) + ' · ' + status + ' · ' + (entry.alias || '')),
            ...buttons.map(([label, action]) => h('button', { key: action, type: 'button', disabled: commandState.status === 'running', 'data-engram-command': action, 'data-engram-external-id': id, onClick: () => runCommand(action, action === 'external.acceptChanges' ? {} : { id }), style: { marginRight: '6px' } }, label)));
        })) : null;
      return h('section', { 'data-engram-client': 'bound', style: { boxSizing: 'border-box', padding: '24px', color: 'inherit', maxWidth: '960px', margin: '0 auto' } },
        h('h1', { style: { fontSize: '20px', fontWeight: 600, margin: '0 0 8px' } }, 'Engram'),
        h('p', { style: { opacity: 0.75, margin: '0 0 16px' } }, 'Host-connected workbench shell.'),
        h('div', { role: 'tablist', style: { display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '16px' } },
          ...WORKBENCHES.map(([id, title]) => h('button', {
            key: id, type: 'button', role: 'tab', 'aria-selected': active === id ? 'true' : 'false',
            onClick: () => setActive(id),
            style: { background: 'transparent', color: 'inherit', font: 'inherit', padding: '6px 10px', borderRadius: '6px', border: active === id ? '1px solid currentColor' : '1px solid transparent', cursor: 'pointer', opacity: active === id ? 1 : 0.7 },
          }, title))),
        h('div', { role: 'tabpanel', 'data-engram-view-status': payload.status, style: { border: '1px solid currentColor', borderRadius: '8px', padding: '16px', opacity: 0.9 } },
          h('div', { style: { fontWeight: 600, marginBottom: '6px' } }, WORKBENCHES.find(([id]) => id === active)[1]),
          h('div', { role: 'status', 'data-engram-command-status': commandState.status, style: { fontSize: '12px', marginBottom: '8px' } }, commandState.message),
          controls,
          actionUI,
          externalUI,
          h('pre', { style: { margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: '520px', overflow: 'auto', fontSize: '12px' } }, body)));
    }
    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'engram' }, EngramPage));
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: 'engram', order: 90, label: 'Engram' }, EngramIcon));
      },
    };
  },
});