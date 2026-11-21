/* module: 85-nav */
    /**
     * 一级导航。每项四位：`[id, 标签, 图标, 进不进导航]`。
     * 第 4 位写 `false` 表示「路由保留、但不占导航位置」（0.42 D1/D3）：
     * 族/对象/冷档变成经验页内的视图，检索/记录变成全局入口（顶栏 + 经验页搜索）。
     * 顺序即显示顺序；分组的先后由 NAV_GROUPS 决定。
     */
    const NAV = [
      ['overview', '首页', 'overview'],
      ['experiences', '经验', 'book'],
      ['skills', '技能', 'spark'],
      ['graph', '关系图', 'graph'],
      ['usage', '运行记录', 'clock'],
      ['settings', '设置', 'gear'],
      // 以下六条只保留路由：深链、书签、命令面板仍然能到，只是不进左侧导航。
      ['families', '族', 'folder', false],
      ['objects', '对象', 'chain', false],
      ['tags', '分类与标签', 'layers', false],
      ['recall', '检索', 'search', false],
      ['record', '记录', 'plus', false],
      ['cold', '冷档', 'archive', false],
    ]

    /** 导航两组：日常做的四件事 + 系统类两项。 */
    const NAV_GROUPS = [
      ['主区', ['overview', 'experiences', 'skills', 'graph']],
      ['系统', ['usage', 'settings']],
    ]

    /** 导航项的 hover 解释：让人不必先学内核词（0.42 D8）。 */
    const NAV_HINTS = {
      overview: '今天要处理什么、库况怎么样',
      experiences: '所有记下来的经验，可按族 / 对象 / 冷档切换着看',
      skills: '从经验里提炼出来、可直接复用的做法',
      graph: '经验之间怎么连起来的',
      usage: '被检索、被用到的历史记录',
      settings: '存储位置、备份、内核参数、分类与标签',
    }

    /**
     * 旧路由 → 经验页内视图（0.42 D1）。
     * 路由一条不删（`ui/tests/pages-smoke.test.mjs` 的 TABS 断言了 12 个 id），
     * 只是把它们折叠成 `#experiences?view=…`。
     */
    const NAV_VIEWS = { families: 'families', objects: 'objects', cold: 'cold' }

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

