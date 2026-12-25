import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createKernel } from '../../../engram-kernel/src/index.js';
import { sqliteStorePlugin } from '../../../system/sqlite-store/src/index.js';
import { contentFsPlugin } from '../../../system/content-fs/src/index.js';
import { schemaRegistryPlugin } from '../../../system/schema-registry/src/index.js';
import { gamGraphPlugin } from '../../../system/gam-graph/src/index.js';
import { writeGatePlugin } from '../../../system/write-gate/src/index.js';
import { governancePlugin } from '../../../system/governance/src/index.js';
import { featureSwitchHubPlugin } from '../../../system/feature-switch-hub/src/index.js';
import { SkillPackError, SKILL_PACK_SERVICE, skillPackPlugin } from '../src/index.js';

async function boot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k8c17-import-'));
  const kernel = createKernel();
  t.after(async () => { try { await kernel.dispose(); } catch {} fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });
  await kernel.plugin(sqliteStorePlugin, { dataRoot: root }).whenReady();
  await kernel.plugin(contentFsPlugin, { dataRoot: root }).whenReady();
  await kernel.plugin(schemaRegistryPlugin).whenReady();
  await kernel.plugin(gamGraphPlugin).whenReady();
  await kernel.plugin(writeGatePlugin).whenReady();
  await kernel.plugin(governancePlugin).whenReady();
  await kernel.plugin(featureSwitchHubPlugin).whenReady();
  await kernel.plugin(skillPackPlugin).whenReady();
  return { root, pack: kernel.ctx.get(SKILL_PACK_SERVICE), graph: kernel.ctx.get('gamGraph'), governance: kernel.ctx.get('governance'), switches: kernel.ctx.get('featureSwitches'), store: kernel.ctx.get('sqliteStore') };
}
function err(code) { return (error) => error instanceof SkillPackError && error.code === code; }
function b64(value) { return Buffer.from(value).toString('base64'); }
function snapshot(b) {
  const skillRoot = path.join(b.root, 'content', 'skills');
  return JSON.stringify({ nodes: b.graph.listNodes({}).map((n) => [n.id, n.state, n.revision]), revisions: b.graph.listNodes({}).map((n) => b.graph.listRevisions(n.id).length), outbox: b.graph.listOutbox({}).length, dirs: fs.existsSync(skillRoot) ? fs.readdirSync(skillRoot).sort() : [] });
}
const MD = ['---', 'name: "Imported checklist"', 'description: "A checked checklist imported from a file"', 'whenToUse: "Before a release"', 'tags: ["import", "release"]', 'disable-model-invocation: true', 'user-invocable: false', '---', '', '## Steps', '1. Review the checklist.', ''].join('\n');

test('importDraft creates only a normalized draft with real skill-import provenance and warnings', async (t) => {
  const b = await boot(t);
  const bytes = Buffer.from(MD, 'utf8'); const sha = (await import('node:crypto')).createHash('sha256').update(bytes).digest('hex');
  const result = b.pack.importDraft({ filename: '  my-checklist.md  ', contentBase64: bytes.toString('base64') });
  assert.ok(result.node && Array.isArray(result.warnings)); assert.deepEqual(result.warnings, []);
  const node = result.node;
  assert.equal(node.typeId, 'skill.entry'); assert.equal(node.state, 'draft'); assert.equal(node.revision, 1);
  assert.equal(node.data.name, 'Imported checklist'); assert.equal(node.data.description, 'A checked checklist imported from a file'); assert.equal(node.data.whenToUse, 'Before a release'); assert.deepEqual(node.data.tags, ['import', 'release']); assert.equal(node.data.disableModelInvocation, true); assert.equal(node.data.userInvocable, false);
  const history = b.pack.history(node.id); assert.equal(history.length, 1); assert.equal(history[0].actor, 'skill-import'); assert.equal(history[0].reason, 'import:sha256:' + sha + ':filename=my-checklist.md'); assert.equal(history[0].state, 'draft');
  assert.equal(b.pack.list({ state: 'active' }).length, 0, 'import never activates');
  const md = b.pack.read({ nodeId: node.id }); assert.match(md.content, /^---\nname: "Imported checklist"\n/); assert.match(md.content, /## Steps\n1\. Review the checklist\./);

  const warnMd = ['---', 'name: "With unknown field"', 'description: "Uses an unknown field"', 'author: "someone"', '---', '', 'Body text.', ''].join('\n');
  const warned = b.pack.importDraft({ filename: 'warn.md', contentBase64: b64(warnMd) });
  assert.equal(warned.warnings.length, 1); assert.equal(warned.warnings[0].severity, 'warning'); assert.equal(warned.warnings[0].code, 'SKILL_IMPORT_IGNORED_FIELD'); assert.equal(warned.warnings[0].field, 'author'); assert.ok(warned.warnings[0].line >= 4);
  assert.equal(b.pack.get(warned.node.id).data.name, 'With unknown field');
});

test('importDraft rejects malformed metadata, payloads and names with typed diagnostics and no side effects', async (t) => {
  const b = await boot(t);
  const before = snapshot(b);
  const cases = [
    { filename: 'ok.md', contentBase64: b64('no frontmatter here') , code: 'SKILL_FRONTMATTER_MISSING' },
    { filename: 'ok.md', contentBase64: b64('---\nname: "Only name"\n---\nBody') , code: 'SKILL_FIELD_REQUIRED' },
    { filename: 'ok.md', contentBase64: b64('---\nname: "Bad"\nthis is not a key line\ndescription: "x"\n---\nBody'), code: 'SKILL_FRONTMATTER_INVALID' },
    { filename: 'ok.md', contentBase64: b64('---\nname: "Dup"\nname: "Dup again"\ndescription: "x"\n---\nBody'), code: 'SKILL_FRONTMATTER_INVALID' },
    { filename: 'ok.md', contentBase64: Buffer.concat([Buffer.from([0xEF,0xBB,0xBF]), Buffer.from('---\nname: "BOM"\ndescription: "x"\n---\nBody')]).toString('base64'), code: 'SKILL_FRONTMATTER_INVALID' },
    { filename: 'ok.md', contentBase64: Buffer.from([0xff,0xfe,0x80]).toString('base64'), code: 'SKILL_IMPORT_NOT_TEXT' },
    { filename: 'ok.md', contentBase64: b64('---\nname: "Nul"\ndescription: "x"\n---\nBody\u0000'), code: 'SKILL_IMPORT_NOT_TEXT' },
    { filename: 'ok.md', contentBase64: 'aGVsbG8', code: 'SKILL_IMPORT_BASE64_INVALID' },
    { filename: 'ok.md', contentBase64: 'aGVsbG8===', code: 'SKILL_IMPORT_BASE64_INVALID' },
    { filename: 'ok.md', contentBase64: b64('---\nname: "Meta"\ndescription: "x"\nmetadata: {"a":1}\n---\nBody'), code: 'SKILL_IMPORT_UNSUPPORTED_FIELD' },
    { filename: 'ok.md', contentBase64: b64('---\nname: "Empty body"\ndescription: "x"\n---\n   \n'), code: 'SKILL_IMPORT_BODY_REQUIRED' },
    { filename: 'ok.md', contentBase64: '', code: 'SKILL_IMPORT_EMPTY_FILE' },
  ];
  for (const item of cases) {
    let error; try { b.pack.importDraft({ filename: item.filename, contentBase64: item.contentBase64 }); } catch (caught) { error = caught; }
    assert.ok(error instanceof SkillPackError, item.code + ' throws SkillPackError'); assert.equal(error.code, 'SKILL_IMPORT_INVALID', item.code + ' outer code'); assert.ok(Array.isArray(error.details.diagnostics), item.code + ' diagnostics'); assert.ok(error.details.diagnostics.some((d) => d.severity === 'error' && d.code === item.code), 'expected diagnostic ' + item.code + ': ' + JSON.stringify(error.details.diagnostics));
    const first = error.details.diagnostics.find((d) => d.code === item.code);
    assert.equal(typeof first.message, 'string'); if (first.code === 'SKILL_FRONTMATTER_INVALID' && first.message === 'invalid frontmatter line') assert.equal(first.line, 3);
  }
  for (const filename of ['../SKILL.md', 'dir/SKILL.md', 'C:\\evil.md', 'C:evil.md', 'SKILL.txt', '', '   ', 'a..md', 'bad\u0000.md']) {
    let error; try { b.pack.importDraft({ filename, contentBase64: b64(MD) }); } catch (caught) { error = caught; }
    assert.ok(error instanceof SkillPackError && error.code === 'SKILL_IMPORT_INVALID', 'filename rejected: ' + JSON.stringify(filename)); assert.ok(error.details.diagnostics.some((d) => d.code === 'SKILL_IMPORT_FILENAME_INVALID'));
  }
  assert.throws(() => b.pack.importDraft({ filename: 'ok.md', contentBase64: b64(MD), path: '/etc/passwd' }), err('SKILL_INVALID'));
  assert.throws(() => b.pack.importDraft({ filename: 'ok.md', contentBase64: b64(MD), actor: 'evil' }), err('SKILL_INVALID'));
  const big = b64('---\nname: "Big"\ndescription: "too big"\n---\n' + 'x'.repeat(40961));
  assert.throws(() => b.pack.importDraft({ filename: 'big.md', contentBase64: big }), (error) => error instanceof SkillPackError && error.code === 'SKILL_IMPORT_TOO_LARGE' && error.details.diagnostics[0].code === 'SKILL_IMPORT_TOO_LARGE');
  assert.equal(snapshot(b), before, 'every rejected import leaves nodes, revisions, outbox and content directories unchanged');
  const header = '---\nname: "Boundary"\ndescription: "exact limit"\n---\n';
  const exactBody = 'a'.repeat(40960 - Buffer.byteLength(header));
  const exact = b.pack.importDraft({ filename: 'boundary.md', contentBase64: b64(header + exactBody) });
  assert.equal(exact.node.state, 'draft'); assert.equal(b.pack.read({ nodeId: exact.node.id }).content.length > 40960, true);
});

test('duplicate normalized content is rejected with existing, same-name content is allowed with a warning', async (t) => {
  const b = await boot(t);
  const first = b.pack.importDraft({ filename: 'first.md', contentBase64: b64(MD) });
  const before = snapshot(b);
  let error; try { b.pack.importDraft({ filename: 'second.md', contentBase64: b64(MD) }); } catch (caught) { error = caught; }
  assert.ok(error instanceof SkillPackError && error.code === 'SKILL_IMPORT_DUPLICATE'); assert.deepEqual(error.details.existing, { id: first.node.id, name: 'Imported checklist', state: 'draft', revision: 1 });
  assert.equal(snapshot(b), before, 'duplicate import has no side effects');
  b.pack.retire({ nodeId: first.node.id, expectedRevision: first.node.revision });
  let retiredError; try { b.pack.importDraft({ filename: 'third.md', contentBase64: b64(MD) }); } catch (caught) { retiredError = caught; }
  assert.ok(retiredError instanceof SkillPackError && retiredError.code === 'SKILL_IMPORT_DUPLICATE'); assert.equal(retiredError.details.existing.state, 'retired', 'duplicates count every state including recycle bin');
  const sameNameMd = ['---', 'name: "Imported checklist"', 'description: "Same name but different content"', '---', '', 'Different body.', ''].join('\n');
  const second = b.pack.importDraft({ filename: 'variant.md', contentBase64: b64(sameNameMd) });
  assert.equal(second.node.state, 'draft'); assert.notEqual(second.node.id, first.node.id); assert.ok(second.warnings.some((w) => w.code === 'SKILL_IMPORT_NAME_CONFLICT' && w.sameNameIds.includes(first.node.id))); assert.equal(b.pack.list().length, 2);
});

test('skill.import switch gates importDraft before parsing or writing and includes switch metadata', async (t) => {
  const b = await boot(t);
  assert.equal(b.switches.get('skill.import').default, true);
  b.switches.setEnabled('skill.import', false);
  const before = snapshot(b);
  assert.throws(() => b.pack.importDraft({ filename: 'off.md', contentBase64: b64(MD) }), (error) => error instanceof SkillPackError && error.code === 'SKILL_FEATURE_DISABLED' && error.details.switchId === 'skill.import');
  assert.throws(() => b.pack.importDraft({ bad: true }), err('SKILL_FEATURE_DISABLED'), 'switch is checked before input validation');
  assert.equal(snapshot(b), before);
  b.switches.setEnabled('skill.import', true);
  assert.equal(b.pack.importDraft({ filename: 'on.md', contentBase64: b64(MD) }).node.state, 'draft');
});

test('blank tags/whenToUse and decoded control, newline, C1 or lone-surrogate field text are typed import diagnostics with no writes', async (t) => {
  const b = await boot(t);
  const before = snapshot(b);
  const bs = String.fromCharCode(92);
  const cases = [
    { field: 'whenToUse', md: ['---', 'name: "Blank when"', 'description: "x"', 'whenToUse: "   "', '---', 'Body'].join('\n') },
    { field: 'whenToUse', md: ['---', 'name: "Escaped C1 when"', 'description: "x"', 'whenToUse: "x' + bs + 'u0085y"', '---', 'Body'].join('\n') },
    { field: 'tags', md: ['---', 'name: "Blank tag"', 'description: "x"', 'tags: ["   ", "ok"]', '---', 'Body'].join('\n') },
    { field: 'tags', md: ['---', 'name: "Escaped NUL tag"', 'description: "x"', 'tags: ["ok", "bad' + bs + 'u0000tag"]', '---', 'Body'].join('\n') },
    { field: 'name', md: ['---', 'name: "bad' + bs + 'u0000name"', 'description: "x"', '---', 'Body'].join('\n') },
    { field: 'name', md: ['---', 'name: "lone' + bs + 'ud800surrogate"', 'description: "x"', '---', 'Body'].join('\n') },
    { field: 'description', md: ['---', 'name: "Escaped newline"', 'description: "line' + bs + 'nbreak"', '---', 'Body'].join('\n') },
  ];
  for (const item of cases) {
    let error; try { b.pack.importDraft({ filename: 'bad-text.md', contentBase64: b64(item.md) }); } catch (caught) { error = caught; }
    assert.ok(error instanceof SkillPackError, 'typed error for ' + item.field); assert.equal(error.code, 'SKILL_IMPORT_INVALID', 'never leaks a 500-class SKILL_INVALID for ' + item.field);
    const diagnostic = error.details.diagnostics.find((entry) => entry.code === 'SKILL_FIELD_INVALID' && entry.field === item.field);
    assert.ok(diagnostic, 'SKILL_FIELD_INVALID diagnostic for ' + item.field + ': ' + JSON.stringify(error.details.diagnostics)); assert.equal(diagnostic.severity, 'error');
  }
  for (const c1 of [0x85, 0x9F]) {
    const md = ['---', 'name: "C1 body ' + c1 + '"', 'description: "x"', '---', 'Body ' + String.fromCharCode(c1) + ' here'].join('\n');
    let error; try { b.pack.importDraft({ filename: 'c1.md', contentBase64: b64(md) }); } catch (caught) { error = caught; }
    assert.ok(error instanceof SkillPackError && error.code === 'SKILL_IMPORT_INVALID', 'C1 in body is a typed import rejection'); assert.ok(error.details.diagnostics.some((entry) => entry.code === 'SKILL_IMPORT_NOT_TEXT'));
  }
  assert.equal(snapshot(b), before, 'typed validation failures create no node, revision, outbox row or content directory');
});

test('a failed writeGate node.create after the import content write removes the orphan revision and skill directory', async (t) => {
  const b = await boot(t); const before = snapshot(b);
  const skillRoot = path.join(b.root, 'content', 'skills');
  b.store.exec("CREATE TRIGGER fail_import_gate BEFORE INSERT ON gam_nodes WHEN NEW.type_id = 'skill.entry' BEGIN SELECT RAISE(ABORT, 'forced import gate failure'); END");
  try { assert.throws(() => b.pack.importDraft({ filename: 'gate.md', contentBase64: b64(MD) }), /forced import gate failure|SQLITE|not authorized/i); }
  finally { b.store.exec('DROP TRIGGER fail_import_gate'); }
  assert.equal(snapshot(b), before, 'gate failure after content write leaves nodes/revisions/outbox/dirs unchanged');
  assert.deepEqual(fs.existsSync(skillRoot) ? fs.readdirSync(skillRoot) : [], [], 'the just-created skillId directory is pruned after the gate failure');
  const ok = b.pack.importDraft({ filename: 'gate-ok.md', contentBase64: b64(MD) }); assert.equal(ok.node.state, 'draft');
});
