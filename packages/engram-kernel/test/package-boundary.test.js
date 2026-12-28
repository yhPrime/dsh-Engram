// plan: consumer-facing boundary checks for engram-kernel K0. Every path derives
// from import.meta.url, so the suite is portable between machines. The only
// writes are `npm pack` output and extracted files inside the OS temp directory.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { gunzipSync } from 'node:zlib';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(PACKAGE_ROOT, '..', '..');
const SRC_ROOT = path.join(PACKAGE_ROOT, 'src');
const pkg = JSON.parse(readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8'));
const read = (relative) => readFileSync(path.join(PACKAGE_ROOT, ...relative.split('/')), 'utf8');

const PUBLIC_EXPORTS = [
  'AuditLog',
  'CapabilityRegistry',
  'CapabilitySlot',
  'ContractRegistry',
  'FEATURE_SWITCH_REQUIRED_FIELDS',
  'FEATURE_SWITCH_SCHEMA',
  'FeatureSwitchManifest',
  'Kernel',
  'KernelError',
  'PluginHandle',
  'createKernel',
  'isVersionCompatible',
  'parseVersion',
  'validateSwitchEntry',
];

const SHIPPED_SOURCE_FILES = [
  'audit.js',
  'capability.js',
  'contract.js',
  'index.js',
  'kernel.js',
  'switch-manifest.js',
  'vendor/cordis-core.js',
];

// npm always adds package.json plus LICENSE/README even when they are not in `files`.
const EXPECTED_PACKED_FILES = [
  'LICENSE',
  'PROVENANCE.md',
  'README.md',
  'THIRD_PARTY_NOTICES.md',
  'package.json',
  'src/audit.js',
  'src/capability.js',
  'src/contract.js',
  'src/index.js',
  'src/kernel.js',
  'src/switch-manifest.js',
  'src/vendor/cordis-core.js',
];

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const sha512base64 = (bytes) => createHash('sha512').update(bytes).digest('base64');
const sha1 = (bytes) => createHash('sha1').update(bytes).digest('hex');
const toPosix = (value) => value.split(path.sep).join('/');

function walk(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

const sourceFiles = walk(SRC_ROOT).map((file) => toPosix(path.relative(SRC_ROOT, file))).sort();

// plan: a small JS lexer. It blanks comments (and, optionally, string/template
// literal text) so module-level assertions cannot be fooled by prose or by
// keywords that only occur inside strings. Template expressions stay code.
function stripJs(source, { maskStrings }) {
  const out = source.split('');
  const n = source.length;
  const blank = (from, to) => {
    for (let i = from; i < to; i++) if (out[i] !== '\n' && out[i] !== '\r') out[i] = ' ';
  };
  const blankString = (from, to) => { if (maskStrings) blank(from, to); };
  let i = 0;
  function code(stopAtBrace) {
    let depth = 0;
    while (i < n) {
      const ch = source[i];
      if (ch === '/' && source[i + 1] === '/') {
        const start = i;
        i += 2;
        while (i < n && source[i] !== '\n') i++;
        blank(start, i);
        continue;
      }
      if (ch === '/' && source[i + 1] === '*') {
        const start = i;
        i += 2;
        while (i < n && !(source[i] === '*' && source[i + 1] === '/')) i++;
        i = Math.min(n, i + 2);
        blank(start, i);
        continue;
      }
      if (ch === "'" || ch === '"') {
        const start = i;
        i++;
        while (i < n) {
          if (source[i] === '\\') { i += 2; continue; }
          if (source[i] === ch) { i++; break; }
          i++;
        }
        blankString(start, i);
        continue;
      }
      if (ch === '`') { template(); continue; }
      if (stopAtBrace) {
        if (ch === '{') depth++;
        else if (ch === '}') {
          if (depth === 0) { i++; return; }
          depth--;
        }
      }
      i++;
    }
  }
  function template() {
    i++;
    let chunk = i;
    while (i < n) {
      const ch = source[i];
      if (ch === '\\') { i += 2; continue; }
      if (ch === '`') { i++; blankString(chunk, i); return; }
      if (ch === '$' && source[i + 1] === '{') {
        blankString(chunk, i + 2);
        i += 2;
        code(true);
        chunk = i;
        continue;
      }
      i++;
    }
    blankString(chunk, i);
  }
  code(false);
  return out.join('');
}

const codeMask = (source) => stripJs(source, { maskStrings: true });
const withoutComments = (source) => stripJs(source, { maskStrings: false });

const SPECIFIER_PATTERNS = [
  /\b(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g,
  /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
];

function moduleSpecifiers(source) {
  const text = withoutComments(source);
  const found = [];
  for (const pattern of SPECIFIER_PATTERNS) {
    for (const match of text.matchAll(pattern)) found.push(match[1]);
  }
  return found;
}

function assertExactCase(baseDir, specifier, label) {
  let current = baseDir;
  for (const segment of specifier.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') { current = path.dirname(current); continue; }
    assert.ok(readdirSync(current).includes(segment), `${label}: '${segment}' does not match on-disk casing`);
    current = path.join(current, segment);
  }
}

function parseTar(gzipBytes) {
  const tar = gunzipSync(gzipBytes);
  const entries = [];
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const name = header.subarray(0, 100).toString('utf8').replace(/\0.*$/s, '');
    const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/s, '');
    const size = Number.parseInt(header.subarray(124, 136).toString('latin1').replace(/\0.*$/s, '').trim(), 8);
    const type = String.fromCharCode(header[156]);
    const bodyStart = offset + 512;
    const fullName = prefix ? `${prefix}/${name}` : name;
    entries.push({ name: fullName, type, size, data: tar.subarray(bodyStart, bodyStart + size) });
    offset = bodyStart + Math.ceil(size / 512) * 512;
  }
  return entries;
}

let packPromise;

function npmInvocation(args) {
  const cliCandidates = [];
  if (process.env.npm_execpath && /\.[cm]?js$/i.test(process.env.npm_execpath)) cliCandidates.push(process.env.npm_execpath);
  const nodeDirs = [path.dirname(process.execPath)];
  try { nodeDirs.push(path.dirname(realpathSync(process.execPath))); } catch { /* best effort */ }
  for (const dir of nodeDirs) {
    cliCandidates.push(path.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'));
    cliCandidates.push(path.join(dir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'));
  }
  const npmCli = cliCandidates.find((candidate) => existsSync(candidate));
  if (npmCli) return { command: process.execPath, args: [npmCli, ...args] };
  if (process.platform === 'win32') {
    // cmd.exe resolves npm.cmd; the flags here are fixed literals with no user input.
    return { command: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', ['npm', ...args].join(' ')] };
  }
  return { command: 'npm', args };
}

function performPack() {
  const destination = mkdtempSync(path.join(tmpdir(), 'engram-kernel-pack-'));
  try {
    const env = {
      ...process.env,
      npm_config_pack_destination: destination,
      npm_config_update_notifier: 'false',
      npm_config_fund: 'false',
      npm_config_audit: 'false',
    };
    const invocation = npmInvocation(['pack', '--json', '--ignore-scripts']);
    const result = spawnSync(invocation.command, invocation.args, { cwd: PACKAGE_ROOT, env, encoding: 'utf8' });
    assert.equal(result.error, undefined, `could not start npm pack: ${result.error?.message}`);
    assert.equal(result.status, 0, `npm pack failed (status ${result.status}):\n${result.stderr}`);
    const text = result.stdout;
    const start = text.indexOf('[');
    assert.ok(start >= 0, `npm pack --json produced no JSON: ${text.slice(0, 300)}`);
    const [info] = JSON.parse(text.slice(start));
    const tarball = readFileSync(path.join(destination, info.filename));
    const entries = new Map();
    for (const entry of parseTar(tarball)) {
      if (entry.type !== '0' && entry.type !== '\0') continue;
      assert.ok(entry.name.startsWith('package/'), `unexpected tar entry prefix: ${entry.name}`);
      entries.set(entry.name.slice('package/'.length), entry.data);
    }
    return { info, tarball, entries };
  } finally {
    rmSync(destination, { recursive: true, force: true });
  }
}

function getPack() {
  packPromise ??= Promise.resolve().then(performPack);
  return packPromise;
}

test('public export surface matches the K0 snapshot exactly', async () => {
  const mod = await import(pathToFileURL(path.join(SRC_ROOT, 'index.js')).href);
  assert.deepEqual(Object.keys(mod).sort(), PUBLIC_EXPORTS);
  assert.equal('default' in mod, false, 'the kernel must not grow an implicit default export');
});

test('export kinds, frozen schema constants and required-field snapshot are stable', async () => {
  const mod = await import(pathToFileURL(path.join(SRC_ROOT, 'index.js')).href);
  for (const name of PUBLIC_EXPORTS) {
    const expectedKind = name === 'FEATURE_SWITCH_REQUIRED_FIELDS' || name === 'FEATURE_SWITCH_SCHEMA' ? 'object' : 'function';
    assert.equal(typeof mod[name], expectedKind, `${name} must stay a ${expectedKind}`);
  }
  assert.equal(Object.isFrozen(mod.FEATURE_SWITCH_REQUIRED_FIELDS), true);
  assert.deepEqual([...mod.FEATURE_SWITCH_REQUIRED_FIELDS], ['id', 'title', 'owner', 'default', 'effect']);
  assert.equal(Object.isFrozen(mod.FEATURE_SWITCH_SCHEMA), true);
  assert.equal(mod.FEATURE_SWITCH_SCHEMA.title, 'Engram Feature Switch Entry');
  assert.equal(mod.FEATURE_SWITCH_SCHEMA.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.equal(mod.KernelError.prototype instanceof Error, true);
});

test('package self-reference resolves to the same public surface and blocks deep imports', async () => {
  const viaSelf = await import('engram-kernel');
  assert.deepEqual(Object.keys(viaSelf).sort(), PUBLIC_EXPORTS);
  await assert.rejects(
    import('engram-kernel/src/kernel.js'),
    (error) => error?.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED',
  );
  await assert.rejects(
    import('engram-kernel/package.json'),
    (error) => error?.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED',
  );
});

test('package.json exposes only the ESM entry, an allowlisted files set and Node >=24', () => {
  assert.equal(pkg.name, 'engram-kernel');
  assert.equal(pkg.type, 'module');
  assert.deepEqual(pkg.exports, { '.': './src/index.js' });
  assert.equal(pkg.main, undefined, 'a root main field would bypass the exports map');
  assert.deepEqual(pkg.engines, { node: '>=24' });
  assert.ok(existsSync(path.join(SRC_ROOT, 'index.js')), 'exports target must exist');
  assert.ok(Array.isArray(pkg.files), 'files must be an explicit allowlist');
  for (const required of ['src', 'README.md', 'PROVENANCE.md', 'THIRD_PARTY_NOTICES.md']) {
    assert.ok(pkg.files.includes(required), `files must include ${required}`);
  }
  for (const entry of pkg.files) {
    assert.ok(!path.isAbsolute(entry) && !entry.includes('\\') && !entry.split('/').includes('..'),
      `files entry must be a plain package-relative path: ${entry}`);
    assert.ok(!entry.includes('*'), `files must not broaden the allowlist with a glob: ${entry}`);
    assert.ok(existsSync(path.join(PACKAGE_ROOT, ...entry.split('/'))), `files entry does not exist: ${entry}`);
  }
  assert.equal(pkg.scripts?.test, 'node --test "test/*.test.js"');
});

test('package.json declares no runtime, peer, optional, bundled or dev dependencies', () => {
  for (const field of [
    'dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies',
    'bundledDependencies', 'bundleDependencies', 'overrides', 'workspaces',
  ]) {
    assert.equal(pkg[field], undefined, `${field} must stay absent from the kernel package`);
  }
});

test('root lockfile pins only local workspace packages and their internal contract link', () => {
  const lockPath = path.join(REPO_ROOT, 'package-lock.json');
  assert.ok(existsSync(lockPath), 'workspace package-lock.json must exist next to the package');
  const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
  const expectedNames = [
    'node_modules/dsh-engram', 'node_modules/engram-auto-production', 'node_modules/engram-background-jobs', 'node_modules/engram-client-adapter', 'node_modules/engram-command-api', 'node_modules/engram-content-fs', 'node_modules/engram-contracts', 'node_modules/engram-disclosure-gate', 'node_modules/engram-embedding-local',
    'node_modules/engram-experience-pack', 'node_modules/engram-feature-switch-hub', 'node_modules/engram-gam-graph', 'node_modules/engram-governance',
    'node_modules/engram-graph-organize', 'node_modules/engram-index-engine', 'node_modules/engram-kernel', 'node_modules/engram-memory-pack', 'node_modules/engram-rule-pack', 'node_modules/engram-schema-registry',
    'node_modules/engram-server-adapter', 'node_modules/engram-skill-pack', 'node_modules/engram-sleep-runtime', 'node_modules/engram-sqlite-store', 'node_modules/engram-ui-shell',
    'node_modules/engram-view-api', 'node_modules/engram-write-gate',
    'packages/adapters/client-adapter', 'packages/adapters/dsh-engram', 'packages/adapters/server-adapter', 'packages/contracts', 'packages/engram-kernel', 'packages/packs/experience', 'packages/packs/memory', 'packages/packs/rule', 'packages/packs/skill',
    'packages/system/auto-production', 'packages/system/background-jobs', 'packages/system/command-api', 'packages/system/content-fs', 'packages/system/disclosure-gate', 'packages/system/embedding-local', 'packages/system/feature-switch-hub', 'packages/system/gam-graph',
    'packages/system/governance', 'packages/system/graph-organize', 'packages/system/index-engine', 'packages/system/schema-registry',
    'packages/system/sleep-runtime', 'packages/system/sqlite-store', 'packages/system/view-api', 'packages/system/write-gate',
    'packages/ui/ui-shell',
  ];
  assert.deepEqual(Object.keys(lock.packages).sort(), ['', ...expectedNames].sort());
  const localNames = new Set(['dsh-engram', 'engram-auto-production', 'engram-background-jobs', 'engram-client-adapter', 'engram-command-api', 'engram-content-fs', 'engram-contracts', 'engram-disclosure-gate', 'engram-embedding-local', 'engram-experience-pack', 'engram-feature-switch-hub',
    'engram-gam-graph', 'engram-governance', 'engram-graph-organize', 'engram-index-engine', 'engram-kernel', 'engram-memory-pack', 'engram-rule-pack', 'engram-schema-registry',
    'engram-server-adapter', 'engram-skill-pack', 'engram-sleep-runtime', 'engram-sqlite-store', 'engram-ui-shell', 'engram-view-api', 'engram-write-gate']);
  for (const [location, meta] of Object.entries(lock.packages)) {
    for (const field of ['devDependencies', 'optionalDependencies', 'peerDependencies']) {
      assert.equal(meta[field], undefined, `${location || '<root>'} must not declare ${field}`);
    }
    for (const name of Object.keys(meta.dependencies ?? {})) {
      assert.ok(localNames.has(name), `${location || '<root>'} may only depend on local workspace packages, got ${name}`);
    }
  }
  for (const [name, target] of [
    ['engram-auto-production', 'packages/system/auto-production'],
    ['engram-contracts', 'packages/contracts'],
    ['engram-kernel', 'packages/engram-kernel'],
    ['engram-sqlite-store', 'packages/system/sqlite-store'],
    ['engram-content-fs', 'packages/system/content-fs'],
    ['engram-schema-registry', 'packages/system/schema-registry'],
    ['engram-gam-graph', 'packages/system/gam-graph'],
    ['engram-write-gate', 'packages/system/write-gate'],
    ['engram-feature-switch-hub', 'packages/system/feature-switch-hub'],
    ['engram-governance', 'packages/system/governance'],
    ['engram-graph-organize', 'packages/system/graph-organize'],
    ['engram-memory-pack', 'packages/packs/memory'],
    ['engram-experience-pack', 'packages/packs/experience'],
    ['engram-skill-pack', 'packages/packs/skill'],
    ['engram-rule-pack', 'packages/packs/rule'],
    ['engram-embedding-local', 'packages/system/embedding-local'],
    ['engram-index-engine', 'packages/system/index-engine'],
    ['engram-disclosure-gate', 'packages/system/disclosure-gate'],
    ['engram-sleep-runtime', 'packages/system/sleep-runtime'],
    ['engram-server-adapter', 'packages/adapters/server-adapter'],
    ['engram-command-api', 'packages/system/command-api'],
    ['engram-client-adapter', 'packages/adapters/client-adapter'],
    ['dsh-engram', 'packages/adapters/dsh-engram'],
    ['engram-view-api', 'packages/system/view-api'],
    ['engram-ui-shell', 'packages/ui/ui-shell'],
  ]) {
    assert.deepEqual(lock.packages[`node_modules/${name}`], { resolved: target, link: true });
  }
  assert.equal(lock.packages['packages/engram-kernel'].version, pkg.version);
  assert.deepEqual(lock.packages['packages/system/sqlite-store'].dependencies, { 'engram-contracts': '0.1.0-k11.0' });
  assert.deepEqual(lock.packages['packages/system/content-fs'].dependencies, { 'engram-contracts': '0.1.0-k11.0' });
  assert.deepEqual(lock.packages['packages/system/gam-graph'].dependencies, { 'engram-contracts': '0.1.0-k11.0', 'engram-sqlite-store': '0.1.0-k1.0' });
  assert.deepEqual(lock.packages['packages/system/write-gate'].dependencies, {
    'engram-contracts': '0.1.0-k11.0', 'engram-gam-graph': '0.1.0-k2.0', 'engram-schema-registry': '0.1.0-k2.0',
  });
  assert.equal(lock.packages['packages/contracts'].version, '0.1.0-k11.0');
});

test('package ships its own MIT LICENSE and declares license: MIT', () => {
  assert.equal(pkg.license, 'MIT');
  assert.ok(existsSync(path.join(PACKAGE_ROOT, 'LICENSE')), 'the package directory must contain its own LICENSE');
  const license = read('LICENSE');
  assert.match(license, /^MIT License\r?\n/);
  assert.match(license, /Copyright \(c\) 2026 yhPrime/);
  assert.match(license, /Permission is hereby granted, free of charge/);
  assert.match(license, /THE SOFTWARE IS PROVIDED "AS IS"/);
  assert.ok(license.length > 900, 'the full MIT text, not a stub, is expected');
  assert.notEqual(license, read('THIRD_PARTY_NOTICES.md'), 'own-code license and third-party notice must stay separate documents');
});

test('every module specifier in shipped src is relative, inside src, and exact-case on disk', () => {
  assert.deepEqual(sourceFiles, SHIPPED_SOURCE_FILES);
  let count = 0;
  for (const relative of sourceFiles) {
    const file = path.join(SRC_ROOT, ...relative.split('/'));
    const dir = path.dirname(file);
    for (const specifier of moduleSpecifiers(readFileSync(file, 'utf8'))) {
      count++;
      assert.ok(specifier.startsWith('./') || specifier.startsWith('../'),
        `src/${relative}: module specifier must be package-relative: ${specifier}`);
      assert.ok(!specifier.includes('\\'), `src/${relative}: specifier must use forward slashes: ${specifier}`);
      assert.ok(!/^(?:node:|[a-z][a-z0-9+.-]*:)/i.test(specifier), `src/${relative}: URL/builtin specifier is forbidden: ${specifier}`);
      const resolved = path.resolve(dir, specifier);
      const inside = path.relative(SRC_ROOT, resolved);
      assert.ok(inside !== '' && !inside.startsWith('..') && !path.isAbsolute(inside),
        `src/${relative}: specifier escapes src: ${specifier}`);
      assert.ok(existsSync(resolved) && statSync(resolved).isFile(), `src/${relative}: missing target: ${specifier}`);
      assertExactCase(dir, specifier, `src/${relative} -> ${specifier}`);
    }
  }
  assert.ok(count >= 12, `expected the real static import graph, found only ${count} specifiers`);
});

test('shipped src has no dynamic import(), require, eval, Function constructor or process escape', () => {
  const rules = [
    ['dynamic import()', /\bimport\s*\(/],
    ['require', /\brequire\b/],
    ['createRequire', /\bcreateRequire\b/],
    ['process', /\bprocess\b/],
    ['getBuiltinModule', /\bgetBuiltinModule\b/],
    ['globalThis', /\bglobalThis\b/],
    ['Deno/Bun global', /\b(?:Deno|Bun)\b/],
    ['eval()', /\beval\s*\(/],
    ['Function constructor', /\bFunction\s*\(/],
  ];
  for (const relative of sourceFiles) {
    const code = codeMask(readFileSync(path.join(SRC_ROOT, ...relative.split('/')), 'utf8'));
    for (const [label, pattern] of rules) {
      assert.doesNotMatch(code, pattern, `src/${relative} contains a forbidden ${label} escape`);
    }
  }
});

test('shipped src exposes no network, filesystem, process, worker or browser-storage API tokens', () => {
  const forbidden = [
    'fetch', 'WebSocket', 'XMLHttpRequest', 'EventSource', 'sendBeacon', 'navigator',
    'Worker', 'SharedWorker', 'WebTransport', 'node:',
    'fs', 'http', 'https', 'http2', 'net', 'tls', 'dgram', 'dns', 'child_process',
    'worker_threads', 'cluster', 'vm', 'inspector', 'repl', 'sqlite', 'sqlite3',
    'localStorage', 'sessionStorage', 'indexedDB', 'document', 'window',
  ];
  for (const relative of sourceFiles) {
    const code = codeMask(readFileSync(path.join(SRC_ROOT, ...relative.split('/')), 'utf8'));
    for (const token of forbidden) {
      const pattern = token.endsWith(':') ? new RegExp(`\\b${token}`) : new RegExp(`\\b${token}\\b`);
      assert.doesNotMatch(code, pattern, `src/${relative} must not reference ${token}`);
    }
  }
});

test('the only URL in shipped src is the JSON Schema $schema identifier', () => {
  const urlPattern = /\b(?:https?|wss?|ftp):\/\/[^\s'"`<>()\]}]+/g;
  const urls = sourceFiles.flatMap((relative) =>
    withoutComments(readFileSync(path.join(SRC_ROOT, ...relative.split('/')), 'utf8')).match(urlPattern) ?? []);
  assert.deepEqual(urls, ['https://json-schema.org/draft/2020-12/schema']);
});

test('vendored Cordis copy keeps MIT attribution, inlined helpers and no imports of its own', () => {
  const vendor = read('src/vendor/cordis-core.js');
  const header = vendor.split(/\r?\n/).slice(0, 8).join('\n');
  assert.match(header, /@deepseek-ai\/cordis 4\.2\.1/);
  assert.match(header, /@deepseek-ai\/cosmokit 1\.10\.1/);
  assert.match(header, /\bMIT\b/);
  assert.match(header, /THIRD_PARTY_NOTICES\.md/);
  assert.deepEqual(moduleSpecifiers(vendor), [], 'the vendored file must be fully inlined');
  for (const helper of ['defineProperty', 'isNullable', 'tokenize', 'hyphenate']) {
    assert.match(vendor, new RegExp(`function ${helper}\\(`), `inlined cosmokit helper missing: ${helper}`);
  }
});

test('npm pack tarball contains exactly the allowlisted deliverables and no local artifacts', async () => {
  const { info, entries } = await getPack();
  const tarPaths = [...entries.keys()].sort();
  const jsonPaths = info.files.map((file) => file.path).sort();
  assert.deepEqual(tarPaths, EXPECTED_PACKED_FILES);
  assert.deepEqual(jsonPaths, EXPECTED_PACKED_FILES);
  assert.ok(tarPaths.includes('LICENSE'), 'the packed package must carry its own LICENSE');
  for (const required of ['package.json', 'README.md', 'PROVENANCE.md', 'THIRD_PARTY_NOTICES.md', 'LICENSE']) {
    assert.ok(tarPaths.includes(required), `pack must include ${required}`);
  }
  for (const pathInPack of tarPaths) {
    assert.ok(!/(^|\/)(?:\.git|\.release|node_modules|_tmp|备份|backups?|test|coverage|dist|\.exp)(\/|$)/i.test(pathInPack),
      `pack must not contain local or backup artifacts: ${pathInPack}`);
    assert.ok(!/\.(?:tgz|bak|log|orig|tmp)$/i.test(pathInPack), `pack must not contain transient files: ${pathInPack}`);
    assert.ok(!pathInPack.includes('\\') && !pathInPack.split('/').includes('..') && !path.isAbsolute(pathInPack),
      `packed path must stay package-relative: ${pathInPack}`);
    const onDisk = readFileSync(path.join(PACKAGE_ROOT, ...pathInPack.split('/')));
    assert.ok(entries.get(pathInPack).equals(onDisk), `packed bytes differ from the working tree for ${pathInPack}`);
  }
  for (const relative of sourceFiles) {
    assert.ok(tarPaths.includes(`src/${relative}`), `every shipped source file must be packed: src/${relative}`);
  }
  assert.equal(info.entryCount, EXPECTED_PACKED_FILES.length);
});

test('npm pack metadata (shasum, integrity, size, unpackedSize) matches the tarball bytes', async () => {
  const { info, tarball } = await getPack();
  assert.equal(info.name, pkg.name);
  assert.equal(info.version, pkg.version);
  assert.equal(info.filename, `${pkg.name}-${pkg.version}.tgz`);
  assert.equal(info.size, tarball.length);
  assert.equal(info.shasum, sha1(tarball));
  assert.equal(info.integrity, `sha512-${sha512base64(tarball)}`);
  assert.equal(info.unpackedSize, info.files.reduce((sum, file) => sum + file.size, 0));
  assert.equal(info.entryCount, info.files.length);
  assert.deepEqual(info.bundled, []);
});

test('packed tarball is self-contained: extracted package imports and runs a plugin without node_modules', async () => {
  const { entries } = await getPack();
  const extracted = mkdtempSync(path.join(tmpdir(), 'engram-kernel-extract-'));
  try {
    for (const [relative, data] of entries) {
      assert.ok(!path.isAbsolute(relative) && !relative.split('/').includes('..'), `unsafe tar path: ${relative}`);
      const target = path.join(extracted, ...relative.split('/'));
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, data);
    }
    assert.equal(existsSync(path.join(extracted, 'node_modules')), false);
    const mod = await import(pathToFileURL(path.join(extracted, 'src', 'index.js')).href);
    assert.deepEqual(Object.keys(mod).sort(), PUBLIC_EXPORTS);
    const kernel = mod.createKernel({ name: 'packed-smoke' });
    const handle = kernel.plugin({
      name: 'packed-smoke-plugin',
      apply(ctx, config) { ctx.provide('exampleService', { value: config.value }); },
    }, { value: 7 });
    await handle.whenReady();
    assert.equal(handle.state, 'active');
    assert.deepEqual(kernel.ctx.get('exampleService'), { value: 7 });
    await kernel.dispose();
    assert.equal(handle.state, 'stopped');
  } finally {
    rmSync(extracted, { recursive: true, force: true });
  }
});

test('PROVENANCE vendor size and SHA-256 match the shipped vendored file', () => {
  const provenance = read('PROVENANCE.md');
  const vendorBytes = readFileSync(path.join(SRC_ROOT, 'vendor', 'cordis-core.js'));
  const copied = provenance.match(/复制后位置：`src\/vendor\/cordis-core\.js`，([\d,]+) B \/ SHA-256 `([0-9a-f]{64})`/);
  assert.ok(copied, 'PROVENANCE must record the copied vendor file size and SHA-256');
  assert.equal(Number(copied[1].replaceAll(',', '')), vendorBytes.length);
  assert.equal(copied[2], sha256(vendorBytes));
  assert.equal(vendorBytes.length, 69109);
  const upstream = provenance.match(/源文件：([\d,]+) B \/ SHA-256 `([0-9a-f]{64})`/);
  assert.ok(upstream, 'PROVENANCE must record the upstream source file hash');
  assert.notEqual(upstream[2], copied[2], 'the modified copy must not claim to be byte-identical to upstream');
  assert.match(provenance, /@deepseek-ai\/cordis 4\.2\.1/);
  assert.match(provenance, /@deepseek-ai\/cosmokit 1\.10\.1/);
  assert.match(provenance, /\bMIT\b/);
});

test('THIRD_PARTY_NOTICES embeds the MIT text that reconstructs the recorded upstream LICENSE hash', () => {
  const provenance = read('PROVENANCE.md');
  const notices = read('THIRD_PARTY_NOTICES.md');
  const recorded = provenance.match(/上游 LICENSE：([\d,]+) B \/ SHA-256 `([0-9a-f]{64})`/);
  assert.ok(recorded, 'PROVENANCE must record the upstream LICENSE size and SHA-256');
  const block = notices.match(/Permission is hereby granted[\s\S]*?SOFTWARE\./);
  assert.ok(block, 'THIRD_PARTY_NOTICES must contain the full MIT permission and warranty text');
  const reconstructed = `MIT License\n\nCopyright (c) 2021-present Shigma\n\n${block[0]}\n`;
  const bytes = Buffer.from(reconstructed, 'utf8');
  assert.equal(bytes.length, 1071);
  assert.equal(Number(recorded[1].replaceAll(',', '')), bytes.length);
  assert.equal(recorded[2], sha256(bytes));
  assert.equal((notices.match(/Copyright \(c\) 2021-present Shigma/g) ?? []).length, 2,
    'both cordis and cosmokit must carry their copyright attribution');
  assert.match(notices, /@deepseek-ai\/cordis 4\.2\.1/);
  assert.match(notices, /@deepseek-ai\/cosmokit 1\.10\.1/);
  assert.match(notices, /MIT License/);
});

test('README and provenance cross-reference the licence and attribution documents', () => {
  const readme = read('README.md');
  const provenance = read('PROVENANCE.md');
  assert.ok(readme.includes('PROVENANCE.md'), 'README must point at PROVENANCE.md');
  assert.ok(readme.includes('THIRD_PARTY_NOTICES.md'), 'README must point at THIRD_PARTY_NOTICES.md');
  assert.match(readme, /Engram v5 的自持内核/);
  assert.match(readme, /Node >= ?24/);
  assert.match(readme, /零(?:运行时)?外部依赖/);
  assert.ok(provenance.includes('THIRD_PARTY_NOTICES.md'), 'PROVENANCE must point at the MIT notice text');
  assert.match(provenance, /@deepseek-ai\/cordis 4\.2\.1/);
  assert.match(provenance, /@deepseek-ai\/cosmokit 1\.10\.1/);
  assert.match(provenance, /src\/vendor\/cordis-core\.js/);
});

test('shipped manifests and text files embed no machine-specific absolute paths', () => {
  for (const entry of [...pkg.files, pkg.exports['.']]) {
    assert.ok(!path.isAbsolute(entry) && !entry.includes('\\') && !entry.split('/').includes('..'),
      `manifest path must be package-relative: ${entry}`);
  }
  const shippedText = [
    ...sourceFiles.map((relative) => `src/${relative}`),
    'package.json', 'LICENSE', 'README.md', 'PROVENANCE.md', 'THIRD_PARTY_NOTICES.md',
  ];
  for (const relative of shippedText) {
    const text = read(relative);
    assert.doesNotMatch(text, /(?:^|[^A-Za-z])[A-Za-z]:[\\/]/m, `${relative} must not embed a Windows drive path`);
    assert.doesNotMatch(text, /(?:^|[\s("'])\/(?:Users|home|root)\//m, `${relative} must not embed a POSIX home directory path`);
  }
});
