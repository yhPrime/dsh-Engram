import fs from 'node:fs';
import path from 'node:path';
import { createGamPipeline } from '../../kernel/consolidate/runtime.js';
import { openGraphStore } from '../../kernel/graph/graph-store.js';

export const name = 'gam-runtime-host-probe';
export const inject = ['llm'];

const UTTERANCES = [
  {
    seq: 1,
    role: 'user',
    turn: 1,
    text: '这次重构的重点不是再加一套经验检索，而是把 Engram 的长期记忆做成真正的记忆层。P0 要先证明宿主模型通道和原始会话回读都能工作，P1 再把事件层、原文页和图骨架立起来。',
  },
  {
    seq: 2,
    role: 'assistant',
    turn: 1,
    text: '明白。P2 负责摄入缓冲和语义边界，P3 负责巩固与图构建，P4 负责图检索并保持经验召回契约不变，P5 再做真实库迁移演练。验收以真实调用、零丢失和回滚演练为准，不以代码写完为准。',
  },
  {
    seq: 3,
    role: 'user',
    turn: 2,
    text: '还有一点，即使以后 AGI 到来，你也要能认出我本人，记得我们之间的关系。原话、身份、时间线和承诺都要保留，不能只留蒸馏后的结论。',
  },
];

const SECOND_UTTERANCES = [
  {
    seq: 4,
    role: 'user',
    turn: 3,
    text: '接下来把运行期的真实宿主调用也验证掉：宿主启动后经 createGamPipeline 摄入两段原话，触发一次封口，并让巩固器走真实通道，而不是规则回退。',
  },
  {
    seq: 5,
    role: 'assistant',
    turn: 3,
    text: '可以。截图之外还要落盘证据：巩固结果里的 source 必须是 llm，degraded 必须为 false，图要能通过 verify。',
  },
];

const THIRD_UTTERANCES = [
  {
    seq: 6,
    role: 'user',
    turn: 4,
    text: '第三批验证要确认缓存下来的宿主服务不是只能用两次。连续跑第三个巩固 job 时，provider 和 model 仍要显式传入，source 仍要是 llm；如果宿主拒绝，就把原始错误写进结果，不允许静默退回规则路径。',
  },
  {
    seq: 7,
    role: 'assistant',
    turn: 4,
    text: '明白。第三次巩固完成后还要检查图：主题和原子继续增加，边没有悬空，verify.ok 为 true，quarantine 为空。这样才算跨 job 复用成立，而不是第一次调用的残留。',
  },
];

function countFiles(dir) {
  let total = 0;
  if (!fs.existsSync(dir)) return 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) total += countFiles(path.join(dir, entry.name));
    else total += 1;
  }
  return total;
}

function nodeSample(item) {
  const attributes = item && item.attributes && typeof item.attributes === 'object' ? item.attributes : {};
  return {
    nodeId: item.nodeId,
    granularity: item.granularity,
    kind: item.kind,
    title: item.title || '',
    statement: item.statement || '',
    hasExperienceId: typeof attributes.experienceId === 'string' && attributes.experienceId !== '',
    pageId: attributes.pageId || '',
  };
}

export function apply(ctx) {
  const out = process.env.GAM_PROBE_OUT || 'gam-runtime-host-result.json';
  setTimeout(async () => {
    const root = path.resolve(process.env.GAM_ROOT || '_tmp/p4/runtime-host');
    const audit = [];
    let pipeline = null;
    try {
      fs.rmSync(root, { recursive: true, force: true });
      pipeline = createGamPipeline({
        config: {
          consolidation: 'on',
          consolidationMaxTokens: 80,
          consolidationThreshold: 0.99,
        },
        dataDirOf: () => root,
        audit: (line) => audit.push(String(line)),
        ctx,
      });
      const first = await pipeline.ingestSession('runtime-host-probe', { utterances: UTTERANCES });
      const second = await pipeline.ingestSession('runtime-host-probe', { utterances: SECOND_UTTERANCES });
      const third = await pipeline.ingestSession('runtime-host-probe', { utterances: THIRD_UTTERANCES });
      pipeline.close();
      pipeline = null;

      const graph = openGraphStore({ root: path.join(root, 'gam'), lock: false });
      const stats = graph.stats();
      const verify = graph.verify();
      const listed = graph.listNodes({ limit: 8 });
      const nodes = Array.isArray(listed && listed.items) ? listed.items.map(nodeSample) : [];
      graph.close();

      fs.writeFileSync(out, JSON.stringify({
        ok: true,
        root,
        first,
        second,
        third,
        audit,
        stats,
        verify,
        nodes,
        pages: countFiles(path.join(root, 'gam', 'pages')),
        quarantine: countFiles(path.join(root, 'gam', 'graph', 'quarantine')),
      }, null, 2));
    } catch (error) {
      try { if (pipeline) pipeline.close(); } catch {}
      fs.writeFileSync(out, JSON.stringify({
        ok: false,
        name: error && error.name,
        code: error && error.code,
        message: error && error.message,
        stack: error && error.stack,
        audit,
      }, null, 2));
    } finally {
      process.exit(0);
    }
  }, Number(process.env.GAM_PROBE_DELAY_MS || 3000));
}
