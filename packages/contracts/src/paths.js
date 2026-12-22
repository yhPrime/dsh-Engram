// plan: resolve the default data root explicitly without touching the filesystem.
import path from 'node:path';
import os from 'node:os';

export const ENGRAM_DIR_NAME = 'engram';

export function resolveDataRoot(options = {}) {
  const { dataRoot, env = process.env, homeDir = os.homedir() } = options ?? {};
  if (dataRoot !== undefined) {
    if (typeof dataRoot !== 'string' || dataRoot.trim().length === 0) {
      throw new TypeError('dataRoot must be a non-empty string');
    }
    return path.resolve(dataRoot);
  }
  const dshHome = env?.DSH_HOME;
  if (typeof dshHome === 'string' && dshHome.trim().length > 0) {
    return path.join(path.resolve(dshHome), ENGRAM_DIR_NAME);
  }
  if (typeof homeDir !== 'string' || homeDir.trim().length === 0) {
    throw new TypeError('cannot resolve the Engram data root: no DSH_HOME or homeDir');
  }
  return path.resolve(homeDir, '.dsh', ENGRAM_DIR_NAME);
}
