/**
 * 0.34.0 具体族名与唯一性（kernel/family-name.js + kernel/family-tools.js）
 *
 * 权威口径：docs/计划书/计划书-0.34-记录门槛与具体族名-2026-11-19.md §2：
 *  - 族名 `<动词><对象>` / `<工具><动作>`，1–12 字；裸泛词（执行/操作/处理/其它动作/校验/验收…）拒绝；
 *  - 同义归一：npm test/跑测试 → 跑测试、git push → git 推送；
 *  - 唯一性：族键按规范化后唯一（trim、折叠空白、拉丁小写、别名归一），
 *    create 拒绝重复、rename 撞名自动合并，不允许两个活跃族只差大小写/空格。
 *
 * Run: node kernel/tests/family-name.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  FAMILY_ALIASES,
  FAMILY_NAME_MAX_CHARS,
  GENERIC_FAMILY_NAMES,
  hasNoActionInfo,
  isGenericFamilyName,
  normalizeFamilyName,
  specificFamilyOf,
} from '../family-name.js'
import {
  manageFamilies,
  readCreatedFamilies,
  syncCreatedFamilies,
  writeCreatedFamilies,
} from '../family-tools.js'
import { buildTools } from '../core.js'
import { ensureDefaultTypes } from '../store.js'

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function cleanup(...dirs) {
  for (const dir of dirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // 清理失败不影响断言
    }
  }
}

/** 建一个带 library/ 的临时数据目录（空族登记表的落盘位置）。 */
function tempLibraryDir(prefix) {
  const dir = tempDir(prefix)
  fs.mkdirSync(path.join(dir, 'library'), { recursive: true })
  return dir
}

const storeOf = (...rows) => ({ experiences: rows })

test('normalizeFamilyName：大小写/空白/全角/中文间距都折成同一个族键', () => {
  // 拉丁大小写 + 多余空白 → 同一个键。
  assert.equal(normalizeFamilyName('git 推送'), 'git 推送')
  assert.equal(normalizeFamilyName('  git   push  '), 'git 推送')
  assert.equal(normalizeFamilyName('GIT  PUSH'), 'git 推送')
  assert.equal(normalizeFamilyName('Git\tCommit'), 'git 提交')
  // 全角字符先 NFKC 再归一。
  assert.equal(normalizeFamilyName('ＧＩＴ　ＰＵＳＨ'), 'git 推送')
  // 中文之间的空格没有语义：'跑 测试' 与 '跑测试' 必须同键。
  assert.equal(normalizeFamilyName('跑 测试'), '跑测试')
  assert.equal(normalizeFamilyName('跑   测试'), '跑测试')
  // 拉丁与中文之间的空格保留。
  assert.equal(normalizeFamilyName('改  React   页面'), '改 react 页面')
  assert.equal(normalizeFamilyName('校验 PDF 字体'), '校验 pdf 字体')
  // 空值。
  assert.equal(normalizeFamilyName(''), '')
  assert.equal(normalizeFamilyName('   '), '')
  assert.equal(normalizeFamilyName(undefined), '')
  assert.equal(normalizeFamilyName(null), '')
})

test('normalizeFamilyName：命令/工具写法按别名表折成规范中文族名', () => {
  assert.equal(normalizeFamilyName('npm test'), '跑测试')
  assert.equal(normalizeFamilyName('npm   run   test'), '跑测试')
  assert.equal(normalizeFamilyName('PNPM TEST'), '跑测试')
  assert.equal(normalizeFamilyName('node --test'), '跑测试')
  assert.equal(normalizeFamilyName('git push'), 'git 推送')
  assert.equal(normalizeFamilyName('git archive'), '发布构建')
  assert.equal(normalizeFamilyName('npm install'), '安装依赖')
  // 别名表键都应该是归一后的形态（小写、中文间距已折），否则永远命中不到。
  for (const [alias, target] of Object.entries(FAMILY_ALIASES)) {
    assert.equal(normalizeFamilyName(alias), target, `别名键未归一或映射不一致：${alias}`)
    assert.equal(normalizeFamilyName(target), target, `别名目标本身应稳定：${target}`)
    assert.equal(isGenericFamilyName(target), false, `别名目标不能是泛词：${target}`)
  }
  // 具体名不被别名表误伤。
  assert.equal(normalizeFamilyName('改 react 页面'), '改 react 页面')
})

test('GENERIC_FAMILY_NAMES：裸泛词（含 0.32 的 16 个宽族名）一律判泛，具体名放行', () => {
  const wideFamilies = ['提交', '推送', '校验', '修复', '编写', '验收', '恢复', '注册', '沉淀', '分类', '部署', '分析', '整理', '配置', '执行', '其它动作']
  for (const name of wideFamilies) {
    assert.ok(GENERIC_FAMILY_NAMES.includes(name), `宽族名应进泛词表：${name}`)
    assert.equal(isGenericFamilyName(name), true)
  }
  for (const name of ['操作', '处理', '其它', '杂项', '干活', '测试']) {
    assert.equal(isGenericFamilyName(name), true, `裸泛词应拒绝：${name}`)
  }
  // 泛词判定同样走规范化：大小写/空格折完再判。
  assert.equal(isGenericFamilyName('  执 行  '), true)
  assert.equal(isGenericFamilyName('校验 PDF 字体'), false)
  assert.equal(isGenericFamilyName('git 推送'), false)
  assert.equal(isGenericFamilyName('跑测试'), false)
  // 空名不是「泛词」，由调用方报「不能为空」。
  assert.equal(isGenericFamilyName(''), false)
})

test('specificFamilyOf：命令/中文动作推出具体族，认不出返回空串', () => {
  assert.equal(specificFamilyOf('git push origin main'), 'git 推送')
  assert.equal(specificFamilyOf('git commit -m "x"'), 'git 提交')
  assert.equal(specificFamilyOf('npm test'), '跑测试')
  assert.equal(specificFamilyOf('npm   test'), '跑测试')
  assert.equal(specificFamilyOf('改 React 页面'), '改文档')
  assert.equal(specificFamilyOf('定位 报错'), '定位问题')
  assert.equal(specificFamilyOf('整理 归档 目录'), '整理目录')
  // 认不出：交给调用方落未分族，不猜。
  assert.equal(specificFamilyOf('这是背景说明'), '')
  assert.equal(specificFamilyOf(''), '')
  assert.equal(specificFamilyOf(undefined), '')
})

test('hasNoActionInfo：只对空/纯标点判「可删」，有文字一律不删', () => {
  assert.equal(hasNoActionInfo(''), true)
  assert.equal(hasNoActionInfo('   '), true)
  assert.equal(hasNoActionInfo('。；！？'), true)
  assert.equal(hasNoActionInfo('... ---'), true)
  assert.equal(hasNoActionInfo(undefined), true)
  assert.equal(hasNoActionInfo('完成'), false)
  assert.equal(hasNoActionInfo('背景是好的'), false)
  assert.equal(hasNoActionInfo('no action info'), false)
})

test('manageFamilies create：具体名通过并归一；裸泛词/对象面/路径/版本/超长/空/保留名拒绝', () => {
  const created = manageFamilies(storeOf(), 'create', { family: 'GIT  COMMIT' })
  assert.equal(created.result.family, 'git 提交', 'create 的族键要按规范化结果落')
  assert.equal(created.result.created, true)
  assert.equal(created.changed, false, 'create 是登记语义，不写经验行')

  const reject = (args, pattern) => {
    assert.throws(() => manageFamilies(storeOf(), 'create', args), pattern)
  }
  reject({ family: '执行' }, /太泛/u)
  reject({ family: ' 验 收 ' }, /太泛/u)
  reject({ family: '代码' }, /对象词不能当族名/u)
  reject({ family: 'PPT' }, /对象词不能当族名/u)
  reject({ family: 'C:/tmp/x' }, /路径/u)
  reject({ family: '1.2.3' }, /路径|版本/u)
  reject({ family: '改'.repeat(FAMILY_NAME_MAX_CHARS + 1) }, /最多 12 字/u)
  reject({ family: '   ' }, /不能为空/u)
  reject({ family: '未分族' }, /保留族名/u)
})

test('manageFamilies create：族已存在时（含大小写/空格变体）返回 created:false', () => {
  const store = storeOf(
    { id: 'r1', family: 'git 推送' },
    { id: 'r2', family: '跑测试' },
  )
  for (const name of ['git 推送', 'GIT PUSH', 'git   push']) {
    const out = manageFamilies(store, 'create', { family: name })
    assert.equal(out.result.family, 'git 推送')
    assert.equal(out.result.created, false, `已存在的族不能重复创建：${name}`)
  }
  // 空格的变体同样命中「已存在」，不会因为写法不同就新建第二个族。
  const again = manageFamilies(store, 'create', { family: '跑 测试' })
  assert.equal(again.result.family, '跑测试')
  assert.equal(again.result.created, false)
})

test('manageFamilies rename：撞名自动合并（标 merged），源/目标都按规范化族键匹配', () => {
  const store = storeOf(
    { id: 'a', family: '跑测试' },
    { id: 'b', family: '跑 测试' },
    { id: 'c', family: 'git 推送' },
  )
  const out = manageFamilies(store, 'rename', { family: '跑  测试', newName: 'GIT PUSH' })
  assert.equal(out.result.target, 'git 推送')
  assert.deepEqual(out.result.sources, ['跑测试'])
  assert.equal(out.result.changed, 2, '只移动源族的行')
  assert.equal(out.result.merged, true, '撞上已有族时要显式标 merged，便于回执说明')
  assert.equal(out.changed, true)
  assert.deepEqual(store.experiences.map((row) => row.family), ['git 推送', 'git 推送', 'git 推送'])
  // 被移动的两行同步写 actionFamily；本来就在目标族的第三行不动。
  assert.equal(store.experiences[0].actionFamily, 'git 推送')
  assert.equal(store.experiences[1].actionFamily, 'git 推送')
  assert.equal(store.experiences[2].actionFamily, undefined)

  // 源族写成命令形式，同样能命中（别名归一）。
  const store2 = storeOf({ id: 'x', family: 'git 推送' })
  const aliasRename = manageFamilies(store2, 'rename', { family: 'GIT   PUSH', newName: 'git commit' })
  assert.equal(aliasRename.result.sources[0], 'git 推送')
  assert.equal(aliasRename.result.target, 'git 提交')
  assert.equal(store2.experiences[0].family, 'git 提交')
})

test('manageFamilies rename：改到同一规范化键是空操作，不写行、不报错', () => {
  const store = storeOf({ id: 'a', family: 'git 推送' })
  const out = manageFamilies(store, 'rename', { family: 'GIT  PUSH', newName: 'git 推送' })
  assert.equal(out.changed, false)
  assert.equal(out.result.changed, 0)
  assert.equal(out.result.merged, false)
  assert.match(String(out.result.note), /相同/u)
  assert.equal(store.experiences[0].family, 'git 推送')
})

test('manageFamilies assign：目标族键归一；泛词/对象面/无匹配拒绝', () => {
  const store = storeOf({ id: 'a', family: '跑测试' }, { id: 'b', family: '跑测试' })
  const out = manageFamilies(store, 'assign', { family: 'GIT  COMMIT', ids: ['a'] })
  assert.equal(out.result.target, 'git 提交')
  assert.equal(store.experiences[0].family, 'git 提交')
  assert.equal(store.experiences[1].family, '跑测试')
  assert.throws(() => manageFamilies(store, 'assign', { family: '校验', ids: ['a'] }), /太泛/u)
  assert.throws(() => manageFamilies(store, 'assign', { family: 'PPT', ids: ['a'] }), /对象词不能当族名/u)
  assert.throws(() => manageFamilies(store, 'assign', { family: 'git 提交', ids: ['nope'] }), /没有匹配/u)
})

test('manageFamilies list：只差大小写/空格的旧行聚成同一个族', () => {
  const store = storeOf(
    { id: 'a', family: 'GIT PUSH' },
    { id: 'b', family: 'git  push' },
    { id: 'c', family: 'git 推送' },
    { id: 'd', family: '跑 测试' },
    { id: 'e', family: '跑测试' },
    { id: 'f' },
    { id: 'g', family: '   ' },
  )
  const listed = manageFamilies(store, 'list')
  assert.equal(listed.changed, false)
  const counts = Object.fromEntries(listed.result.families.map((item) => [item.family, item.count]))
  assert.deepEqual(counts, { 'git 推送': 3, 跑测试: 2, 未分族: 2 })
})

test('manageFamilies merge：来源与目标都归一，行合并到目标族', () => {
  const store = storeOf(
    { id: 'a', family: '跑测试' },
    { id: 'b', family: 'git 推送' },
  )
  const out = manageFamilies(store, 'merge', { names: ['GIT PUSH'], newName: '跑  测试' })
  assert.equal(out.result.target, '跑测试')
  assert.deepEqual(out.result.sources, ['git 推送'])
  assert.equal(out.changed, true)
  assert.deepEqual(store.experiences.map((row) => row.family), ['跑测试', '跑测试'])
})

test('空族登记：create 后可见，重复 create 返回 created:false，改名/删除同步；旧登记表读时归一去重', () => {
  const dir = tempLibraryDir('engram-034-fam-')
  try {
    // 第一次 create：登记空族。
    const first = manageFamilies(storeOf(), 'create', { family: 'GIT  COMMIT' })
    assert.equal(first.result.created, true)
    syncCreatedFamilies(dir, 'create', { family: 'GIT  COMMIT' }, first.result)
    assert.deepEqual(readCreatedFamilies(dir), ['git 提交'], '空族登记应可见且已归一')

    // 第二次 create 同一个族的变体：纯函数看不到登记表，但 sync 后回执与登记表都必须是「已存在」。
    const second = manageFamilies(storeOf(), 'create', { family: 'git   commit' })
    assert.equal(second.result.created, true, 'manageFamilies 是纯函数，只能按行判断')
    syncCreatedFamilies(dir, 'create', { family: 'git   commit' }, second.result)
    assert.equal(second.result.created, false, '空族已登记时第二次 create 应返回 created:false')
    assert.deepEqual(readCreatedFamilies(dir), ['git 提交'], '不允许登记两个只差大小写/空格的空族')

    // 已有行的族不是空族：create 不写登记表。
    const rowBacked = manageFamilies(storeOf({ id: 'r', family: '跑测试' }), 'create', { family: '跑测试' })
    assert.equal(rowBacked.result.created, false)
    syncCreatedFamilies(dir, 'create', { family: '跑测试' }, rowBacked.result)
    assert.deepEqual(readCreatedFamilies(dir), ['git 提交'])

    // rename 空族：旧名删除、新名登记。
    const renamed = manageFamilies(storeOf(), 'rename', { family: 'git 提交', newName: 'git 打标签' })
    syncCreatedFamilies(dir, 'rename', { family: 'git 提交', newName: 'git 打标签' }, renamed.result)
    assert.deepEqual(readCreatedFamilies(dir), ['git 打标签'])

    // delete 空族：登记表清空。
    const deleted = manageFamilies(storeOf(), 'delete', { family: 'git 打标签' })
    syncCreatedFamilies(dir, 'delete', { family: 'git 打标签' }, deleted.result)
    assert.deepEqual(readCreatedFamilies(dir), [])

    // 空族改名撞上另一个已登记的空族：同样自动合并（merged:true），登记表只留一个名字。
    writeCreatedFamilies(dir, ['跑测试', 'git 提交'])
    const collided = manageFamilies(storeOf(), 'rename', { family: '跑测试', newName: 'git 提交' })
    syncCreatedFamilies(dir, 'rename', { family: '跑测试', newName: 'git 提交' }, collided.result)
    assert.equal(collided.result.merged, true, '空族撞名也要显式标 merged')
    assert.deepEqual(readCreatedFamilies(dir), ['git 提交'])

    // 旧登记表里大小写/空格变体：读时归一 + 去重。
    writeCreatedFamilies(dir, ['GIT PUSH', ' git push ', '跑 测试', '跑测试'])
    assert.deepEqual(readCreatedFamilies(dir), ['git 推送', '跑测试'])
  } finally {
    cleanup(dir)
  }
})

test('族名边界：空族 create 不改 changed；行族 delete 拒绝；空泛族可删；未分族不可删；未知 action 报错', () => {
  const empty = manageFamilies(storeOf(), 'create', { family: '跑测试' })
  assert.equal(empty.changed, false, 'create 不产生行变更，调用方不应写库')
  assert.throws(() => manageFamilies(storeOf({ id: 'a', family: '跑测试' }), 'delete', { family: '跑 测试' }), /还有经验/u)
  // 删除是清理旧宽族的出口：来源名允许泛词，空族可删。
  const wide = manageFamilies(storeOf(), 'delete', { family: '推送' })
  assert.equal(wide.result.deleted, true)
  assert.equal(wide.result.family, '推送')
  assert.throws(() => manageFamilies(storeOf(), 'delete', { family: '未分族' }), /保留族名/u)
  assert.throws(() => manageFamilies(storeOf(), 'unknown', {}), /未知 action/u)
})

test('engram_family 端到端：空族重复 create 返回 created:false，空族在 list 可见，泛词 create 报错', () => {
  const dir = tempDir('engram-034-e2e-')
  try {
    ensureDefaultTypes(dir)
    const tools = buildTools((definition) => definition, { dataDir: dir })
    const familyTool = tools.find((tool) => tool.name === 'engram_family')
    assert.ok(familyTool, 'engram_family 未注册')

    const first = familyTool.execute({ action: 'create', family: 'GIT  COMMIT' })
    assert.equal(first.family, 'git 提交')
    assert.equal(first.created, true)
    assert.deepEqual(readCreatedFamilies(dir), ['git 提交'])

    // 同一个族的写法变体再 create：回执必须说「已存在」，登记表不许出现第二个名字。
    const second = familyTool.execute({ action: 'create', family: 'git   commit' })
    assert.equal(second.family, 'git 提交')
    assert.equal(second.created, false)
    assert.match(String(second.note), /已存在/u)
    assert.deepEqual(readCreatedFamilies(dir), ['git 提交'])

    // 空族可见（0 条）；0.35 起回执带稳定族 id（对象链靠它引用族）。
    const listed = familyTool.execute({ action: 'list' })
    const empty = listed.families.find((item) => item.family === 'git 提交')
    assert.deepEqual({ family: empty.family, count: empty.count }, { family: 'git 提交', count: 0 })
    assert.match(String(empty.id), /^fm_[0-9a-f]{8}$/u)

    // 裸泛词 create 仍然被拒。
    assert.throws(() => familyTool.execute({ action: 'create', family: '推送' }), /太泛/u)
  } finally {
    cleanup(dir)
  }
})
