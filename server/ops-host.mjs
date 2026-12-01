// The main API can keep serving players while its separate monitoring store is
// being repaired. Only the host starts background work. Admin reads remain lazy.
export function createOpsHost(open, retryMs = 30000) {
  let service, cleanup, timer, requested = false, stopped = false;
  let reason = '', retryAt = 0;

  function unavailable() {
    return Object.assign(new Error(reason || '运维监测正在停止，请稍后重试。'), {
      status: 503, retryAfter: Math.max(1, Math.ceil((retryAt - Date.now()) / 1000)),
    });
  }
  function dispose() {
    const old = service;
    service = undefined;
    if (!old) return cleanup;
    cleanup = Promise.resolve().then(() => old.close()).finally(() => { cleanup = undefined; });
    return cleanup;
  }
  function arm() {
    if (!requested || stopped || timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (!stopped) start();
    }, Math.max(retryAt - Date.now(), cleanup ? retryMs : 1)).unref();
  }
  function failed(error) {
    const setting = /^PLAYER_OPS_[A-Z_]+/u.exec(error.message ?? '')?.[0];
    const next = setting ? '运维采集配置无效，请核对 ' + setting + '。' :
      error.code === 'PLAYER_STORE_BUSY' || [5,6].includes(error.errcode) ? '运维数据库正在被占用，稍后将自动重试。' :
      '运维数据库暂不可用，请核对运维目录权限、磁盘空间及数据库完整性。';
    if (reason !== next) console.warn('[ops] ' + next);
    reason = next;
    retryAt = Date.now() + retryMs;
    dispose()?.catch(() => { /* The monitor releases resources even if its final log cannot be written. */ });
    arm();
    return unavailable();
  }
  function get(force = false) {
    if (stopped || cleanup || (!force && reason && Date.now() < retryAt)) throw unavailable();
    try {
      service ??= open();
      if (requested) service.start();
      clearTimeout(timer); timer = undefined;
      if (reason) console.info('[ops] 运维监测已恢复。');
      reason = ''; retryAt = 0;
      return service;
    } catch (error) { throw failed(error); }
  }
  function start() {
    if (stopped) return false;
    requested = true;
    try { get(true); return true; }
    catch { arm(); return false; }
  }
  return {
    get, start, peek: () => service,
    error(error) {
      // API validation and authorization errors retain their own status.
      if (error.status || !['ERR_SQLITE_ERROR','ERR_INVALID_STATE','EACCES','EPERM','ENOSPC','EROFS','EIO','PLAYER_STORE_BUSY'].includes(error.code)) return error;
      return failed(error);
    },
    stop() {
      stopped = true; requested = false; clearTimeout(timer); timer = undefined;
      return dispose();
    },
  };
}
