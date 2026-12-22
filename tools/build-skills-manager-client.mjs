#!/usr/bin/env node
/**
 * 把 vendored @michengai/dsh-skills-manager v1.5.19 的 lib/client.js 适配成
 * dsh-engram 单一客户端工厂内可调用的模块（输出 client/94-skills-manager.js）。
 *
 * 上游原文件保持逐字节不变（Apache-2.0；来源见 vendor/dsh-skills-manager/PROVENANCE.md）。
 * 仅做外层包装转换：
 *   window.__ModuleLoader__.load({ id:"@michengai/dsh-skills-manager", factory:(require)=>{ BODY } });
 * → function __engramSkillsManagerFactory(require) { BODY }
 * 这样 Engram 的 client.js 只有一个 __ModuleLoader__.load(id='dsh-engram')，
 * 由 Engram 的 apply(ctx) 调用该工厂的 apply(ctx) 挂载技能管理界面。
 *
 *   node tools/build-skills-manager-client.mjs          生成/覆盖 client/94-skills-manager.js
 *   node tools/build-skills-manager-client.mjs --check  只校验已生成文件与当前上游一致
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const INPUT = path.join(ROOT, 'vendor', 'dsh-skills-manager', 'lib', 'client.js')
const OUTPUT = path.join(ROOT, 'client', '94-skills-manager.js')

const PREFIX = 'window.__ModuleLoader__.load({ id: "@michengai/dsh-skills-manager", factory: (require) => {\n'
const SUFFIX = 'return module.exports;\n} });\n'
const HEADER = [
  '/* module: 94-skills-manager */',
  '// 生成文件，勿手改：node tools/build-skills-manager-client.mjs',
  '// 移植自 @michengai/dsh-skills-manager v1.5.19（Apache-2.0，MichengAI，https://github.com/MichengAI/dsh-skills-manager）。',
  '// 修改说明：仅把上游 window.__ModuleLoader__.load 外层包装改为 dsh-engram 工厂内函数，供 Engram 客户端 apply 调用；详见 vendor/dsh-skills-manager/PROVENANCE.md。',
  ''
].join('\n')

function transform(raw) {
  if (!raw.startsWith(PREFIX)) throw new Error('上游 client.js 前缀与 v1.5.19 预期不符（可能已换代），拒绝静默包装')
  if (!raw.endsWith(SUFFIX)) throw new Error('上游 client.js 后缀与 v1.5.19 预期不符（可能已换代），拒绝静默包装')
  const body = raw.slice(PREFIX.length, raw.length - SUFFIX.length)
  return HEADER + 'function __engramSkillsManagerFactory(require) {\n' + body + 'return module.exports;\n}\n'
}

const raw = fs.readFileSync(INPUT, 'utf8')
const out = transform(raw)
if (process.argv.includes('--check')) {
  if (!fs.existsSync(OUTPUT)) { console.error('缺少 client/94-skills-manager.js，请先运行 node tools/build-skills-manager-client.mjs'); process.exit(1) }
  const actual = fs.readFileSync(OUTPUT, 'utf8')
  if (actual !== out) { console.error('client/94-skills-manager.js 与 vendor 上游包装结果不一致，请重新运行构建'); process.exit(1) }
  console.log('一致：client/94-skills-manager.js 与 vendor/dsh-skills-manager/lib/client.js 的包装结果相同（' + actual.length + ' 字符）')
  process.exit(0)
}
fs.writeFileSync(OUTPUT, out, 'utf8')
const sha = crypto.createHash('sha256').update(out).digest('hex').slice(0, 16)
console.log('已生成 client/94-skills-manager.js：' + out.length + ' 字符，sha256 ' + sha + '…')
