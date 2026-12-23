/* pdd买家订单导出 · 页面脚本
 *
 * 接口：POST mobile.yangkeduo.com/proxy/api/api/aristotle/order_list_v4
 * type 四个桶：all / unpaid / unshipping / unreceived（已签收在 unreceived）
 * offset 是游标不是页码，传空 = 从最新订单开始
 * 金额单位是分，order_time 是毫秒时间戳
 */
(function () {
  'use strict';
  if (window.__PDD_EXPORT_EXT__) return;

  const API = 'https://mobile.yangkeduo.com/proxy/api/api/aristotle/order_list_v4';
  const PAGE_SIZE = 50;
  const GAP = 350;
  const BUCKET_FULL = 'all';

  // 状态筛选分组：关键字按拼多多返回的状态原文做包含匹配
  const STATUS_GROUPS = [
    ['已签收', ['已签收']],
    ['待收货', ['待收货']],
    ['待发货', ['待发货']],
    ['待付款', ['待付款']],
    ['已完成', ['已完成', '已评价', '交易成功', '已收货']],
    ['退款售后', ['退款', '售后', '补寄', '补发', '换货']],
    ['已取消', ['取消', '关闭']],
    ['其他', []]          // 兜底：没归到上面的状态，不静默丢掉
  ];

  const HEAD = [
    '序号', '订单号', '下单时间', '商品名称', '规格', '数量', '金额', '订单实付',
    '店铺', '订单状态', '收件人', '电话', '地址', '物流单号',
    '支付方式', '支付时间', '发货时间', '签收时间', '物流公司',
    '最新物流', '子订单号', '商品ID', 'SKU ID', '商品链接', '店铺链接',
    '买家留言', '取件码', '订单链接'
  ];

  /* ----------------------------- 工具 ----------------------------- */
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const pad = (n) => String(n).padStart(2, '0');
  const S = (v) => (v === undefined || v === null ? '' : String(v).trim());

  function fmtTime(v) {
    if (v === undefined || v === null || v === '') return '';
    if (typeof v === 'string') {
      if (/^\d{4}-\d{2}-\d{2}/.test(v)) return v.replace('T', ' ').slice(0, 19);
      v = Number(v);
    }
    if (typeof v !== 'number' || !isFinite(v) || v <= 0) return '';
    let ms = v;
    if (v < 1e11) ms = v * 1000;
    const d = new Date(ms);
    if (isNaN(d.getTime())) return '';
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
           ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }

  function dayOf(v) {
    const t = fmtTime(v);
    return t ? t.slice(0, 10) : '';
  }

  function yuan(v) {
    const n = typeof v === 'number' ? v : parseFloat(String(v || '').replace(/,/g, ''));
    if (!isFinite(n) || n <= 0) return 0;
    return Math.round(n) / 100;
  }

  function abs(v) {
    const s = S(v);
    if (!s) return '';
    if (/^https?:\/\//i.test(s)) return s;
    try { return new URL(s, 'https://mobile.yangkeduo.com/').href; } catch (e) { return s; }
  }

  /* ----------------------------- 登录态 ----------------------------- */
  let session = null;

  function askBackground() {
    return new Promise((resolve) => {
      let done = false;
      const finish = (v) => { if (!done) { done = true; resolve(v); } };
      try {
        if (!(window.chrome && chrome.runtime && chrome.runtime.sendMessage)) {
          finish(null);
          return;
        }
        chrome.runtime.sendMessage({ type: 'PDD_SESSION' }, (r) => {
          if (chrome.runtime.lastError || !r) finish(null);
          else finish(r);
        });
      } catch (e) { finish(null); }
      setTimeout(() => finish(null), 2500);
    });
  }

  // 页面 cookie 兜底（部分账号该 cookie 非 HttpOnly 时可用）
  function fromDocumentCookie() {
    const get = (n) => {
      const m = document.cookie.match(new RegExp('(?:^|;\\s*)' + n + '=([^;]*)'));
      return m ? decodeURIComponent(m[1]) : '';
    };
    const uid = get('pdd_user_id');
    return uid ? { pdd_user_id: uid, PDDAccessToken: get('PDDAccessToken'), ok: true, via: 'cookie' } : null;
  }

  async function getSession(force) {
    if (session && !force) return session;
    let r = await askBackground();
    if (r && r.pdd_user_id) {
      r.via = 'background';
      session = r;
      return session;
    }
    r = fromDocumentCookie();
    if (r) { session = r; return session; }
    session = { ok: false, pdd_user_id: '', via: 'none' };
    return session;
  }

  /* ----------------------------- 请求 ----------------------------- */
  let lastError = '';
  let reqCount = 0;

  async function fetchPage(type, offset) {
    const s = await getSession();
    if (!s.pdd_user_id) {
      throw new Error('读不到登录信息，请先在这个浏览器里登录拼多多');
    }

    reqCount++;
    const res = await fetch(API + '?pdduid=' + encodeURIComponent(s.pdd_user_id), {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/plain, */*',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'
      },
      body: JSON.stringify({
        type: type || 'all',
        page: 1,
        origin_host_name: 'mobile.yangkeduo.com',
        page_from: 0,
        size: PAGE_SIZE,
        offset: offset || ''
      })
    });

    if (res.status === 401 || res.status === 403) throw new Error('登录已过期，请重新登录拼多多');
    if (!res.ok) throw new Error('接口出错 HTTP ' + res.status);

    const text = await res.text();
    if (/^\s*<!doctype|^\s*<html/i.test(text)) throw new Error('登录已过期，请重新登录拼多多');
    let json;
    try { json = JSON.parse(text); } catch (e) { throw new Error('接口返回格式异常'); }
    if (json && json.error) {
      lastError = json.error_msg || json.message || String(json.error);
      const code = Number(json.error_code || json.code || 0);
      if (code === 40001 || code === 401) throw new Error('登录已过期，请重新登录');
      throw new Error(lastError);
    }
    const list = [json, json && json.orders, json && json.list,
                  json && json.data && json.data.orders, json && json.data && json.data.list]
      .find(Array.isArray);
    return list || [];
  }

  /* ----------------------------- 归一 ----------------------------- */
  function normalize(raw) {
    const subs = Array.isArray(raw.orders) ? raw.orders : [];
    const isNew = raw.type === 2 || subs.length > 0;
    const goodsArr = isNew
      ? subs.reduce((a, s) => a.concat(Array.isArray(s.order_goods) ? s.order_goods : []), [])
      : (Array.isArray(raw.order_goods) ? raw.order_goods : []);
    const subSnByIdx = [];
    if (isNew) {
      subs.forEach((s) => {
        (Array.isArray(s.order_goods) ? s.order_goods : []).forEach(() => subSnByIdx.push(S(s.order_sn)));
      });
    }

    const mall = raw.mall || {};
    const lg = raw.logistics_info || {};
    const hint = (raw.extra_info && raw.extra_info.order_hint) || {};
    const orderAmount = yuan(raw.order_amount) || yuan(raw.display_amount);

    const base = {
      订单号: S(raw.order_sn),
      下单时间: fmtTime(raw.order_time) || fmtTime(raw.group_order && raw.group_order.create_at),
      店铺: S(mall.mall_name),
      订单实付: orderAmount,               // 订单级实付（含优惠后），同一订单各行相同
      订单状态: S(raw.order_status_prompt),
      收件人: S(lg.receiveName),
      电话: S(lg.mobile) || S(raw.user_info && raw.user_info.mobile),
      地址: S(lg.address),
      物流单号: S(raw.tracking_number) || S(lg.trackingNumber),
      支付方式: S(raw.payment_method),
      支付时间: fmtTime(raw.pay_time),
      发货时间: fmtTime(raw.shipping_time),
      签收时间: fmtTime(raw.receive_time),
      物流公司: S(lg.shippingName),
      最新物流: S(hint.message) || S(lg.lastTrace),
      买家留言: S(raw.buyer_memo),
      取件码: S(raw.pickup_code),
      订单链接: abs(raw.order_link_url),
      店铺链接: abs(mall.mall_url)
    };

    if (!goodsArr.length) {
      return [Object.assign({}, base, {
        商品名称: '', 规格: '', 数量: 1, 金额: orderAmount,
        子订单号: '', 商品ID: '', 'SKU ID': '', 商品链接: ''
      })];
    }

    return goodsArr.map((g, i) => {
      const qty = Number(g.goods_number) || 1;
      const unit = yuan(g.goods_price);
      return Object.assign({}, base, {
        商品名称: S(g.goods_name),
        规格: S(g.goods_spec) || S(g.spec),
        数量: qty,
        金额: unit > 0 ? Math.round(unit * qty * 100) / 100 : (i === 0 ? orderAmount : 0),
        子订单号: subSnByIdx[i] || '',
        商品ID: S(g.goods_id),
        'SKU ID': S(g.sku_id),
        商品链接: g.goods_id
          ? 'https://mobile.yangkeduo.com/goods.html?goods_id=' + encodeURIComponent(g.goods_id)
          : ''
      });
    });
  }

  /* ----------------------------- 翻页 ----------------------------- */
  let rows = [];
  const seenRow = {};
  let running = false;
  let stopFlag = false;
  let lastCrawlError = '';
  let statusFilter = [];        // 空数组 = 不筛选
  let noStatusSkipped = 0;      // 筛选中因为没有状态信息被跳过的条数
  const seenStatus = {};        // 不筛选前的完整状态计数

  // 把状态原文归到唯一一个分组（按 STATUS_GROUPS 顺序，先命中先算）
  // 互斥归类是「只勾 A」和「只不勾 A」结果严格互补的前提
  function classifyStatus(st) {
    if (!st) return '';
    for (let i = 0; i < STATUS_GROUPS.length; i++) {
      const g = STATUS_GROUPS[i];
      for (let j = 0; j < g[1].length; j++) {
        if (st.indexOf(g[1][j]) > -1) return g[0];
      }
    }
    return '其他';                             // 兜底，不让未知状态消失
  }

  function keepByStatus(rec) {
    if (!statusFilter.length) return true;
    const group = classifyStatus(String(rec.订单状态 || ''));
    if (!group) {                              // 归不了类的不混进任何分组
      noStatusSkipped++;
      return false;
    }
    return statusFilter.indexOf(group) > -1;
  }

  // 页面主环境旁听到的接口响应（兜底数据源，见 inject.js）
  const captured = [];
  window.addEventListener('message', function (ev) {
    const d = ev.data;
    if (!d || d.__pddx_capture__ !== 1) return;
    if (captured.length >= 300) return;
    try { captured.push(JSON.parse(d.text)); } catch (e) { /* 忽略 */ }
  });

  function rowKey(r) {
    return r.订单号 + '|' + r.子订单号 + '|' + r.商品ID + '|' + r.规格 + '|' + r.商品名称;
  }

  // 从旁听到的 JSON 里捞出订单对象（页面自己请求的就是同一个接口，结构一致）
  function rowsFromCaptured() {
    const out = [];
    const seen = {};
    function visit(node, depth) {
      if (!node || typeof node !== 'object' || depth > 10) return;
      if (Array.isArray(node)) {
        for (const el of node) {
          if (el && typeof el === 'object' &&
              (el.order_sn || el.orderSn) &&
              (el.order_goods || el.orders || el.orderGoods)) {
            let recs = [];
            try { recs = normalize(el); } catch (e) { recs = []; }
            for (const rec of recs) {
              const k = rowKey(rec);
              if (seen[k]) continue;
              seen[k] = 1;
              out.push(rec);
            }
          } else {
            visit(el, depth + 1);
          }
        }
        return;
      }
      for (const k in node) visit(node[k], depth + 1);
    }
    captured.forEach((j) => visit(j, 0));
    return out;
  }

  // 时间范围：起止都可空，空 = 不限
  function toRange(opts) {
    opts = opts || {};
    let start = String(opts.start || opts.startDate || '').trim();
    let end = String(opts.end || opts.endDate || '').trim();
    if (start && end && start > end) {          // 填反了自动调换
      const t = start; start = end; end = t;
    }
    return { start, end };
  }

  function inRange(rec, range) {
    const day = String(rec.下单时间 || '').slice(0, 10);
    if (!day) return true;                      // 没有日期的不过滤
    if (range.start && day < range.start) return false;
    if (range.end && day > range.end) return false;
    return true;
  }

  function mergeCaptured(range) {
    let added = 0;
    for (const rec of rowsFromCaptured()) {
      if (range && !inRange(rec, range)) continue;
      const k = rowKey(rec);
      if (seenRow[k]) continue;
      seenRow[k] = 1;
      rows.push(rec);
      added++;
    }
    return added;
  }

  function pushRows(list, range) {
    let added = 0;
    let reachedStart = false;
    for (const raw of list) {
      const day = dayOf(raw.order_time);
      // 结果按时间倒序：早于开始日期 = 已越过下界，可以停止翻页
      if (range.start && day && day < range.start) { reachedStart = true; continue; }
      for (const rec of normalize(raw)) {
        if (!inRange(rec, range)) continue;      // 晚于结束日期的跳过，但不停止翻页
        const stKey = rec.订单状态 || '(空)';
        seenStatus[stKey] = (seenStatus[stKey] || 0) + 1;   // 记录筛前全量分布
        if (!keepByStatus(rec)) continue;        // 状态筛选
        const k = rowKey(rec);
        if (seenRow[k]) continue;
        seenRow[k] = 1;
        rows.push(rec);
        added++;
      }
    }
    return { added, reachedStart };
  }

  async function crawlBucket(type, range, maxPages, onTick) {
    let offset = '';
    let page = 0;
    const seen = {};
    for (;;) {
      if (stopFlag) break;
      const list = await fetchPage(type, offset);
      page++;
      if (!list.length) break;

      const r = pushRows(list, range);
      if (onTick) onTick(type, page, rows.length);

      if (r.reachedStart) break;

      let cursor = '';
      for (let i = list.length - 1; i >= 0; i--) {
        if (list[i] && list[i].offset) { cursor = String(list[i].offset); break; }
      }
      if (!cursor) {
        let lastSn = '';
        for (let i = list.length - 1; i >= 0; i--) {
          if (list[i] && list[i].order_sn) { lastSn = String(list[i].order_sn); break; }
        }
        if (lastSn && type === BUCKET_FULL) cursor = 'MO-01-' + lastSn;
      }
      if (!cursor || cursor === offset || seen[cursor]) break;
      seen[cursor] = 1;
      offset = cursor;

      if (maxPages && page >= maxPages) break;
      if (!r.added && page > 2) break;
      await wait(GAP);
    }
    return page;
  }

  async function crawlAll(opts, onTick) {
    opts = opts || {};
    const range = toRange(opts);
    statusFilter = Array.isArray(opts.statusFilter) ? opts.statusFilter : [];
    rows = [];
    Object.keys(seenRow).forEach((k) => delete seenRow[k]);
    stopFlag = false;
    reqCount = 0;
    lastCrawlError = '';
    noStatusSkipped = 0;
    Object.keys(seenStatus).forEach((k) => delete seenStatus[k]);

    try {
      await getSession(true);
      await crawlBucket(BUCKET_FULL, range, 0, onTick);
    } catch (e) {
      lastCrawlError = e && e.message ? e.message : String(e);
    }

    // 主动抓取不管成没成，都把页面已加载的订单并进来（按行去重）
    if (opts.useCaptured !== false) mergeCaptured(range);

    if (!rows.length && lastCrawlError) throw new Error(lastCrawlError);
    return rows.length;
  }

  function statusSummary() {
    const c = {};
    rows.forEach((r) => {
      const k = r.订单状态 || '(空)';
      c[k] = (c[k] || 0) + 1;
    });
    return c;
  }

  function summaryText(c) {
    const m = c || statusSummary();
    return Object.keys(m).sort((a, b) => m[b] - m[a]).map((k) => k + ' ' + m[k]).join('\n');
  }

  /* ----------------------------- 导出 ----------------------------- */
  function csv(records) {
    const esc = (v) => {
      const s = v === undefined || v === null ? '' : String(v);
      return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const lines = [HEAD.join(',')];
    records.forEach((r, i) => {
      lines.push([i + 1].concat(HEAD.slice(1).map((k) => r[k])).map(esc).join(','));
    });
    return '\ufeff' + lines.join('\r\n');
  }

  function download(text) {
    const d = new Date();
    const stamp = '' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) +
                  '_' + pad(d.getHours()) + pad(d.getMinutes());
    const name = '买家订单_' + stamp + '.csv';
    const blob = new Blob([text], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
    return name;
  }

  /* ----------------------------- 界面 ----------------------------- */
  const FONT = '-apple-system,"PingFang SC","Microsoft YaHei",sans-serif';
  let ball = null;
  let panel = null;
  let ballHidden = false;

  function makeBall() {
    if (document.getElementById('pddx-ball')) return;
    ball = document.createElement('div');
    ball.id = 'pddx-ball';
    ball.textContent = '导';
    ball.title = 'pdd买家订单导出';
    ball.style.cssText = [
      'position:fixed', 'right:18px', 'bottom:18px', 'z-index:2147483646',
      'width:52px', 'height:52px', 'border-radius:50%',
      'background:linear-gradient(145deg,#FF5A3C,#E02E24)', 'color:#fff',
      'font:700 20px/52px ' + FONT, 'text-align:center', 'cursor:pointer',
      'box-shadow:0 6px 20px rgba(224,46,36,.45)', 'user-select:none'
    ].join(';');
    document.body.appendChild(ball);
  }

  // 页面是单页应用，重渲染时会把我们的球删掉，这里定期补回来
  function ensureBall() {
    if (ballHidden) return;
    if (document.getElementById('pddx-ball')) return;
    if (!document.body) return;
    makeBall();
  }

  // 看门狗：页面重渲染时把球和面板都补回去（同一节点，状态不丢）
  function ensureUI() {
    if (!document.body) return;
    if (panel && panel.style.display !== 'none' && !panel.isConnected) {
      document.body.appendChild(panel);
    }
    ensureBall();
  }

  // 点击判定：命中元素 或 命中球的屏幕坐标（防止被页面浮层挡住）
  function hitBall(ev) {
    const b = document.getElementById('pddx-ball');
    if (!b || b.style.display === 'none') return false;
    const r = b.getBoundingClientRect();
    if (!r.width) return false;
    const x = ev.clientX;
    const y = ev.clientY;
    if (typeof x !== 'number' || typeof y !== 'number') return false;
    return x >= r.left - 6 && x <= r.right + 6 && y >= r.top - 6 && y <= r.bottom + 6;
  }

  // 用捕获阶段统一接管单击，单击就开，不需要双击
  let delegateDone = false;
  function installDelegate() {
    if (delegateDone) return;
    delegateDone = true;
    document.addEventListener('click', function (ev) {
      const t = ev.target;
      const onBall = (t && t.id === 'pddx-ball') || hitBall(ev);
      if (!onBall) return;
      ev.preventDefault();
      ev.stopPropagation();
      ballHidden = true;
      const b = document.getElementById('pddx-ball');
      if (b) b.style.display = 'none';
      openPanel();
    }, true);
  }

  function openPanel() {
    if (panel) {
      // 重新挂到 body 末尾：既修好「被页面摘掉」，也保证压在页面浮层之上
      if (document.body) document.body.appendChild(panel);
      panel.style.display = 'block';
      return;
    }

    panel = document.createElement('div');
    panel.id = 'pddx-panel';
    panel.style.cssText = [
      'position:fixed', 'right:16px', 'bottom:16px', 'z-index:2147483647',
      'background:#fff', 'border:1px solid #e4e4e4', 'border-radius:14px',
      'box-shadow:0 10px 34px rgba(0,0,0,.22)', 'padding:14px 16px 12px', 'width:268px',
      'font:12px/1.65 ' + FONT, 'color:#333', 'box-sizing:border-box',
      'pointer-events:auto', 'user-select:text'
    ].join(';');

    // 阻止页面自己的全局点击/触摸处理插手（这就是日期框、勾选框点不动的原因）
    ['mousedown', 'touchstart', 'pointerdown', 'click', 'keydown', 'change'].forEach((type) => {
      panel.addEventListener(type, (ev) => { ev.stopPropagation(); }, false);
    });

    panel.innerHTML =
      '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px">' +
        '<span style="font-weight:700;font-size:13px">pdd买家订单导出</span>' +
        '<span id="pddx-min" style="cursor:pointer;color:#bbb;font-size:16px;padding:0 4px">—</span>' +
      '</div>' +
      '<div id="pddx-stat" style="color:#888;margin-bottom:9px;white-space:pre-line;' +
        'min-height:34px;font-size:11.5px;line-height:1.6">检查登录状态…</div>' +
      '<div id="pddx-notice" style="display:none;margin-bottom:9px;padding:8px 10px;' +
        'border-radius:7px;font-size:11.5px;line-height:1.6;white-space:pre-line"></div>' +
      '<div style="margin-bottom:8px">' +
        '<div style="color:#666;font-size:11.5px;margin-bottom:4px">' +
          '时间范围<span style="color:#aaa">（两处都不填 = 全部）</span></div>' +
        '<div style="display:flex;align-items:center;gap:5px">' +
          '<input id="pddx-start" type="date" title="开始日期（可留空）" ' +
            'style="width:0;flex:1;min-width:0;padding:5px 4px;border:1px solid #ddd;' +
            'border-radius:6px;font-size:11.5px;box-sizing:border-box">' +
          '<span style="color:#bbb;font-size:11px">到</span>' +
          '<input id="pddx-end" type="date" title="结束日期（可留空）" ' +
            'style="width:0;flex:1;min-width:0;padding:5px 4px;border:1px solid #ddd;' +
            'border-radius:6px;font-size:11.5px;box-sizing:border-box">' +
        '</div>' +
        '<div style="margin-top:5px;font-size:11px;color:#2E5C8A">' +
          '<span class="pddx-preset" data-days="7" style="cursor:pointer">近7天</span>' +
          '<span style="color:#ddd;margin:0 4px">·</span>' +
          '<span class="pddx-preset" data-days="30" style="cursor:pointer">近30天</span>' +
          '<span style="color:#ddd;margin:0 4px">·</span>' +
          '<span class="pddx-preset" data-days="90" style="cursor:pointer">近90天</span>' +
          '<span style="color:#ddd;margin:0 4px">·</span>' +
          '<span class="pddx-preset" data-clear="1" style="cursor:pointer;color:#999">清空</span>' +
        '</div>' +
      '</div>' +
      '<div style="margin-bottom:9px">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;' +
          'margin-bottom:4px">' +
          '<span style="color:#666;font-size:11.5px">按状态筛选</span>' +
          '<span style="font-size:11px">' +
            '<span id="pddx-pickall" style="color:#2E5C8A;cursor:pointer">全选</span>' +
            '<span style="color:#ddd;margin:0 3px">|</span>' +
            '<span id="pddx-picknone" style="color:#2E5C8A;cursor:pointer">清空</span>' +
          '</span>' +
        '</div>' +
        '<label style="display:block;font-size:11.5px;color:#444;margin-bottom:4px;' +
          'cursor:pointer">' +
          '<input id="pddx-allstatus" type="checkbox" checked style="vertical-align:-1px"> ' +
          '全部状态（不筛选）' +
        '</label>' +
        '<div id="pddx-statusbox" style="display:grid;grid-template-columns:1fr 1fr;' +
          'gap:2px 4px;opacity:.4;pointer-events:none;font-size:11px;color:#555">' +
          STATUS_GROUPS.map((g) =>
            '<label style="white-space:nowrap;cursor:pointer">' +
              '<input type="checkbox" class="pddx-st" value="' + g[0] + '" ' +
                'style="vertical-align:-1px"> ' + g[0] +
            '</label>').join('') +
        '</div>' +
      '</div>' +
      '<div style="margin-bottom:9px">' +
        '<span id="pddx-legendbtn" style="font-size:11px;color:#2E5C8A;cursor:pointer">' +
          '这几种状态有什么区别？</span>' +
        '<div id="pddx-legend" style="display:none;margin-top:5px;padding:8px 10px;' +
          'background:#f7f9fc;border-radius:6px;font-size:11px;line-height:1.9;color:#555">' +
          '<div><b>待付款</b>　下单没付钱　<span style="color:#c0392b">❌ 没花</span></div>' +
          '<div><b>待发货</b>　付了，商家没发　<span style="color:#1f7a4f">✅ 花了</span></div>' +
          '<div><b>待收货</b>　在路上　<span style="color:#1f7a4f">✅ 花了</span></div>' +
          '<div><b>已签收</b>　快递收到了　<span style="color:#1f7a4f">✅ 花了</span></div>' +
        '</div>' +
      '</div>';

    const btn = (text, bg, fn) => {
      const b = document.createElement('button');
      b.textContent = text;
      b.style.cssText = 'display:block;width:100%;margin:5px 0;padding:9px 0;border:0;' +
        'border-radius:7px;background:' + bg + ';color:#fff;font-size:12.5px;cursor:pointer;' +
        'font-family:inherit';
      b.onclick = fn.bind(b);
      return b;
    };

    const setStat = (t) => {
      const el = panel && panel.querySelector('#pddx-stat');
      if (el) el.textContent = t;
    };

    // 面板内提示，替代 alert（弹窗会阻塞页面，关掉之后面板就不灵了）
    const notice = (text, kind) => {
      const el = panel && panel.querySelector('#pddx-notice');
      if (!el) return;
      const tones = {
        ok: ['#eef8f1', '#1f7a4f', '#cfe8da'],
        warn: ['#fdf7e8', '#8a6d1f', '#f0e2bd'],
        err: ['#fdf1ef', '#c0392b', '#f3d5d1']
      };
      const t = tones[kind] || tones.warn;
      el.style.display = 'block';
      el.style.background = t[0];
      el.style.color = t[1];
      el.style.border = '1px solid ' + t[2];
      el.textContent = text;
    };

    panel.appendChild(btn('① 抓取订单', '#E02E24', async function () {
      if (running) { notice('正在抓取中，请稍等…', 'warn'); return; }

      // 先读设置，参数不合法就别开始
      const allStatusEl = panel.querySelector('#pddx-allstatus');
      let filter = [];
      if (allStatusEl && !allStatusEl.checked) {
        filter = Array.prototype.slice.call(panel.querySelectorAll('.pddx-st'))
          .filter((c) => c.checked).map((c) => c.value);
        if (!filter.length) {
          notice('一个状态都没勾，导不出东西。\n请至少勾一个，或勾上「全部状态」。', 'warn');
          return;
        }
      }

      running = true;
      this.textContent = '抓取中…';
      this.disabled = true;
      const startEl = panel.querySelector('#pddx-start');
      const endEl = panel.querySelector('#pddx-end');
      const startV = (startEl && startEl.value) || '';
      const endV = (endEl && endEl.value) || '';
      if (startV && endV && startV > endV) {
        // 填反了就提示并调换，避免用户以为没生效
        startEl.value = endV;
        endEl.value = startV;
      }
      try {
        await crawlAll(
          { start: startV, end: endV, statusFilter: filter },
          (type, page, n) => {
            setStat('第 ' + page + ' 页\n已抓到 ' + n + ' 条 · 请求 ' + reqCount + ' 次');
          }
        );
        // 灰色进度行只报请求数，结果全部放在下面那块，不重复
        setStat('✓ 完成 · 请求 ' + reqCount + ' 次' +
                (lastCrawlError ? '\n（接口未成功，用的是页面已加载数据）' : ''));
        const full = summaryText(seenStatus);      // 筛前全量，保证不漏看
        const rng = (startV || endV)
          ? '范围 ' + (startV || '最早') + ' ~ ' + (endV || '最新')
          : '范围 全部';
        const statTxt = filter.length ? '状态 ' + filter.join('、') : '状态 全部';
        const extra = (filter.length && noStatusSkipped)
          ? '\n\n另有 ' + noStatusSkipped + ' 条没有状态信息，筛选中跳过了'
          : '';
        notice(rows.length + ' 条　' + rng + '　' + statTxt +
               '\n\n状态分布：\n' + (full || '无') + extra, 'ok');
      } catch (e) {
        setStat('✗ 失败：' + e.message);
        notice('抓取失败：' + e.message, 'err');
      }
      running = false;
      this.textContent = '① 抓取订单';
      this.disabled = false;
    }));

    panel.appendChild(btn('② 导出 CSV', '#1F7A4F', function () {
      if (!rows.length) { notice('还没有数据，先点「① 抓取订单」', 'warn'); return; }
      const name = download(csv(rows));
      notice('已导出 ' + rows.length + ' 条\n' + name + '\n在「下载」文件夹里', 'ok');
    }));

    panel.appendChild(btn('停止', '#aaa', function () {
      stopFlag = true;
      setStat('已停止，已抓 ' + rows.length + ' 条');
    }));

    document.body.appendChild(panel);
    panel.querySelector('#pddx-min').onclick = () => {
      panel.style.display = 'none';
      ballHidden = false;
      ensureBall();
      const b = document.getElementById('pddx-ball');
      if (b) b.style.display = 'block';
    };

    // 「全部状态」开关：勾上就禁用下面的细项
    const legendBtn = panel.querySelector('#pddx-legendbtn');
    const legendBox = panel.querySelector('#pddx-legend');
    if (legendBtn && legendBox) {
      legendBtn.onclick = () => {
        const on = legendBox.style.display === 'none' || !legendBox.style.display;
        legendBox.style.display = on ? 'block' : 'none';
        legendBtn.textContent = on ? '收起状态说明 ▴' : '这几种状态有什么区别？';
      };
    }

    const ymd = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
    Array.prototype.slice.call(panel.querySelectorAll('.pddx-preset')).forEach((el) => {
      el.onclick = () => {
        const s = panel.querySelector('#pddx-start');
        const t = panel.querySelector('#pddx-end');
        if (!s || !t) return;
        if (el.getAttribute('data-clear')) { s.value = ''; t.value = ''; return; }
        const days = Number(el.getAttribute('data-days')) || 30;
        const now = new Date();
        const from = new Date(now.getTime() - (days - 1) * 86400000);
        s.value = ymd(from);
        t.value = ymd(now);
      };
    });

    const allEl = panel.querySelector('#pddx-allstatus');
    const boxEl = panel.querySelector('#pddx-statusbox');
    if (allEl && boxEl) {
      const subs = () => Array.prototype.slice.call(boxEl.querySelectorAll('.pddx-st'));
      const sync = () => {
        const on = allEl.checked;
        boxEl.style.opacity = on ? '.4' : '1';
        boxEl.style.pointerEvents = on ? 'none' : 'auto';
      };
      allEl.onchange = () => {
        // 取消「全部」后，细项全部清空，由你自己勾需要的
        const on = allEl.checked;
        subs().forEach((c) => { c.checked = on; });
        sync();
      };
      // 小工具：全选 / 清空
      const pickAll = panel.querySelector('#pddx-pickall');
      const pickNone = panel.querySelector('#pddx-picknone');
      if (pickAll) pickAll.onclick = () => {
        if (allEl.checked) return;
        subs().forEach((c) => { c.checked = true; });
      };
      if (pickNone) pickNone.onclick = () => {
        if (allEl.checked) return;
        subs().forEach((c) => { c.checked = false; });
      };
      sync();
    }

    // 打开面板即检查登录状态
    getSession(true).then((s) => {
      if (s.pdd_user_id) {
        setStat('已登录 ✓  （uid ' + String(s.pdd_user_id).slice(0, 5) + '…）\n点「① 抓取订单」开始');
      } else {
        setStat('⚠ 读不到登录信息\n请先在这个浏览器登录拼多多，再刷新本页');
      }
    });
  }

  function boot() {
    if (!document.body) { setTimeout(boot, 300); return; }
    installDelegate();
    ensureUI();
    if (!boot.timer) boot.timer = setInterval(ensureUI, 1200);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  window.__PDD_EXPORT_EXT__ = {
    crawlAll, statusSummary, csv, getSession,
    rowsFromCaptured, mergeCaptured, pushCaptured: (json) => captured.push(json),
    get rows() { return rows; },
    seenStatus: () => seenStatus,
    classifyStatus
  };
})();
