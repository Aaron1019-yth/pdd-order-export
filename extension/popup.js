const ORDERS_URL = 'https://mobile.yangkeduo.com/orders.html';

document.getElementById('openOrders').addEventListener('click', function () {
  chrome.tabs.create({ url: ORDERS_URL });
  window.close();
});

// 打开小窗时顺便报告登录状态，方便判断为什么抓不到
(function check() {
  const el = document.getElementById('state');
  try {
    chrome.runtime.sendMessage({ type: 'PDD_SESSION' }, function (r) {
      if (chrome.runtime.lastError || !r) {
        el.className = 'bad';
        el.textContent = '⚠ 无法读取登录状态，请重新加载扩展';
        return;
      }
      if (r.pdd_user_id) {
        el.className = 'ok';
        el.textContent = '✓ 已登录　uid ' + String(r.pdd_user_id).slice(0, 5) + '…';
      } else {
        el.className = 'bad';
        el.textContent = '⚠ 未登录　请先在浏览器里登录拼多多';
      }
    });
  } catch (e) {
    el.className = 'bad';
    el.textContent = '⚠ 状态检查失败';
  }
  setTimeout(function () {
    if (el.textContent === '检查登录状态…') {
      el.className = 'bad';
      el.textContent = '⚠ 超时，请重新打开小窗';
    }
  }, 3000);
})();
