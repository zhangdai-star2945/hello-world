/**
 * 渠道中心 · 子页签配置（纯数据 + 纯函数；顶层不访问 DOM / window / localStorage，可被 Node 直接单测）
 * 路由保持 #/channel，通过 hash query 定位子页：?view=merchant|member|platform&tab=overview|members|pricing|rebates|finance|tax|admin
 * - 各视角只显示有权限的页签；无权限页签给出提示而不渲染内容（不请求对应数据）。
 * - 兼容旧链接：无 tab 默认 overview；旧版商家页签 id（review/levels/referrals）作为别名映射。
 * - 平台管理（admin）仅 platform 视角可见，商家/成员直接改 URL 也进不去。
 */
export const MERCHANT_A = 'm-demo-a';
export const MERCHANT_B = 'm-demo-b';
export const DEFAULT_MEMBER = 'u-alice';
export const DEFAULT_TAB = 'overview';
export const CHANNEL_VIEWS = ['merchant', 'member', 'platform'];
export const VIEW_LABELS = { merchant: '商家后台', member: '成员中心', platform: '平台后台' };

/** 全部子页签（顺序即展示顺序）；label 为导航文案，desc 用于无权限提示与 aria 描述 */
export const CHANNEL_TABS = [
  { id: 'overview', label: '概览', desc: '汇总指标与身份信息', roles: ['merchant', 'member', 'platform'] },
  { id: 'members', label: '成员与邀请', desc: '成员审核/权限、推荐关系与变更申请', roles: ['merchant', 'member'] },
  { id: 'pricing', label: '价格与等级', desc: '等级、价格规则与我的渠道价', roles: ['merchant', 'member'] },
  { id: 'rebates', label: '返点与订单', desc: '返点规则/流水、渠道采购单与退款冲正', roles: ['merchant', 'member'] },
  { id: 'finance', label: '财务与结算', desc: '结算配置/批次、对账快照、财务导出与审计流水', roles: ['merchant'] },
  { id: 'tax', label: '税务配置', desc: '商家三率、商品目录与商品级税配覆盖', roles: ['merchant'] },
  { id: 'admin', label: '平台管理', desc: '平台只读总览、商家启停与全量审计筛选', roles: ['platform'] },
];

/** 各角色（演示视角）可见页签（从 CHANNEL_TABS.roles 派生，单一事实来源） */
export const ROLE_TAB_IDS = Object.freeze(Object.fromEntries(CHANNEL_VIEWS.map((view) => [view, CHANNEL_TABS.filter((t) => t.roles.includes(view)).map((t) => t.id)])));
export const TAB_LABELS = Object.freeze(Object.fromEntries(CHANNEL_TABS.map((t) => [t.id, t.label])));

/** 旧版商家页内 tab id → 新子页签（旧书签/脚本兼容） */
export const TAB_ALIASES = Object.freeze({ review: 'members', levels: 'pricing', referrals: 'members' });

export function normalizeView(raw) {
  return raw === 'member' || raw === 'platform' ? raw : 'merchant';
}

/** 当前视角可见页签对象列表（未知视角按 merchant 处理） */
export function tabsForView(view) {
  const ids = ROLE_TAB_IDS[normalizeView(view)] || ROLE_TAB_IDS.merchant;
  return CHANNEL_TABS.filter((t) => ids.includes(t.id));
}

export function isTabAllowed(view, tabId) {
  return tabsForView(view).some((t) => t.id === tabId);
}

/**
 * 解析请求的页签并做权限判定：
 *  - 缺省/空 → overview（active=true）
 *  - 有权限 → 该页签（active=true）
 *  - 已知页签但当前视角无权 → 保留 requested，active=false, denied=true（页面只渲染无权限提示）
 *  - 未知页签 → 回退 overview（active=true, unknown=true，调用方显示提示）
 * 返回 { view, requested, tab, active, denied, unknown }
 */
export function resolveTab(view, rawTab) {
  const v = normalizeView(view);
  const raw = rawTab === undefined || rawTab === null ? '' : String(rawTab).trim();
  if (!raw) return { view: v, requested: '', tab: DEFAULT_TAB, active: true, denied: false, unknown: false };
  const mapped = Object.prototype.hasOwnProperty.call(TAB_ALIASES, raw) ? TAB_ALIASES[raw] : raw;
  if (isTabAllowed(v, mapped)) return { view: v, requested: mapped, tab: mapped, active: true, denied: false, unknown: false };
  if (CHANNEL_TABS.some((t) => t.id === mapped)) return { view: v, requested: mapped, tab: mapped, active: false, denied: true, unknown: false };
  return { view: v, requested: raw, tab: DEFAULT_TAB, active: true, denied: false, unknown: true };
}

/** 从页面 query（params.query）解析初始状态；merchant/member/operator 参数保持与旧版兼容 */
export function parseChannelQuery(query = {}) {
  const q = query && typeof query === 'object' ? query : {};
  const view = normalizeView(q.view);
  const merchantId = q.merchant === MERCHANT_B ? MERCHANT_B : MERCHANT_A;
  const memberId = typeof q.member === 'string' && q.member ? q.member : DEFAULT_MEMBER;
  const operatorUserId = typeof q.operator === 'string' ? q.operator : '';
  const tabInfo = resolveTab(view, q.tab);
  return { view, merchantId, memberId, operatorUserId, tab: tabInfo.tab, tabInfo };
}

/** 生成可刷新/可分享的 hash 深链（不产生历史记录；由页面用 history.replaceState 同步） */
export function buildChannelHash(state = {}) {
  const view = normalizeView(state.view);
  const params = new URLSearchParams();
  params.set('view', view);
  if (view === 'member') {
    params.set('merchant', state.merchantId === MERCHANT_B ? MERCHANT_B : MERCHANT_A);
    params.set('member', state.memberId || DEFAULT_MEMBER);
    if (state.operatorUserId) params.set('operator', String(state.operatorUserId));
  } else if (view === 'merchant' && state.merchantId === MERCHANT_B) {
    params.set('merchant', MERCHANT_B);
  }
  const info = resolveTab(view, state.tab);
  params.set('tab', info.tab || DEFAULT_TAB);
  return '#/channel?' + params.toString();
}
