/** 自有技能迁移执行器（工具层）回归：改名写入、已存在目标不覆盖、重复跳过。Run: node tools/tests/skills-migrate-apply.test.mjs */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { applyMigration } from '../skills-migrate.mjs'
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-skill-migrate-'))
const src = path.join(tmp, 'own', '中文技能')
fs.mkdirSync(src, { recursive: true })
fs.writeFileSync(path.join(src, 'SKILL.md'), '---\nname: 中文技能\ndescription: test\n---\n\nBODY\n', 'utf8')
const target = path.join(tmp, 'official')
const report = { rows: [
  { id: '中文技能', duplicate: false, targetSlug: 'chinese-test', path: src },
  { id: 'dup-skill', duplicate: true, targetSlug: 'dup-skill', path: src },
] }
const r1 = applyMigration(report, { targetRoot: target })
assert.equal(r1.applied.length, 1)
assert.equal(r1.skipped.length, 1)
const written = fs.readFileSync(path.join(target, 'chinese-test', 'SKILL.md'), 'utf8')
assert.match(written, /^name: chinese-test$/m)
assert.ok(written.includes('BODY'))
const r2 = applyMigration(report, { targetRoot: target })
assert.equal(r2.applied.length, 0)
assert.ok(r2.skipped.some((x) => x.reason === 'target-exists'))
fs.rmSync(tmp, { recursive: true, force: true })
console.log('ok 迁移执行器：改名写入 + 重复跳过 + 已有目标不覆盖')
