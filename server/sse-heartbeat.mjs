/**
 * v4.0 流式心跳保活
 * ===========================================================================
 * 在已发送流式响应头之后，若 delta 间隔超过 intervalMs，向 SSE 流写入注释行 `: ping`，
 * 防止中间层/代理因长时间无数据判定断连。每次正常写出增量需调用 touch() 重置计时。
 * 定时器 unref，响应结束/关闭时自动停止。
 */
export function createHeartbeat(res, intervalMs, { write = null } = {}) {
  const ms = Number(intervalMs) || 0;
  if (!ms || ms <= 0 || !res || typeof res.write !== 'function') {
    return { touch() {}, stop() {}, enabled: false };
  }
  let timer = null;
  let stopped = false;
  const arm = () => {
    if (stopped) return;
    timer = setTimeout(() => {
      try {
        if (!res.writableEnded) (write || ((s) => res.write(s)))(': ping\n\n');
      } catch {}
      if (!stopped && !res.writableEnded) arm();
    }, ms);
    if (typeof timer.unref === 'function') timer.unref();
  };
  const stop = () => {
    stopped = true;
    if (timer) { clearTimeout(timer); timer = null; }
  };
  const touch = () => {
    if (stopped) return;
    if (timer) { clearTimeout(timer); timer = null; }
    if (!res.writableEnded) arm();
  };
  try { res.once('close', stop); res.once('finish', stop); } catch {}
  arm();
  return { touch, stop, enabled: true };
}
