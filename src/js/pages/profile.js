/**
 * 页面 · 个人中心 page-profile（#/profile，需登录）
 * 文件：src/js/pages/profile.js｜归属：CR-02 子代理 H（交易与会员）
 *
 * 结构（docs/08 §3.5）：① 账号卡（头像 / 昵称 / 脱敏手机号 / 脱敏邮箱 / 资料完善度 / 会员等级 / 退出登录）
 *   ② 我的订单快捷入口（4 个图标位 + 角标 + 全部订单）③ 我的周末（RUL-16 载体，保留）
 *   ④ 工具网格（4 个真实入口）⑤ 退出登录
 * 冻结钩子：.account-card、[data-role="avatar"|"nickname"|"masked-phone"|"masked-email"|
 *   "profile-completeness"|"badge-{status}"|"weekend-theme"|"weekend-countdown"|"saved-amount"]、
 *   [data-action="order-shortcut"|"all-orders"|"logout"|"goto-step"]
 * RUL-21 / E-A4：四宫格第 4 格是「已完成」，不做订单状态机里不存在的「待评价」。
 * E-A8：我的收藏 / 优惠券 / 地址簿 / 浏览足迹 一律不做（无数据模型 = 假入口）。
 */

import {
  APP_VERSION,
  MESSAGES,
  ORDER_SHORTCUTS,
  PREORDER_STATUS,
  PROFILE_ITEMS,
  memberLevelOf,
  orderBadgeCount,
} from '../core/constants.js';
import { formatCountdown, weekendTheme } from '../core/domain.js';
import { formatCents } from '../core/money.js';
import { maskEmail, maskPhone } from '../core/validators.js';
import { h, qs, qsa, on, svgIcon } from '../core/dom.js';
import api from '../api/mock-api.js';
import toast from '../components/toast.js';
import modal from '../components/modal.js';
import identityPanel from '../components/identity-panel.js';

/**
 * 构建版本文案缓存（模块级）：「关于」弹窗挂在 #modal-root、不在 page 内，
 * fetch 完成时需要按 document 全量回填，否则弹窗里的占位符永远不会更新。
 */
let buildInfoText = '';

/** 内联 SVG 图标（装饰性，24×24 线性，stroke=currentColor）——E §7.3 第 4 条 */
const ICON_PATHS = {
  wallet: 'M3 6.5A2.5 2.5 0 0 1 5.5 4h13A2.5 2.5 0 0 1 21 6.5v11A2.5 2.5 0 0 1 18.5 20h-13A2.5 2.5 0 0 1 3 17.5v-11Z M3 9.5h18 M16 14.5h2',
  box: 'M21 8.4v7.2a2 2 0 0 1-1.05 1.76l-7 3.6a2 2 0 0 1-1.9 0l-7-3.6A2 2 0 0 1 3 15.6V8.4a2 2 0 0 1 1.05-1.76l7-3.6a2 2 0 0 1 1.9 0l7 3.6A2 2 0 0 1 21 8.4Z M3.4 7.3 12 11.7l8.6-4.4 M12 11.7V21',
  truck: 'M3 6.5h10.5v9.2H3z M13.5 10h3.6l3 3.1v2.6h-6.6z M7.4 18.6a1.9 1.9 0 1 0 0-3.8 1.9 1.9 0 0 0 0 3.8Z M17.2 18.6a1.9 1.9 0 1 0 0-3.8 1.9 1.9 0 0 0 0 3.8Z',
  check: 'M20 6.6 9.6 17.2 4 11.5',
  position: 'M12 21.2s6.8-5.4 6.8-10.9a6.8 6.8 0 1 0-13.6 0c0 5.5 6.8 10.9 6.8 10.9Z M12 12.8a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z',
  shield: 'M12 21.4s6.8-3.3 6.8-9.4V5.6L12 3.1 5.2 5.6V12c0 6.1 6.8 9.4 6.8 9.4Z M9.3 12.1l2 2 3.5-3.8',
  headset: 'M4 13.4v-1.6a8 8 0 0 1 16 0v1.6 M4 13.4h3v5.2H5.4A1.4 1.4 0 0 1 4 17.2Z M20 13.4h-3v5.2h1.6a1.4 1.4 0 0 0 1.4-1.4Z M17 18.6v.6a2.4 2.4 0 0 1-2.4 2.4H12',
  info: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z M12 11.2v5 M12 7.7h.01',
};

const TOOL_ITEMS = [
  { key: 'receiver', label: MESSAGES.profile.toolReceiver, icon: 'position' },
  { key: 'security', label: MESSAGES.profile.toolSecurity, icon: 'shield' },
  { key: 'support', label: MESSAGES.profile.toolSupport, icon: 'headset' },
  { key: 'about', label: MESSAGES.profile.toolAbout, icon: 'info' },
];

function iconOf(name, size = 20) {
  return svgIcon(ICON_PATHS[name] || ICON_PATHS.info, { size, className: 'icon' });
}

function memberLevelText(level) {
  return MESSAGES.profile.memberLevel.replace('{n}', String(level.level)).replace('{m}', String(level.orderCount));
}

export function render(params = {}, ctx = {}) {
  const user = ctx.store ? ctx.store.getState().user : null;
  const theme = weekendTheme(Date.now());
  const completeness = (user && user.completeness) || { completed: 0, isComplete: false, missing: PROFILE_ITEMS };
  const completed = completeness.completed || 0;
  const missing = completeness.missing || [];
  const isComplete = completeness.isComplete === true || completed >= PROFILE_ITEMS.length;
  const nickname = (user && user.nickname) || '未设置昵称';
  const avatarText = String(nickname || (user && user.phone) || '我').slice(0, 1);
  const email = user && user.email ? maskEmail(user.email) : MESSAGES.email.unbound;
  // CR-04 生产端：角色决定「生产管理」卡片展示什么
  const isFactory = Boolean(user && user.role === 'factory');

  return h(
    'div',
    { class: 'page__content profile-page' },
    h('h1', { class: 'sr-only' }, '个人中心'),
    h(
      'section',
      { class: 'account-card' },
      h(
        'div',
        { class: 'account-card__head' },
        h('span', { class: 'avatar', 'data-role': 'avatar', 'aria-hidden': 'true' }, avatarText),
        h(
          'div',
          { class: 'account-card__ident' },
          h('h2', { class: 'account-card__name', 'data-role': 'nickname' }, nickname),
          h('p', { class: 'account-card__phone', 'data-role': 'masked-phone' }, maskPhone((user && user.phone) || '')),
          h('p', { class: 'account-card__email', 'data-role': 'masked-email' }, email),
        ),
      ),
      h(
        'div',
        { class: 'account-card__meta', 'data-role': 'profile-completeness', dataset: { completed: String(completed) } },
        isComplete
          ? h('p', { class: 'completeness__done' }, MESSAGES.profile.complete)
          : h(
              'div',
              { class: 'account-card__progress' },
              h('p', { class: 'account-card__completeness' }, MESSAGES.profile.completeness.replace('{n}', String(completed))),
              h('div', { class: 'progress' }, h('span', { class: 'progress__value', dataset: { value: String(completed) } })),
            ),
        !isComplete && missing.length
          ? h(
              'ul',
              { class: 'completeness__list', 'data-role': 'completeness-list' },
              missing.map((item) =>
                h(
                  'li',
                  null,
                  h('span', null, item.label),
                  h('button', { type: 'button', class: 'link', dataset: { action: 'goto-step', step: String(item.step) } }, MESSAGES.profile.goComplete),
                ),
              ),
            )
          : null,
      ),
      h('p', { class: 'account-card__level', 'data-role': 'member-level' }, memberLevelText(memberLevelOf(0))),
      h('button', { type: 'button', class: 'btn btn--ghost btn--block text-danger', 'data-action': 'logout' }, MESSAGES.profile.logout),
    ),
    identityPanel.render(),
    h(
      'div',
      { class: 'profile-page__main' },
      h(
        'section',
        { class: 'card profile-orders' },
        h(
          'div',
          { class: 'section__head' },
          h('h2', { class: 'section__title' }, MESSAGES.profile.orderShortcutTitle),
          h('button', { type: 'button', class: 'link', 'data-action': 'all-orders' }, MESSAGES.profile.viewAllOrders + ' ›'),
        ),
        h(
          'div',
          { class: 'order-shortcuts' },
          ORDER_SHORTCUTS.map((item) =>
            h(
              'button',
              { type: 'button', class: 'order-shortcut', dataset: { action: 'order-shortcut', status: item.key } },
              h('span', { class: 'order-shortcut__icon', 'aria-hidden': 'true' }, iconOf(item.icon)),
              h('span', { class: 'order-shortcut__label' }, item.label),
              h('span', { class: 'order-shortcut__badge', 'data-role': 'badge-' + item.key, hidden: true }, '0'),
            ),
          ),
        ),
      ),
      h(
        'section',
        { class: 'card profile-plans' },
        h(
          'div',
          { class: 'section__head' },
          h('h2', { class: 'section__title' }, '我的定期采购'),
          h('button', { type: 'button', class: 'link', 'data-action': 'to-plans' }, '全部任务 ›'),
        ),
        h(
          'div',
          { class: 'plan-mini' },
          h('div', { class: 'plan-mini__item' }, h('span', { class: 'plan-mini__value', 'data-role': 'plan-active' }, '—'), h('span', { class: 'plan-mini__label' }, '进行中任务')),
          h('div', { class: 'plan-mini__item' }, h('span', { class: 'plan-mini__value', 'data-role': 'plan-pending' }, '—'), h('span', { class: 'plan-mini__label' }, '待确认采购单')),
          h('div', { class: 'plan-mini__item' }, h('span', { class: 'plan-mini__value', 'data-role': 'plan-month' }, '—'), h('span', { class: 'plan-mini__label' }, '本月计划笔数')),
        ),
        h(
          'div',
          { class: 'plan-mini__actions' },
          h('button', { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'new-plan' }, '新建定期采购任务'),
          h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'to-plans' }, '进入定期购'),
        ),
      ),
      // 收货地址簿入口
      h(
        'section',
        { class: 'card profile-addresses', 'data-role': 'profile-addresses' },
        h(
          'div',
          { class: 'section__head' },
          h('h2', { class: 'section__title' }, '收货地址'),
          h('a', { class: 'link', href: '#/addresses' }, '管理地址 ›'),
        ),
        h('p', { class: 'profile-preorders__desc' }, '可以保存多条地址（个人/企业都一样），结算时一键切换，有且仅有一条默认。'),
      ),
      // 订单清单（模板）入口
      h(
        'section',
        { class: 'card profile-templates', 'data-role': 'profile-templates' },
        h(
          'div',
          { class: 'section__head' },
          h('h2', { class: 'section__title' }, '我的清单'),
          h('a', { class: 'link', href: '#/templates' }, '全部清单 ›'),
        ),
        h('p', { class: 'profile-preorders__desc' }, '把常买的组合存成清单，购物车或定期购都能一键调用。'),
        h('div', { class: 'profile-demands__actions' },
          h('a', { class: 'btn btn--sm btn--primary', href: '#/templates' }, '查看清单')),
      ),
      // D1 需求悬赏单入口
      h(
        'section',
        { class: 'card profile-demands', 'data-role': 'profile-demands' },
        h(
          'div',
          { class: 'section__head' },
          h('h2', { class: 'section__title' }, '需求广场'),
          h('a', { class: 'link', href: '#/demands' }, '需求广场 ›'),
        ),
        h('p', { class: 'profile-preorders__desc' }, '需求广场混合展示企业采购与个人需求：个人身份可发布个人需求（简易）；已认证企业身份可发布企业采购需求（专业 A–F 表单）；已认证且具备供货资质的企业可认领响应。'),
        h(
          'div',
          { class: 'profile-demands__actions' },
          h('a', { class: 'btn btn--sm btn--primary', href: '#/demand-new' }, '发布需求'),
          h('a', { class: 'btn btn--sm btn--secondary', href: '#/my-demands' }, '我的需求'),
          h('a', { class: 'btn btn--sm btn--secondary', href: '#/governance', 'data-role': 'entry-governance' }, '治理中心'),
          h('a', { class: 'btn btn--sm btn--secondary', href: '#/channel', 'data-role': 'entry-channel' }, '渠道与返点'),
          h('a', { class: 'btn btn--sm btn--secondary', href: '#/plan-import', 'data-role': 'entry-plan-import' }, 'AI 生成计划'),
          h('a', { class: 'btn btn--sm btn--secondary', href: '#/plan-listing', 'data-role': 'entry-plan-listing' }, '计划上架'),
        ),
      ),
      // C 端「发布闲置」入口（个人卖家把闲置挂到商城；在售 ≤5 件）
      h(
        'section',
        { class: 'card profile-idle', 'data-role': 'profile-idle' },
        h(
          'div',
          { class: 'section__head' },
          h('h2', { class: 'section__title' }, '发布闲置'),
          h('a', { class: 'link', href: '#/publish-idle' }, '去发布 ›'),
        ),
        h('p', { class: 'profile-preorders__desc' }, '把不用的闲置挂到商城：必选使用时长，按直线折旧自动估价，可手动改价；个人卖家最多同时上架 5 件。'),
        h(
          'div',
          { class: 'profile-demands__actions' },
          h('a', { class: 'btn btn--sm btn--primary', href: '#/publish-idle' }, '发布闲置'),
        ),
      ),
      // CR05-PREORDER-NOUI-01：我的预定（此前只有写入能力，用户预定了再也看不到）
      h(
        'section',
        { class: 'card profile-preorders', 'data-role': 'profile-preorders' },
        h(
          'div',
          { class: 'section__head' },
          h('h2', { class: 'section__title' }, '我的预定'),
          h('span', { class: 'profile-preorders__count', 'data-role': 'preorder-count' }, '—'),
        ),
        h(
          'p',
          { class: 'profile-preorders__desc' },
          '批次售罄时可排队预定，到货后按下单顺序履约（按上架时价成交，不锁价）。排队中的预定可以随时取消。',
        ),
        h('div', { class: 'profile-preorders__list', 'data-role': 'preorder-list' }, h('div', { class: 'skeleton skeleton--row' })),
      ),
      h(
        'section',
        { class: 'card profile-factory', 'data-role': 'profile-factory' },
        h(
          'div',
          { class: 'section__head' },
          h('h2', { class: 'section__title' }, '生产管理'),
          h('span', { class: 'tag', 'data-role': 'factory-role-tag' }, isFactory ? '生产经理' : '买家'),
        ),
        h(
          'p',
          { class: 'profile-factory__desc' },
          isFactory
            ? '你是生产经理：可以查看所有订单流入情况，并把待确认任务合并成生产批次。'
            : '切换到生产经理视角，可以查看订单流入、生成生产批次并完工入库。',
        ),
        h(
          'div',
          { class: 'profile-factory__actions' },
          isFactory
            ? h('button', { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'to-factory' }, '进入生产端')
            : null,
          h(
            'button',
            { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'toggle-factory-role' },
            isFactory ? '切回买家视角' : '切换为生产经理',
          ),
        ),
      ),
      h(
        'section',
        { class: 'card weekend-card' },
        h('h2', { class: 'section__title' }, MESSAGES.profile.myWeekend),
        h('p', { class: 'weekend-card__theme', 'data-role': 'weekend-theme' }, theme.title),
        h('p', { class: 'weekend-card__countdown', 'data-role': 'weekend-countdown' }, formatCountdown(theme.targetTs - Date.now())),
        h('p', { class: 'weekend-card__saved' }, MESSAGES.profile.savedThisWeek + ' ', h('span', { 'data-role': 'saved-amount' }, formatCents(0))),
        h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'go-home' }, MESSAGES.common.goShopping),
      ),
      h(
        'section',
        { class: 'card profile-tools' },
        h('h2', { class: 'section__title' }, MESSAGES.profile.toolGridTitle),
        h(
          'div',
          { class: 'tool-grid', 'data-role': 'tool-grid' },
          TOOL_ITEMS.map((tool) =>
            h(
              'button',
              { type: 'button', class: 'tool-grid__item', dataset: { action: 'tool', tool: tool.key } },
              h('span', { class: 'tool-grid__icon', 'aria-hidden': 'true' }, iconOf(tool.icon)),
              h('span', { class: 'tool-grid__label' }, tool.label),
            ),
          ),
        ),
      ),
    ),
  );
}

export function mount(el, params = {}, ctx = {}) {
  const navigate = ctx.navigate || (() => {});
  const store = ctx.store;
  const page = qs('.profile-page', el) || el;
  const offs = [];
  offs.push(identityPanel.mount(page));
  let timer = null;

  const theme = weekendTheme(Date.now());
  const countdown = qs('[data-role="weekend-countdown"]', page);
  if (countdown) {
    timer = setInterval(() => {
      countdown.textContent = formatCountdown(theme.targetTs - Date.now());
    }, 1000);
  }

  let disposed = false;

  const loadOrders = async () => {
    const result = await api.getOrders({ status: 'all' });
    if (disposed || !result.ok) return;
    const stats = result.data.stats;
    for (const shortcut of ORDER_SHORTCUTS) {
      const badge = qs('[data-role="badge-' + shortcut.key + '"]', page);
      if (!badge) continue;
      const count = orderBadgeCount(stats, shortcut.key);
      badge.textContent = String(count);
      badge.hidden = count === 0;
    }
    const level = qs('[data-role="member-level"]', page);
    if (level) level.textContent = memberLevelText(memberLevelOf(stats.all));
    const saved = qs('[data-role="saved-amount"]', page);
    if (saved) saved.textContent = formatCents(result.data.savedCents);
  };

  const openReceiver = async () => {
    const saved = await api.getReceiver();
    const receiver = saved.ok ? saved.data.receiver : null;
    return modal.open({
      title: MESSAGES.profile.toolReceiver,
      content: receiver
        ? h('div', null, h('p', null, receiver.name + ' ' + receiver.phone), h('p', null, receiver.address))
        : h('p', null, MESSAGES.receiver.empty),
      hideCancel: true,
      confirmText: MESSAGES.common.ok,
    });
  };

  const openSupport = () =>
    modal.open({
      title: MESSAGES.profile.toolSupport,
      content: h('p', null, MESSAGES.profile.supportBody),
      hideCancel: true,
      confirmText: MESSAGES.common.ok,
    });

  const openAbout = () =>
    modal.open({
      title: MESSAGES.profile.toolAbout,
      content: h(
        'div',
        null,
        h('p', null, APP_VERSION),
        // 构建版本（读取 src/assets/version.json，与 exe 的 VERSIONINFO 同源）
        h('p', { 'data-role': 'build-version' }, buildInfoText || '正在读取构建信息…'),
        h('p', null, MESSAGES.profile.aboutTech),
      ),
      cancelText: MESSAGES.profile.clearData,
      confirmText: MESSAGES.common.ok,
      onCancel: () => {
        modal.confirm({
          title: MESSAGES.profile.clearData,
          content: MESSAGES.profile.clearDataConfirm,
          danger: true,
          confirmText: MESSAGES.common.confirm,
          onConfirm: async () => {
            api.clearDemoData();
            if (store) store.clearSession();
            navigate('#/login', { replace: true });
          },
        });
      },
    });

  // CR-03 定期购：个人中心摘要（进行中任务 / 待确认采购单 / 本月计划笔数）
  const loadPlans = async () => {
    const planApiRef = ctx.planApi || (await import('../api/plan-api.js')).default;
    const result = await planApiRef.getOverview();
    if (disposed || !result.ok) return;
    const stats = result.data.stats;
    const set = (role, value) => {
      const node = qs('[data-role="' + role + '"]', page);
      if (node) node.textContent = String(value);
    };
    set('plan-active', stats.activeCount);
    set('plan-pending', stats.pendingCount);
    set('plan-month', stats.monthPlannedCount);
  };

  /**
   * 构建版本信息：读取 src/assets/version.json（由 tools/make-version.mjs 从 constants.js 生成）。
   * 它同时被构建脚本写进 exe 的 VERSIONINFO 资源，所以这一处展示是「网页 / 构建 / exe 属性」
   * 三方一致的可视证据。取不到就静默保留默认文案（离线打开 file:// 时也会失败）。
   */
  const loadBuildInfo = async () => {
    try {
      const response = await fetch('/src/assets/version.json', { cache: 'no-store' });
      if (!response.ok) return;
      const info = await response.json();
    if (disposed) return;
      if (info && info.versionText) {
        buildInfoText = info.productName + ' ' + info.versionText + ' · 数据模型 v' + info.schemaVersion;
        // document 全量回填：页面内与「关于」弹窗（#modal-root）里的同名节点都要更新
        qsa('[data-role="build-version"]').forEach((node) => {
          node.textContent = buildInfoText;
        });
      }
    } catch (error) {
      /* 静默：版本信息属于锦上添花，失败不影响个人中心 */
    }
  };

  offs.push(
    on(page, 'click', async (event) => {
      const target = event.target;
      if (!target.closest) return undefined;
      const shortcut = target.closest('[data-action="order-shortcut"]');
      if (shortcut) return navigate('#/orders?status=' + shortcut.dataset.status);
      if (target.closest('[data-action="all-orders"]')) return navigate('#/orders');
      if (target.closest('[data-action="go-home"]')) return navigate('#/');
      if (target.closest('[data-action="to-plans"]')) return navigate('#/plans');
      if (target.closest('[data-action="new-plan"]')) return navigate('#/plans/edit');
      if (target.closest('[data-action="to-factory"]')) return navigate('#/factory');
      if (target.closest('[data-action="toggle-factory-role"]')) {
        const apiRef = ctx.productionApi || (await import('../api/production-api.js')).default;
        const me = store ? store.getState().user : null;
        const next = !(me && me.role === 'factory');
        const result = await apiRef.setFactoryRole(next);
        if (!result.ok) return toast.error(result.error.message);
        if (store) store.setUser(result.data.user);
        toast.success(next ? '已切换为生产经理视角' : '已切回买家视角');
        // 角色变化会影响导航入口与卡片本身 → 重渲染当前页（router 会先跑上一页的 cleanup）
        if (typeof ctx.refresh === 'function') ctx.refresh();
        return undefined;
      }
      const gotoStep = target.closest('[data-action="goto-step"]');
      if (gotoStep) return navigate('#/onboarding?step=' + gotoStep.dataset.step);
      const tool = target.closest('[data-action="tool"]');
      if (tool) {
        const key = tool.dataset.tool;
        if (key === 'security') return navigate('#/settings/security');
        if (key === 'receiver') return openReceiver();
        if (key === 'support') return openSupport();
        return openAbout();
      }
      const cancelBtn = target.closest('[data-action="cancel-preorder"]');
      if (cancelBtn) {
        const id = cancelBtn.dataset.id;
        const result = await api.cancelPreorder(id);
        if (disposed) return undefined;
        if (!result.ok) return toast.error(result.error.message);
        toast.success('已取消预定');
        return loadPreorders();
      }
      if (target.closest('[data-action="logout"]')) {
        return modal.confirm({
          title: MESSAGES.profile.logoutConfirm,
          confirmText: MESSAGES.profile.logout,
          onConfirm: async () => {
            await api.logout();
            if (store) store.clearSession();
            toast.success(MESSAGES.profile.logoutDone);
            navigate('#/login', { replace: true });
          },
        });
      }
      return undefined;
    }),
  );

  /** 我的预定：列出排队中的预定并允许取消（CR05-PREORDER-NOUI-01） */
  const loadPreorders = async () => {
    const result = await api.getPreorders();
    if (disposed) return;
    const host = qs('[data-role="preorder-list"]', page);
    const countNode = qs('[data-role="preorder-count"]', page);
    if (!host) return;
    const rows = result.ok && Array.isArray(result.data.list) ? result.data.list : [];
    const queued = rows.filter((item) => item.status === PREORDER_STATUS.queued);
    if (countNode) countNode.textContent = queued.length + ' 张排队中';
    host.textContent = '';
    if (!queued.length) {
      host.appendChild(h('p', { class: 'profile-preorders__empty', 'data-role': 'preorder-empty' }, '暂无排队中的预定'));
      return;
    }
    for (const item of queued) {
      const snapshot = item.productSnapshot || {};
      host.appendChild(
        h(
          'div',
          { class: 'profile-preorders__row', dataset: { id: item.id } },
          h('span', { class: 'profile-preorders__emoji', 'aria-hidden': 'true' }, snapshot.emoji || '🛍️'),
          h(
            'div',
            { class: 'profile-preorders__body' },
            h('p', { class: 'profile-preorders__title' }, (snapshot.title || item.productId) + (snapshot.specLabel ? ' · ' + snapshot.specLabel : '')),
            h('p', { class: 'profile-preorders__meta' }, '预定 ' + item.qty + ' 件 · 排队中' + (item.planId ? ' · 已绑定期购计划' : '')),
          ),
          h(
            'button',
            { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'cancel-preorder', 'data-id': item.id },
            '取消预定',
          ),
        ),
      );
    }
  };

  loadOrders();
  loadPlans();
  loadBuildInfo();
  loadPreorders();

  return () => {
    disposed = true;
    if (timer) clearInterval(timer);
    for (const off of offs) if (typeof off === 'function') off();
  };
}

export default { render, mount };
