// plan: K8c-2 DSH Host activation. Resolve DSH-provided helpers from the installed DSH package at
// activation time (bundles may not share its node_modules), then delegate to host-plugin-core.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHostPlugin } from './host-plugin-core.js';

const installDir = process.env.DSH_INSTALL_DIR;
if (typeof installDir !== 'string' || installDir.length === 0) throw new Error('DSH_INSTALL_DIR is required to load dsh-engram host entry');
const siblings = path.dirname(installDir);
async function importDsh(name, entry) {
  return import(pathToFileURL(path.join(siblings, name, 'lib', entry)).href);
}
const { defineTool } = await importDsh('dsh-tools', 'index.js');
const { createUserMessage } = await importDsh('dsh-llm', 'index.js');
const plugin = createHostPlugin({ defineTool, createUserMessage });
export const name = plugin.name;
export const inject = plugin.inject;
export const apply = plugin.apply;
