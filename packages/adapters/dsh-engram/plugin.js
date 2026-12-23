// plan: K8c-2 DSH Host activation. DSH-only imports live here; all wiring logic is testable in host-plugin-core.js.
import { defineTool } from '@deepseek-ai/dsh-tools';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { createHostPlugin } from './host-plugin-core.js';

const plugin = createHostPlugin({ defineTool, createUserMessage });
export const name = plugin.name;
export const apply = plugin.apply;
