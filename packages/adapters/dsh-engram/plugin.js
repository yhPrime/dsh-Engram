// plan: K8c-2 DSH Host activation. Resolve DSH-provided helpers from the installed DSH package at
// activation time (bundles may not share its node_modules), then delegate to host-plugin-core.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHostPlugin } from './host-plugin-core.js';

function resolveDshScope() {
  const scopes = [];
  if (typeof process.env.DSH_INSTALL_DIR === 'string' && process.env.DSH_INSTALL_DIR.length > 0) {
    scopes.push(path.dirname(process.env.DSH_INSTALL_DIR));
    scopes.push(process.env.DSH_INSTALL_DIR);
  }
  if (typeof process.resourcesPath === 'string' && process.resourcesPath.length > 0) scopes.push(path.join(process.resourcesPath, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai'));
  scopes.push(path.join(path.dirname(process.execPath), 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai'));
  for (const scope of scopes) {
    try { if (fs.existsSync(path.join(scope, 'dsh-tools', 'lib', 'index.js')) && fs.existsSync(path.join(scope, 'dsh-llm', 'lib', 'index.js'))) return scope; }
    catch { /* try next installation location */ }
  }
  throw new Error('cannot locate the installed DSH @deepseek-ai packages (checked DSH_INSTALL_DIR and app.asar resources)');
}
const siblings = resolveDshScope();
async function importDsh(name, entry) {
  return import(pathToFileURL(path.join(siblings, name, 'lib', entry)).href);
}
const { defineTool } = await importDsh('dsh-tools', 'index.js');
const { createUserMessage, isAgentLoopRequest } = await importDsh('dsh-llm', 'index.js');
const plugin = createHostPlugin({ defineTool, createUserMessage, isAgentLoopRequest });
export const name = plugin.name;
export const inject = plugin.inject;
export const apply = plugin.apply;
