/**
 * 定期购 · 应用引导（唯一入口脚本）
 * 职责：种子化 + 恢复会话 → 挂载导航壳（header / tabbar / toast / modal）→ 注册路由表 → 启动路由 →
 *       全局未捕获错误兜底渲染错误页 → 跨标签页登录态同步。
 * 技术栈：零依赖原生 ES Modules，无构建步骤（见 docs/02-architecture.md）。
 */

import { APP_NAME, MESSAGES, ROUTE_TABLE } from './core/constants.js';
import { h, qs, clear } from './core/dom.js';
import api from './api/mock-api.js';
import planApi from './api/plan-api.js';
import productionApi from './api/production-api.js';
import productAdminApi from './api/product-admin-api.js';
import costAuditApi from './api/cost-audit-api.js';
// R5(2) 第二轮纠偏：售后 SLA 定时执行器（本地仅页面打开时运行；生产部署需服务端调度）
import { startSlaWatch } from './api/sla-watch.js';
// R5 需求履约 SLA 定时执行器（listed→交付→验收/争议；本地页面打开时运行，生产需服务端调度）
import { startDemandSlaWatch } from './api/demand-fulfillment-api.js';
import { store } from './store.js';
import { router } from './router.js';
import header from './components/header.js';
import tabbar from './components/tabbar.js';
import toast from './components/toast.js';
import modal from './components/modal.js';

/** 页面模块动态加载表：路由名 → import()（保证路由全可达且首屏只加载首页相关模块） */
const PAGE_LOADERS = {
  home: () => import('./pages/home.js'),
  search: () => import('./pages/search.js'),
  category: () => import('./pages/category.js'),
  product: () => import('./pages/product-detail.js'),
  cart: () => import('./pages/cart.js'),
  orders: () => import('./pages/orders.js'),
  profile: () => import('./pages/profile.js'),
  security: () => import('./pages/settings-security.js'),
  login: () => import('./pages/login.js'),
  register: () => import('./pages/register.js'),
  forgot: () => import('./pages/forgot-password.js'),
  onboarding: () => import('./pages/onboarding.js'),
  // CR-03 定期购：两处登记缺一不可（router 用 route.name 取 loader）
  plans: () => import('./pages/plans.js'),
  planEdit: () => import('./pages/plan-editor.js'),
  // CR-04 生产端
  factory: () => import('./pages/factory.js'),
  // 制度C 零售履约与售后（工厂 / 商家工作台）
  fulfillment: () => import('./pages/fulfillment.js'),
  // CR-05 B 端商品管理
  productsAdmin: () => import('./pages/products-admin.js'),
  // 平台成本监督 · 演示（平台演示身份；路由见 ROUTE_TABLE costSupervision）
  costSupervision: () => import('./pages/cost-supervision.js'),
  // D1 需求悬赏单
  demands: () => import('./pages/demands.js'),
  demandNew: () => import('./pages/demand-new.js'),
  demandDetail: () => import('./pages/demand-detail.js'),
  myDemands: () => import('./pages/my-demands.js'),
  addresses: () => import('./pages/addresses.js'),
  templates: () => import('./pages/templates.js'),
  // C 端「发布闲置」（个人卖家）
  publishIdle: () => import('./pages/publish-idle.js'),
  // 渠道与推荐返点（路由由 router.js FEATURE_ROUTES 追加；加载表登记避免孤儿页面）
  channel: () => import('./pages/channel.js'),
  // 运筹节拍 · 影子计划看板（CadenceQuota v1）
  cadence: () => import('./pages/cadence.js'),
  // 支付方式选择（演示）：购物车提交订单后进入，确认后仅调用一次 createOrder
  payment: () => import('./pages/payment.js'),
  notFound: () => import('./pages/not-found.js'),
};

let headerEl = null;
let tabbarEl = null;
let offHeaderSearch = null;

const resolveSession = () => {
  const state = store.getState();
  if (!state.session) return null;
  return { ...state.session, user: state.user };
};

function routes() {
  return ROUTE_TABLE.map((route) => ({ ...route, page: PAGE_LOADERS[route.name] }));
}

function renderShell() {
  const state = store.getState();
  const currentName = (state.ui.route && state.ui.route.name) || 'home';
  const pageTitle = (state.ui.route && state.ui.route.title) || APP_NAME;

  const headerProps = {
    title: pageTitle,
    current: currentName,
    showBack: header.shouldShowBack(currentName),
    user: state.user,
    cartBadge: store.cartBadgeText(),
    planBadge: state.planPending,
    // CR-04 生产端入口只对生产经理可见
    isFactory: Boolean(state.user && state.user.role === 'factory'),
    onBack: () => router.back('#/'),
    onNavigate: (hash) => router.navigate(hash),
    onSearch: (keyword) => {
      api.pushSearchHistory(keyword);
      router.navigate('#/search?q=' + encodeURIComponent(keyword) + '&sort=relevance&page=1');
    },
    onLogout: async () => {
      // modal.confirm 返回 Promise<boolean>：必须先 await 再执行登出（onConfirm 回调会被 confirm 内部覆盖）
      const confirmed = await modal.confirm({
        title: MESSAGES.profile.logoutConfirm,
        confirmText: MESSAGES.profile.logout,
        cancelText: MESSAGES.common.cancel,
      });
      if (!confirmed) return;
      await store.logout();
      toast.success(MESSAGES.profile.logoutDone);
      router.replace('#/login');
    },
  };

  headerEl = header.render(headerProps);
  const previousHeader = qs('[data-role="app-header"]');
  if (previousHeader) previousHeader.replaceWith(headerEl);
  else {
    const mountPoint = qs('#app-header');
    if (mountPoint) mountPoint.replaceWith(headerEl);
    else document.body.insertBefore(headerEl, document.body.firstChild);
  }
  header.bindAccountMenu(headerEl);
  // 顶栏搜索：与首页共用 field.js 的联想与提交实现（01b §3.3）
  if (typeof offHeaderSearch === 'function') offHeaderSearch();
  offHeaderSearch = header.bindHeaderSearch(headerEl, {
    onSubmit: headerProps.onSearch,
    fetchSuggest: async (keyword) => {
      const result = await api.getSearchSuggest(keyword);
      return result.ok ? result.data : [];
    },
  });

  const tabbarProps = { current: currentName, cartBadge: store.cartBadgeText(), onNavigate: (hash) => router.navigate(hash) };
  if (!tabbarEl) {
    tabbarEl = tabbar.render(tabbarProps);
    const mountPoint = qs('#tabbar-root');
    if (mountPoint) mountPoint.appendChild(tabbarEl);
    else document.body.appendChild(tabbarEl);
    tabbar.bindKeyboard(tabbarEl);
  } else {
    tabbar.update(tabbarEl, tabbarProps);
  }
}

/** 全局未捕获错误的兜底页面（控制台报错不得影响页面可用性） */
function renderFatalError(error) {
  const view = qs('#view');
  if (!view) return;
  const fallback = h(
    'div',
    { class: 'page__content error-page', 'data-role': 'fatal-error' },
    h('p', { class: 'error-page__icon', 'aria-hidden': 'true' }, '🛠️'),
    h('h1', { class: 'error-page__title' }, '页面出了点问题'),
    h('p', { class: 'error-page__desc' }, '可以重试，或回到首页继续逛。'),
    h('p', { class: 'error-page__detail', hidden: true }, String((error && error.message) || error || '')),
    h(
      'div',
      { class: 'error-page__actions' },
      h('button', { type: 'button', class: 'btn btn--md btn--primary', onClick: () => router.refresh() }, '重试'),
      h('a', { class: 'btn btn--md btn--secondary', href: '#/' }, MESSAGES.common.goHome),
    ),
  );
  clear(view);
  view.appendChild(fallback);
}

function bindGlobalErrors() {
  if (typeof window === 'undefined') return;
  window.addEventListener('error', (event) => {
    console.error('[sxg] 未捕获错误：', event.error || event.message);
    store.setError(event.error || { message: event.message });
    const view = qs('#view');
    if (view && !view.hasChildNodes()) renderFatalError(event.error || event.message);
  });
  window.addEventListener('unhandledrejection', (event) => {
    console.error('[sxg] 未处理的 Promise 拒绝：', event.reason);
    store.setError(event.reason);
    const view = qs('#view');
    if (view && !view.hasChildNodes()) renderFatalError(event.reason);
  });
}

async function boot() {
  const placeholder = qs('#boot-placeholder');
  let slaWatchHandle = null;
  let demandSlaWatchHandle = null;

  // 1. 种子化（首次运行写入 12 条商品与演示账号）并恢复会话
  try {
    await store.init();
  } catch (error) {
    console.error('[sxg] 初始化失败：', error);
  }

  // 2. 挂载常驻容器
  toast.mount(qs('#toast-root'));
  modal.mount(qs('#modal-root'));

  // 3. 路由
  router.configure({
    routes: routes(),
    outlet: () => qs('#view'),
    resolveSession,
    // 页面通过 ctx.store 访问应用状态（未注入时所有登录态判断都会退化为「未登录」）
    context: { store, toast, modal, api, planApi, productionApi, productAdminApi, costAuditApi },
    onGuard: (resolved) => {
      if (resolved.toast) toast.show(resolved.toast.message, { type: resolved.toast.type });
    },
    onRendered: (pageParams) => {
      store.setRoute(pageParams);
      renderShell();
      if (placeholder && placeholder.parentNode) placeholder.remove();
    },
    onError: (error) => renderFatalError(error),
  });

  // 4. 局部重渲染：会话 / 购物车 / 当前路由 / 定期购角标变化时刷新导航壳
  store.select((state) => state.session, () => {
    renderShell();
    // 登录态变化后顺手校正定期购角标（登出会由 clearSession 归零）
    void store.refreshPlanBadge();
    // R5(2)：登录 / 恢复会话 / 登出时补扫一次售后 SLA（幂等；异常由 watcher 内部吞掉）
    try { slaWatchHandle?.scanNow?.('session'); } catch (error) { /* 旁路：忽略 */ }
  });
  store.select((state) => state.cartCount, () => renderShell());
  store.select((state) => state.user, () => renderShell());
  store.select((state) => state.planPending, () => renderShell());

  // 5. 跨标签页登录态同步
  store.initCrossTab({
    onLogout: (message) => {
      toast.error(message);
      router.replace('#/login');
    },
  });

  bindGlobalErrors();
  renderShell();
  await router.start();

  // 6. CR-03 定期购：惰性触发（项目没有后台定时器，采用「打开应用时补跑到期任务」）
  //    只在已登录且不在定期购页面时静默执行，结果通过角标与 toast 反馈。
  void runPlanTick();

  // 7. R5(2) 售后 SLA 定时执行：立即扫一次 + 每 60s 扫一次；visibilitychange / pageshow / online / 登录恢复时补扫。
  //    幂等（状态机 + 副作用 guard）；本地仅在页面打开时运行，生产环境需要服务端 cron / 消息队列调度（见报告）。
  try {
    slaWatchHandle = startSlaWatch({ intervalMs: 60000 });
  } catch (error) {
    console.warn('[sxg] SLA watcher 启动失败（已忽略）：', error);
  }
  try {
    demandSlaWatchHandle = startDemandSlaWatch({ intervalMs: 60000 });
  } catch (error) {
    console.warn('[sxg] 需求履约 SLA watcher 启动失败（已忽略）：', error);
  }
}

/**
 * 惰性触发一次定期采购检查（补跑规则见 docs/09-plan-design.md §5）
 * 失败一律静默：演示环境里定期购出问题不得影响商城页面的可用性。
 */
async function runPlanTick() {
  const state = store.getState();
  if (!state.session || !state.user) return null;
  try {
    const result = await planApi.runCheck({ catchUp: true });
    if (!result.ok) return null;
    await store.refreshPlanBadge();
    const data = result.data;
    const ordered = data.executed.length;
    const pendings = data.pendings.length;
    if (!ordered && !pendings) return data;
    const parts = [];
    if (ordered) parts.push('自动下单 ' + ordered + ' 笔');
    if (pendings) parts.push('待确认 ' + pendings + ' 张');
    toast.show('定期购已按计划执行：' + parts.join('、'), { type: 'info' });
    return data;
  } catch (error) {
    console.warn('[sxg] 定期购检查失败（已忽略）：', error);
    return null;
  }
}

export { boot, renderFatalError };

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
}
