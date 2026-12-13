// In-memory daily call quota. Persistence and cost accounting land in P3.
export function localDayKey(timestamp) {
  const date = new Date(timestamp);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return date.getFullYear() + '-' + month + '-' + day;
}

export function createQuota(options) {
  const opts = options || {};
  const dailyLimit = Number.isFinite(opts.dailyLimit) ? opts.dailyLimit : 0;
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
  let dayKey = localDayKey(now());
  let used = 0;

  function roll() {
    const current = localDayKey(now());
    if (current !== dayKey) {
      dayKey = current;
      used = 0;
    }
  }

  return {
    take(count) {
      roll();
      const n = count === undefined ? 1 : count;
      if (dailyLimit > 0 && used + n > dailyLimit) {
        const error = new Error('daily LLM call limit reached (' + dailyLimit + ')');
        error.code = 'LLM_QUOTA_EXCEEDED';
        throw error;
      }
      used += n;
    },
    snapshot() {
      roll();
      return { day: dayKey, used, limit: dailyLimit, remaining: dailyLimit > 0 ? Math.max(0, dailyLimit - used) : null };
    },
  };
}
