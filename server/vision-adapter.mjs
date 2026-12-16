// 多模态图片适配器（基于主干 engine-http 的 PoW / 请求头机制实现，避免引入 keb 的整套 Upstream）
// 流程：从 OpenAI messages 里提取 image_url → 下载/解码 → 上传到网页版 → 轮询到 SUCCESS → 得到 file_id
// 未登录或上传失败时返回空数组，让对话以纯文本方式继续，而不是整体失败。
import { BASE, baseHeaders, humanHeaders } from './http.mjs';
import { getToken, getCookie, getFingerprint, pickAccount } from './accounts.mjs';

const UPLOAD_TARGET = '/api/v0/file/upload_file';
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

/** 从 OpenAI messages 的 content parts 里抓取所有图片 URL（含 image_url.url、data URL、http URL） */
export function extractImageUrls(messages = []) {
  const urls = [];
  for (const m of messages) {
    if (m?.role !== 'user' || !Array.isArray(m.content)) continue;
    for (const part of m.content) {
      if (!part || typeof part !== 'object') continue;
      if (part.type !== 'image_url') continue;
      const u = part.image_url?.url ?? part.image_url ?? part.url;
      if (typeof u === 'string' && (u.startsWith('data:') || /^https?:\/\//.test(u))) urls.push(u);
    }
  }
  return urls;
}

/** data URL / http URL → { buffer, mime, name } */
export async function fetchImage(url, index = 0) {
  if (typeof url !== 'string') return null;
  const dm = url.match(/^data:([^;]+);base64,([\s\S]+)$/);
  if (dm) {
    const mime = dm[1];
    const buf = Buffer.from(dm[2], 'base64');
    if (buf.length > MAX_IMAGE_BYTES) throw new Error('图片过大: ' + (buf.length / 1048576).toFixed(1) + 'MB > 8MB');
    const ext = mime.includes('png') ? 'png' : mime.includes('webp') ? 'webp' : mime.includes('gif') ? 'gif' : 'jpg';
    return { buffer: buf, mime, name: 'image-' + index + '.' + ext };
  }
  if (/^https?:\/\//.test(url)) {
    const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!r.ok) return null;
    const mime = r.headers.get('content-type') || 'image/jpeg';
    const ext = mime.includes('png') ? 'png' : mime.includes('webp') ? 'webp' : 'jpg';
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > MAX_IMAGE_BYTES) throw new Error('图片过大: ' + (buf.length / 1048576).toFixed(1) + 'MB > 8MB');
    return { buffer: buf, mime, name: 'image-' + index + '.' + ext };
  }
  return null;
}

/**
 * 把消息的图片上传到网页版，返回 file_id 列表
 * @param {DeepSeekHttp} engine 引擎实例（提供 powHeader）
 * @param {string[]} urls 图片 URL
 * @param {object} opts { accountId, log }
 */
export async function prepareImages(engine, urls, { accountId = '', log = () => {} } = {}) {
  if (!Array.isArray(urls) || !urls.length) return [];
  const account = pickAccount(accountId ? { prefer: accountId } : {});
  if (!account) { log('[vision] 无可用账号，跳过图片'); return []; }
  const token = getToken(account.id);
  if (!token) { log('[vision] 账号无 token，跳过图片'); return []; }
  const cookie = getCookie(account.id);
  const fp = getFingerprint(account.id) || {};
  const ids = [];

  for (let i = 0; i < urls.length; i++) {
    try {
      const img = await fetchImage(urls[i], i);
      if (!img) continue;
      const pow = await engine.powHeader(token, UPLOAD_TARGET, cookie, fp);
      const form = new FormData();
      form.append('file', new Blob([img.buffer], { type: img.mime }), img.name);
      const res = await fetch(BASE + UPLOAD_TARGET, {
        method: 'POST',
        headers: { ...baseHeaders(token, account.id), ...(cookie ? { cookie } : {}), ...fp, ...humanHeaders(), 'x-ds-pow-response': pow },
        body: form,
        signal: AbortSignal.timeout(60000),
      });
      const text = await res.text();
      let json;
      try { json = JSON.parse(text); } catch { throw new Error('上传响应非 JSON: ' + text.slice(0, 120)); }
      const biz = json?.data ?? {};
      if ((biz.biz_code ?? 0) !== 0) throw new Error('上传失败 code=' + biz.biz_code + ' msg=' + (biz.biz_msg ?? ''));
      const fileId = biz?.biz_data?.id;
      if (!fileId) throw new Error('上传成功但没有 file_id');
      // 轮询到 SUCCESS（PENDING/PARSING 直接发对话会拿空流）
      const ready = await waitForFile(token, account.id, cookie, fp, fileId);
      log('[vision] image ' + i + ' fileId=' + String(fileId).slice(0, 8) + ' status=' + ready.status);
      if (ready.ok) ids.push(fileId);
    } catch (e) {
      log('[vision] 图片 ' + i + ' 处理失败：' + String(e.message || e));
    }
  }
  return ids;
}

async function waitForFile(token, accountId, cookie, fp, fileId, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  let last = 'PENDING';
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 1200));
    try {
      const res = await fetch(BASE + '/api/v0/file/fetch_files?file_ids=' + encodeURIComponent(fileId), {
        headers: { ...baseHeaders(token, accountId), ...(cookie ? { cookie } : {}), ...fp, ...humanHeaders() },
        signal: AbortSignal.timeout(15000),
      });
      const json = JSON.parse(await res.text());
      const f = json?.data?.biz_data?.files?.[0];
      last = f?.status ?? last;
      if (last === 'SUCCESS' || last === 'READY') return { ok: true, status: last };
      if (last === 'FAILED' || last === 'CONTENT_EMPTY' || f?.audit_result === 'reject') return { ok: false, status: last };
    } catch {}
  }
  return { ok: false, status: last };
}
