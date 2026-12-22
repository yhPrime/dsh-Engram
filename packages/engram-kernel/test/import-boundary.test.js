import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function walk(directory) {
  return readdirSync(directory).flatMap((name) => {
    const full = path.join(directory, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

test('kernel source has no package, host, database or domain imports', () => {
  const files = walk(path.join(root, 'src')).filter((file) => file.endsWith('.js') || file.endsWith('.mjs'));
  assert.ok(files.length > 0);
  const external = [];
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    const specifiers = [...source.matchAll(/\b(?:import|export)\s+(?:[^'\"]*?\s+from\s+)?['\"]([^'\"]+)['\"]/g)].map((match) => match[1]);
    for (const specifier of specifiers) {
      if (!specifier.startsWith('./') && !specifier.startsWith('../')) {
        external.push([path.relative(root, file), specifier]);
      }
    }
  }
  assert.deepEqual(external, [], 'all imports must be relative files inside the kernel');
});

test('kernel package has zero runtime or peer dependencies', () => {
  const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.peerDependencies, undefined);
  assert.equal(pkg.optionalDependencies, undefined);
  assert.match(pkg.version, /^0\.1\.0-k0\.0$/);
});
