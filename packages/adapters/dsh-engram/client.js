// plan: K8c-2 Client bundle: real sidebar/main slots and Host View JSON data binding.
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
      const body = payload.status === 'loading' ? 'Loading View data…'
        : payload.status === 'error' ? ('View load failed: ' + payload.error)
          : JSON.stringify(payload.view, null, 2);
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
