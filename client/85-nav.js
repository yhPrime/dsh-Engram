/* module: 85-nav */
    /**
     * 一级导航。每项四位：`[id, 标签, 图标, 进不进导航]`。
     * 第 4 位写 `false` 表示「路由保留、但不占导航位置」（0.42 D1/D3）：
     * 族/对象/冷档变成经验页内的视图；检索/记录升为一级导航。
     * 顺序即显示顺序；分组的先后由 NAV_GROUPS 决定。
     */
    const NAV = [
      ['overview', '首页', 'overview'],
      ['graph', '记忆图谱', 'graph'],
      ['recall', '检索', 'search'],
      ['record', '记录', 'plus'],
      ['experiences', '经验', 'book'],
      ['skills', '技能', 'spark'],
      ['usage', '运行记录', 'clock'],
      ['settings', '设置', 'gear'],
      // 以下四条只保留路由：深链、书签、命令面板仍然能到，只是不进左侧导航。
      ['families', '族', 'folder', false],
      ['objects', '对象', 'chain', false],
      ['tags', '分类与标签', 'layers', false],
      ['cold', '冷档', 'archive', false],
    ]

    /** 导航两组：日常做的六件事 + 系统类两项。 */
    const NAV_GROUPS = [
      ['主区', ['overview', 'graph', 'recall', 'record', 'experiences', 'skills']],
      ['系统', ['usage', 'settings']],
    ]

    /** 导航项的 hover 解释：让人不必先学内核词（0.42 D8）。 */
    const NAV_HINTS = {
      overview: '今天要处理什么、记忆图谱与经验积压怎么样',
      graph: 'GAM 记忆图谱：主题 / 原子 / 关系边同一张星图；清单视图看 KPI、主题卡与边细目',
      recall: '按意图检索经验，同时读取图谱里的会话记忆',
      record: '记一条经验，回执里会带记忆图谱落点',
      experiences: '所有记下来的经验，可按族 / 对象 / 冷档切换着看',
      skills: '从经验里提炼出来、可直接复用的做法',
      usage: '被检索、被用到的历史记录',
      settings: '存储位置、备份、内核参数、分类与标签',
    }

    /**
     * 旧路由 → 经验页内视图（0.42 D1）。
     * 路由一条不删（`ui/tests/pages-smoke.test.mjs` 的 TABS 断言了 12 个 id），
     * 只是把它们折叠成 `#experiences?view=…`。
     */
    const NAV_VIEWS = { families: 'families', objects: 'objects', cold: 'cold' }

    /**
     * 术语表（0.43 D8）：内核词的一句人话。
     * 只在这些词「第一次出现在用户眼前」的地方挂 title —— 导航项、视图条、详情里的 G 值、
     * 设置的分类与标签。不铺满全站，否则每个数字都挂一个说明反而更吵。
     */
    const GLOSSARY = {
      family: '族：把「同一类做法」的经验归到一起，比如都跟「写周报」有关',
      object: '对象：一件件具体的事，比如「那次把 PPT 导成 PDF」',
      G: '可靠度 G：0 到 1，越高表示这条经验被反复验证得越可靠',
      skill: '技能：从经验里提炼出来、可以直接复用的做法',
      cold: '冷档：很久没用到的经验先挪到一边省内存，随时能取回',
      tags: '分类与标签：给经验贴的记号，用来分面筛选（方向 / 主题 / 质量）',
      theme: '主题：GAM 里一批原子的上位概括，回答「这段记忆在讲什么」',
      atomic: '原子：GAM 里单条可检索的记忆，通常来自一次记录或一段会话',
      pointer: '关系边：把原子/主题连到来源事件、页或其他节点的边，带角色与置信度',
      page: '来源页：记忆落在会话的哪一页（page）',
      coverage: '覆盖率：检索打分里意图被候选覆盖的比例（算法词，不在图谱页展示）',
    }

    /**
     * 经验页的四个视图（0.42 D1）。族 / 对象 / 冷档不占一级导航，靠这条视图条切换；
     * 0.43 起由 `Segmented` 统一渲染，这里只留数据。
     */
    const EXPERIENCE_VIEWS = [
      { key: 'list', label: '列表', title: '逐条看每条经验' },
      { key: 'families', label: '族', title: '按同类做法分组' },
      { key: 'objects', label: '对象', title: '按一件件具体的事分组' },
      { key: 'cold', label: '冷档', title: '很久没用的经验挪到这里省内存，可随时取回' },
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

