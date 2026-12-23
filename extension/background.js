/* 后台服务worker：负责读取登录 cookie
 *
 * 为什么不直接在页面里读 document.cookie：
 *   拼多多的 pdd_user_id / PDDAccessToken 是 HttpOnly，脚本读不到。
 *   必须用 chrome.cookies API（所以 manifest 里申请了 cookies 权限）。
 */

const DROP = 'https://mobile.yangkeduo.com/';
const NAMES = ['pdd_user_id', 'PDDAccessToken', 'PASS_ID'];

async function getCookie(name) {
  try {
    const c = await chrome.cookies.get({ url: DROP, name: name });
    return c && c.value ? c.value : '';
  } catch (e) {
    return '';
  }
}

async function getSession() {
  const out = { pdd_user_id: '', PDDAccessToken: '', PASS_ID: '' };
  for (const n of NAMES) {
    out[n] = await getCookie(n);
  }

  // 兜底：按域名全量列一遍
  if (!out.pdd_user_id || !out.PDDAccessToken) {
    try {
      const all = await chrome.cookies.getAll({ domain: 'yangkeduo.com' });
      const pick = (n) => {
        const hit = all.find((c) => c.name === n && c.value);
        return hit ? hit.value : '';
      };
      if (!out.pdd_user_id) out.pdd_user_id = pick('pdd_user_id');
      if (!out.PDDAccessToken) out.PDDAccessToken = pick('PDDAccessToken') || pick('PASS_ID');
      if (!out.PASS_ID) out.PASS_ID = pick('PASS_ID');
    } catch (e) { /* 忽略 */ }
  }

  out.ok = Boolean(out.pdd_user_id);
  return out;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'PDD_SESSION') {
    getSession().then(sendResponse, (e) => sendResponse({
      ok: false, pdd_user_id: '', error: String((e && e.message) || e)
    }));
    return true;   // 保持异步通道
  }
  return false;
});
