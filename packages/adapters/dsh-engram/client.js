// plan: K8c-2 minimal Client bundle. Real slot registration; six-workbench content is still a shell.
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
      const state = React.useState ? React.useState('star-map') : ['star-map', function () {}];
      const active = state[0]; const setActive = state[1];
      return h('section', { 'data-engram-client': 'shell', style: { boxSizing: 'border-box', padding: '24px', color: 'inherit', maxWidth: '960px', margin: '0 auto' } },
        h('h1', { style: { fontSize: '20px', fontWeight: 600, margin: '0 0 8px' } }, 'Engram'),
        h('p', { style: { opacity: 0.75, margin: '0 0 16px' } }, 'Host-connected workbench shell. Live View data binding is pending.'),
        h('div', { role: 'tablist', style: { display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '16px' } },
          ...WORKBENCHES.map(([id, title]) => h('button', {
            key: id, type: 'button', role: 'tab', 'aria-selected': active === id ? 'true' : 'false',
            onClick: () => setActive(id),
            style: { background: 'transparent', color: 'inherit', font: 'inherit', padding: '6px 10px', borderRadius: '6px', border: active === id ? '1px solid currentColor' : '1px solid transparent', cursor: 'pointer', opacity: active === id ? 1 : 0.7 },
          }, title))),
        h('div', { role: 'tabpanel', style: { border: '1px solid currentColor', borderRadius: '8px', padding: '16px', opacity: 0.85 } },
          h('div', { style: { fontWeight: 600, marginBottom: '6px' } }, WORKBENCHES.find(([id]) => id === active)[1]),
          'View surface is not yet connected to the Host View API.'));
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
