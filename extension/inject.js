/* 旁听脚本：运行在页面主环境，只复制页面自己请求到的订单接口响应
 *
 * 作用：如果主动抓取失败（登录态读不到、接口参数变了），
 *      还能把页面已经加载出来的订单救回来。
 * 注意：只读响应，不伪造任何请求。
 */
(function () {
  'use strict';
  if (window.__PDDX_SNIFF__) return;
  window.__PDDX_SNIFF__ = true;

  const HIT = /(order|trade|bought|buyer|itemlist|aristotle)/i;

  function post(url, text) {
    if (!text || text.length < 40) return;
    if (!/^\s*[[{]/.test(text)) return;
    if (!HIT.test(url || '')) return;
    try {
      window.postMessage({ __pddx_capture__: 1, url: String(url || ''), text: String(text) }, '*');
    } catch (e) { /* 忽略 */ }
  }

  const of = window.fetch;
  if (of) {
    window.fetch = function () {
      const url = (arguments[0] && arguments[0].url) || String(arguments[0] || '');
      return of.apply(this, arguments).then(function (res) {
        try {
          if (HIT.test(url) && res && res.clone) {
            res.clone().text().then(function (t) { post(url, t); }, function () {});
          }
        } catch (e) { /* 忽略 */ }
        return res;
      });
    };
  }

  const op = XMLHttpRequest.prototype.open;
  const os = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, u) {
    this.__pddxUrl = u;
    return op.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function () {
    const self = this;
    this.addEventListener('readystatechange', function () {
      if (self.readyState !== 4) return;
      try {
        const t = (self.responseType === '' || self.responseType === 'text')
          ? self.responseText
          : JSON.stringify(self.response);
        post(self.__pddxUrl, t);
      } catch (e) { /* 忽略 */ }
    });
    return os.apply(this, arguments);
  };
})();
