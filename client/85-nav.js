/* module: 85-nav */
    /**
     * 一级导航（GAM 口径，七项）。每项四位：`[id, 标签, 图标, 进不进导航]`。
     * 第 4 位写 `false` 表示「路由保留、但不占导航位置」：目前只有标签分级一项。
     * 顺序即显示顺序；分组的先后由 NAV_GROUPS 决定。
     */
    const NAV = [
      ['overview', '首页', 'overview'],
      ['graph', '记忆图谱', 'graph'],
      ['recall', '检索', 'search'],
      ['experiences', '记忆', 'book'],
      ['skills', '技能', 'spark'],
      ['usage', '使用统计', 'clock'],
      ['settings', '设置', 'gear'],
      // 下面这条只保留路由：深链、命令面板仍然能到，只是不进左侧导航。
      ['tags', '分类与标签', 'layers', false],
    ]

    /** 导航两组：日常做的事 + 系统类两项。 */
    const NAV_GROUPS = [
      ['主区', ['overview', 'graph', 'recall', 'experiences', 'skills']],
      ['系统', ['usage', 'settings']],
    ]

    /** 导航项的 hover 解释：让人不必先学内核词（0.42 D8）。 */
    const NAV_HINTS = {
      overview: '今天要处理什么、记忆图谱与复核积压怎么样',
      graph: 'GAM 记忆图谱：主题 / 原子 / 关系边同一张三维星图',
      recall: '按意图检索记忆，同时读取图谱里的会话记忆',
      experiences: '只读 GAM 层级预览（主题 → 原子）',
      skills: '从记忆里沉淀出来、可直接复用的做法',
      usage: '被检索、被用到的使用情况',
      settings: '存储位置、备份、内核参数、分类与标签',
    }

    /**
     * 术语表（0.43 D8）：内核词的一句人话。
     * 只在这些词「第一次出现在用户眼前」的地方挂 title —— 导航项、详情里的可靠度、
     * 设置的分类与标签。不铺满全站，否则每个数字都挂一个说明反而更吵。
     */
    const GLOSSARY = {
      skill: '技能：从记忆里沉淀出来、可以直接复用的做法',
      tags: '分类与标签：给记忆贴的记号，用来分面筛选（方向 / 主题 / 质量）',
      theme: '主题：GAM 里一批原子的上位概括，回答「这段记忆在讲什么」',
      atomic: '原子：GAM 里单条可检索的记忆，通常来自一段会话',
      pointer: '关系边：把原子/主题连到来源事件、页或其他节点的边，带角色与置信度',
      page: '来源页：记忆落在会话的哪一页（page）',
      coverage: '覆盖率：检索打分里意图被候选覆盖的比例（算法词，不在图谱页展示）',
    }

    /**
     * 记忆页的视图（GAM 口径）：只读层级预览，由 `Segmented` 统一渲染，这里只留数据。
     */
    const EXPERIENCE_VIEWS = [
      { key: 'layers', label: '层级', title: '只读 GAM 层级预览（主题 → 原子）' },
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

