/**
 * 组件 · 规格参数表（CR-02 / docs/08 §4.2 #15；CR-05 第二步升级为分组渲染）
 * 契约：render(props) -> HTMLElement；mount(el, props) -> cleanup
 * 钩子：data-role="spec-table"（<table> + <caption class="sr-only"> + <th scope="row">）
 *
 * CR-05 变更（docs/15 §5）：
 *   1) 有 `group` 的参数按分组渲染：组标题（`data-role="spec-group"`）+ 组内行；
 *      组顺序按 `基础参数 → 规格参数 → 执行标准 → 质量与证明`，未知分组按出现顺序排在后面。
 *   2) 老商品（无 `group`）仍渲染成一张无分组标题的表 —— 与改动前完全一致（向后兼容）。
 *   3) 「质量与证明」区块由页面传 `cert` 单独渲染（批次是详情页的数据，不在纯组件里取）。
 * buildRows 为纯函数：优先使用 api 已派生的 product.params，缺失时按 §5.2 现场派生（同一函数，禁止两份口径）。
 */

import { MESSAGES, PRODUCT_PARAM_GROUPS, buildProductParams } from '../core/constants.js';
import { formatCertDate } from '../core/domain.js';
import { h } from '../core/dom.js';

/** 商品 → 参数行 [{label, value}]（老商品的 7 行：品牌 / 分类 / 规格 / 库存 / 已售 / 好评率 / 关键字） */
export function buildRows(product, categoryName) {
  if (product && Array.isArray(product.params) && product.params.length) {
    return product.params.map((row) => ({ label: row.label, value: row.value, group: row.group }));
  }
  return buildProductParams(product, categoryName);
}

/** 行 → 分组（无 group 的行统一归到空分组，页面据此回退为单表渲染） */
export function groupRows(rows) {
  const list = (Array.isArray(rows) ? rows : []).filter((row) => row && row.label !== undefined && row.label !== null);
  const hasGroup = list.some((row) => row.group);
  if (!hasGroup) return [{ group: '', rows: list }];
  const order = PRODUCT_PARAM_GROUPS.slice();
  const map = new Map();
  for (const row of list) {
    const key = row.group || '其它参数';
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(row);
  }
  const names = Array.from(map.keys()).sort((a, b) => {
    const ia = order.indexOf(a);
    const ib = order.indexOf(b);
    if (ia >= 0 && ib >= 0) return ia - ib;
    if (ia >= 0) return -1;
    if (ib >= 0) return 1;
    return a.localeCompare(b);
  });
  return names.map((name) => ({ group: name, rows: map.get(name) }));
}

/**
 * 「质量与证明」区块（当前在售批次；售罄后页面会传 soldOut 文案，不显示旧批次证明）
 * @param {{ lotNo?:string, certNo?:string, issuer?:string, validUntil?:number, conclusion?:string,
 *           fileName?:string, soldOut?:boolean, emptyText?:string }} cert
 */
export function renderCertBlock(cert) {
  const block = h('section', { class: 'spec-cert', 'data-role': 'spec-cert' });
  block.appendChild(h('h3', { class: 'spec-cert__title' }, '质量与证明'));
  if (!cert || (!cert.lotNo && !cert.certNo)) {
    block.appendChild(
      h('p', { class: 'spec-cert__empty', 'data-role': 'spec-cert-empty' },
        cert && cert.soldOut ? '本批次已售罄 · 可预定下一次到货' : '暂无在售批次 · 可预定下一次到货'),
    );
    return block;
  }
  const rows = [
    ['批次货号', cert.lotNo || '—'],
    ['证明编号', cert.certNo || '—'],
    ['发证机构', cert.issuer || '—'],
    ['检测结论', cert.conclusion || '—'],
    ['有效期至', cert.validUntil ? formatCertDate(cert.validUntil) : '—'],
    ['证明附件', cert.fileName || '—'],
  ];
  const table = h(
    'table',
    { class: 'spec-table spec-cert__table', 'data-role': 'spec-cert-table' },
    h('caption', { class: 'sr-only' }, '本批次质量证明'),
    h('tbody', null, rows.map(([label, value]) => h('tr', null, h('th', { scope: 'row' }, label), h('td', null, String(value))))),
  );
  block.appendChild(table);
  if (cert.expired) block.appendChild(h('p', { class: 'spec-cert__warn' }, '该证明已过期，批次已停止销售'));
  return block;
}

/**
 * @param {{ rows?: Array<{label:string,value:string,group?:string}>, caption?: string, empty?: string,
 *           cert?: object|null, showCert?: boolean }} props
 */
export function render(props = {}) {
  const {
    rows = [],
    caption = MESSAGES.params.caption,
    empty = MESSAGES.params.empty,
    cert = null,
    showCert = false,
  } = props;
  const groups = groupRows(rows);
  const hasRows = groups.some((entry) => entry.rows.length);
  if (!hasRows) {
    const wrap = h('div', { class: 'spec-table-wrap', 'data-role': 'spec-table-wrap' },
      h('p', { class: 'spec-table__empty', 'data-role': 'spec-table-empty' }, empty));
    if (showCert) wrap.appendChild(renderCertBlock(cert));
    return wrap;
  }

  // 单表结构（CR-02 的 DOM 契约：一个 [data-role="spec-table"] 表格，每行 th[scope="row"]）
  // 分组用「每组一个 <tbody> + 组标题行（th[scope="colgroup"]）」表达：
  // 老商品只有一组且无组名 → 不输出组标题行，与改动前逐字节一致。
  const hasGroups = groups.some((entry) => entry.group);
  const table = h(
    'table',
    { class: 'spec-table', 'data-role': 'spec-table' },
    h('caption', { class: 'sr-only' }, caption),
    ...groups.filter((entry) => entry.rows.length).map((entry) => {
      // 单表 + 每组一个 <tbody>：tbody 同时挂 data-role="spec-group"（页面/套件按分组取标题）
      const body = h('tbody', {
        class: 'spec-group',
        'data-role': 'spec-group',
        dataset: { group: entry.group || '其它参数' },
      });
      if (hasGroups && entry.group) {
        body.appendChild(
          h('tr', { class: 'spec-group__row' },
            h('th', { scope: 'colgroup', colspan: '2', class: 'spec-group__title' }, entry.group)),
        );
      }
      for (const row of entry.rows) {
        body.appendChild(
          h('tr', null,
            h('th', { scope: 'row' }, String(row.label)),
            h('td', null, row.value === undefined || row.value === null ? '' : String(row.value))),
        );
      }
      return body;
    }),
  );

  const wrap = h('div', { class: 'spec-table-wrap', 'data-role': 'spec-table-wrap' }, table);
  if (showCert) wrap.appendChild(renderCertBlock(cert));
  return wrap;
}

export function mount(el, props = {}) {
  const node = render(props);
  if (!el) return () => {};
  el.textContent = '';
  el.appendChild(node);
  return () => {
    if (node.parentNode === el) el.removeChild(node);
  };
}

export default { render, buildRows, groupRows, renderCertBlock, mount };
