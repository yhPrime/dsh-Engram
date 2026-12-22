// plan: expose the content-addressed blob store as a kernel plugin service.
import { resolveDataRoot } from 'engram-contracts';
import { ContentFs, ContentFsError } from './content-fs.js';

export const CONTENT_FS_SERVICE = 'contentFs';

export const contentFsPlugin = {
  name: 'content-fs',
  normalizeConfig(raw = {}) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new ContentFsError('CONTENT_INVALID_OPTIONS', 'content-fs config must be an object');
    }
    return { dataRoot: resolveDataRoot({ dataRoot: raw.dataRoot }) };
  },
  apply(ctx, config) {
    ctx.provide(CONTENT_FS_SERVICE, new ContentFs(config));
  },
};
