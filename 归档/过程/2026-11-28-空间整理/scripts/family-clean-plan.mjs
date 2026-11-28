import fs from 'node:fs'
import { readStore, visibleExperiences } from '../kernel/store.js'
import { specificFamilyOf } from '../kernel/family-name.js'

const d = 'C:\\Users\\yh\\WorkDeepSeek\\.exp'
const rows = visibleExperiences(readStore(d))
if (rows.length !== 335) { console.error('行数变了:', rows.length); process.exit(1) }

// —— 删除：对象流水 / 裸命令 / 裸工具名 / 具体交付物版式 / 单文件无技法 / 任务状态报告 / 特定守护进程协议细节 ——
const DELETE = new Set([
  121,134,136,137,138,139,157,160,163,175,190,192,198,199,
  205,206,207,208,209,210,213,214,216,217,218,219,220,221,223,224,
  225,226,227,228,229,230,231,232,233,234,235,237,239,
  241,242,243,244,245,246,247,251,302,303,
  73,75,76,77,78,79,80,83,96,115,116,120,122,123,125,127,128,129,130,131,132,133,
  211,281,282,283,284,285,321,
  // 未分族里判定为对象流水/特定协议/过薄碎片
  108,142,161,162,166,188,191,200,203,236,257,
])
// 特定守护进程/工具协议细节（对象内容，不是可复用动作模式）
const PROTOCOL_RE = /cycle-report|cycle-check|feed\s+(poll|recover|next)|next_cursor|relation\s+list|handle\s+accept|needs_reply|八阶段|第二拍|batch\s+行|attention\s+surface|quick-generate|project_manager\s+init/

// —— 人工指定（覆盖规则，确保棘手行配正确）——
const OVERRIDE = {
  39:'定位问题', 48:'跑测试', 60:'发布构建', 105:'跑测试', 106:'写断言', 111:'改设计',
  114:'发布构建', 124:'改文档', 135:'跑校验', 140:'跑校验', 143:'跑校验', 147:'改设计',
  149:'跑校验', 151:'跑校验', 152:'跑校验', 153:'跑校验', 159:'跑校验', 164:'改设计',
  168:'跑校验', 170:'跑校验', 171:'跑校验', 174:'跑校验', 179:'改设计', 185:'写断言',
  186:'改设计', 187:'改设计', 201:'改设计', 202:'写脚本', 212:'改设计', 222:'跑校验',
  240:'跑测试', 250:'改设计', 252:'定位问题',
}

function extendedFamily(text) {
  const t = String(text || '').toLowerCase()
  // 领域/具体技术优先于泛词
  if (/python-pptx|pptx|docx|ooxml|shape|母版|幻灯片|wps|com\b|分页符|自然翻页|渐变|停靠点|palette|gradient|主题色|克隆|相邻页|整页|深拷贝/.test(t)) return '改文档'
  if (/crlf|ascii|bom|utf-?8|utf-?16|编码|zstd|解压|item_id|临时位置|原子替换/.test(t)) return '写脚本'
  if (/worktree|archive|subtree|发布分支|tarball|发布树|autocrlf|建公开仓/.test(t)) return '发布构建'
  if (/负控|必失败|必败|哨兵|假绿|false.?green|真值|成对|正控|否证|正证|负向|打坏输入|病态/.test(t)) return '写断言'
  if (/会话|session|surface|pre-step|seq\b|多轮|剧本|夹具|vm\b|sandbox|桩|可重演/.test(t)) return '写断言'
  if (/判据|分母|回执|三数|独立签发|见证|对账|复算|不可判|不可比|unverified|退出码|三态|五态|原因码|门禁|容差|版本签名|指纹|应到格数|静态清单|超限|载荷|updated_at|证据来源|自证|2\^53|单调|伪造|expected|目检|字节一致|只读扫描|阳性对照/.test(t)) return '跑校验'
  if (/进程|轮询|poll|超时|重试|tls|握手|崩溃|minidump|cookie|schannel|凭据|提权|danger-full-access|eperm|沙箱|winerror|errno|排查|定位|诊断|被拒|merge-base|reflog|挂载链|模拟加载/.test(t)) return '定位问题'
  if (/fail.?closed|结构损坏|静默返回|明确抛|拒绝隐式|typed_reason|upsert|幂等|run_id|哈希域|反事实|收敛|冗余|解耦|分层|只加不减|两阶段|按需加载|依赖集|门槛|泛词|独立文件|原生基线|闸门|返工/.test(t)) return '改设计'
  if (/子智能体|subagent|workflow|分批|并行|lead/.test(t)) return '跑 workflow'
  if (/交付|送达|用户可见|验收|三层|五态闭环|案例换案例/.test(t)) return '验收产物'
  if (/探针|probe|摸底|摸清|实测.*再写|边界.*再写/.test(t)) return '跑探针'
  if (/复跑|健壮性|先跑绿|回归.*脚本/.test(t)) return '跑测试'
  if (/目录|体积|纳管|跟踪状态|草稿|可重建|清理|封存|备份|归档/.test(t)) return '整理目录'
  if (/进程已退出|有限轮询|目标进程|运行中/.test(t)) return '检查进程'
  if (/rename|改名|重命名|枚举句柄|断链|硬链接/.test(t)) return '重命名目录'
  if (/迁移|假库演练/.test(t)) return '迁移数据'
  if (/统计|计数|加错类型/.test(t)) return '统计结果'
  if (/读取|get-content|读回|回读|抽取/.test(t)) return '读取文件'
  if (/删除|remove-item|墓碑|软删/.test(t)) return '删除文件'
  if (/git\s|推送|push|commit|stash|gc\b|prune/.test(t)) return 'git 操作'
  return ''
}

const decisions = []
for (let i = 0; i < rows.length; i++) {
  const r = rows[i]
  const act = String(r.action || '')
  if (DELETE.has(i) || PROTOCOL_RE.test(act)) { decisions.push({ i, id: r.id, op:'delete', from:r.family, action:act }); continue }
  let fam = OVERRIDE[i] || specificFamilyOf(act) || extendedFamily(act)
  if (!fam) { decisions.push({ i, id:r.id, op:'UNASSIGNED', from:r.family, action:act }); continue }
  decisions.push({ i, id:r.id, op:(r.family===fam?'keep':'reassign'), from:r.family, to:fam, action:act })
}

const del=decisions.filter(x=>x.op==='delete'), re=decisions.filter(x=>x.op==='reassign'),
      keep=decisions.filter(x=>x.op==='keep'), un=decisions.filter(x=>x.op==='UNASSIGNED')
console.log('总数',rows.length,'| 删除',del.length,'| 改族',re.length,'| 保持',keep.length,'| 仍认不出',un.length)
const after=decisions.filter(x=>x.op==='keep'||x.op==='reassign')
const fc={}; for(const x of after){const f=x.to||x.from; fc[f]=(fc[f]||0)+1}
console.log('\n删后族分布:', Object.entries(fc).sort((a,b)=>b[1]-a[1]).map(([f,n])=>`${f}(${n})`).join('  '))
console.log('\n=== 仍认不出 ==='); for(const x of un) console.log(`  [${x.i}] (${x.from}) ${x.action.slice(0,70)}`)
console.log('\n=== 删除清单（按原族分组计数）===')
const dg={}; for(const x of del){dg[x.from]=(dg[x.from]||0)+1}
console.log(JSON.stringify(dg))
fs.writeFileSync('_tmp/clean-decisions.json', JSON.stringify(decisions,null,1),'utf8')
console.log('\n已写 _tmp/clean-decisions.json')
