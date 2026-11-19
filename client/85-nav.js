/* module: 85-nav */
    const NAV = [
      ['overview', '概览', 'overview'],
      ['graph', '关系图', 'graph'],
      ['experiences', '经验', 'book'],
      ['families', '分类·族', 'folder'],
      ['objects', '对象', 'chain'],
      ['tags', '标签分级', 'layers'],
      ['recall', '检索', 'search'],
      ['record', '记录', 'plus'],
      ['skills', '技能', 'spark'],
      ['cold', '冷档', 'archive'],
      ['usage', '使用记录', 'clock'],
      ['settings', '设置', 'gear'],
    ]

    const NAV_GROUPS = [
      ['总览', ['overview', 'graph']],
      ['数据', ['experiences', 'families', 'objects', 'tags', 'cold']],
      ['动作', ['recall', 'record', 'skills']],
      ['系统', ['usage', 'settings']],
    ]

    const PageBoundary = React.Component
      ? class PageBoundary extends React.Component {
          constructor(props) {
            super(props)
            this.state = { error: null }
          }
          static getDerivedStateFromError(error) {
            return { error }
          }
          render() {
            if (this.state.error !== null) {
              return h('div', { className: 'eng-banner eng-banner-bad' }, `页面渲染出错：${this.state.error && this.state.error.message ? this.state.error.message : String(this.state.error)}`)
            }
            return this.props.children
          }
        }
      : (props) => props.children

