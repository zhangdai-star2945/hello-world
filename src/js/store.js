/**
 * 定期购 · 应用状态容器（订阅 / 发布 + 局部重渲染）
 * 管理：会话（session/user）、购物车（cart/totals）、UI（loading/route/toast 状态位）。
 * 该模块属于 UI 层，允许在函数体内访问 window / localStorage；顶层只做纯声明。
 */

import { LIMITS, MESSAGES, STORAGE_KEYS } from './core/constants.js';
import api from './api/mock-api.js';
import planApi from './api/plan-api.js';
import { local, session as sessionStore } from './api/storage.js';

export const INITIAL_STATE = {
  ready: false,
  session: null,
  user: null,
  cart: [],
  cartTotals: { itemCount: 0, goodsCents: 0, discountCents: 0, payableCents: 0, hasSelection: false, selectedCount: 0, lineCount: 0 },
  cartCount: 0,
  orders: [],
  orderStats: { all: 0, pending: 0, paid: 0, shipped: 0, done: 0, canceled: 0 },
  // CR-03 定期购：导航角标（待确认采购单数 / 进行中任务数）
  planPending: 0,
  planActive: 0,
  ui: { loading: {}, route: null, sessionExpired: false, lastError: null },
};

export function createStore(initialState = INITIAL_STATE) {
  let state = { ...INITIAL_STATE, ...initialState };
  const listeners = new Set();
  const selections = new Set();

  const notify = (prev) => {
    for (const listener of Array.from(listeners)) {
      try {
        listener(state, prev);
      } catch (error) {
        console.warn('[sxg] store 订阅回调异常：', error);
      }
    }
    for (const entry of Array.from(selections)) {
      let next;
      try {
        next = entry.selector(state);
      } catch (error) {
        continue;
      }
      if (entry.last === undefined || !Object.is(entry.last, next) || entry.always) {
        entry.last = next;
        try {
          entry.callback(next, state);
        } catch (error) {
          console.warn('[sxg] store 局部重渲染回调异常：', error);
        }
      }
    }
  };

  const store = {
    getState() {
      return state;
    },
    /** 合并式更新：patch 可以是对象或 (state) => partial */
    setState(patch) {
      const prev = state;
      const partial = typeof patch === 'function' ? patch(state) : patch;
      if (!partial) return state;
      state = { ...state, ...partial };
      notify(prev);
      return state;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** 局部重渲染：selector 结果变化时触发 callback（返回解绑函数） */
    select(selector, callback, options = {}) {
      const entry = { selector, callback, last: undefined, always: options.always === true };
      selections.add(entry);
      if (options.immediate !== false) {
        entry.last = selector(state);
        callback(entry.last, state);
      }
      return () => selections.delete(entry);
    },

    /* -------------------------- 会话 -------------------------- */

    /** 应用启动：种子化 → 恢复会话 → 拉取购物车 */
    async init() {
      const seedResult = api.bootstrap();
      const restored = await api.restoreSession();
      const data = restored.ok ? restored.data : { session: null, user: null, expired: false };
      store.setState({ session: data.session, user: data.user, ready: true, ui: { ...state.ui, sessionExpired: Boolean(data.expired) } });
      if (data.session) await store.refreshCart();
      return { seeded: seedResult, session: data.session, user: data.user };
    },
    setSession(sessionRecord, user) {
      store.setState({ session: sessionRecord || null, user: user || null, ui: { ...state.ui, sessionExpired: false } });
    },
    clearSession() {
      store.setState({
        session: null,
        user: null,
        cart: [],
        cartCount: 0,
        cartTotals: INITIAL_STATE.cartTotals,
        orders: [],
        orderStats: INITIAL_STATE.orderStats,
        planPending: 0,
        planActive: 0,
      });
    },
    async logout() {
      await api.logout();
      store.clearSession();
    },
    isLoggedIn() {
      return Boolean(state.session && state.user);
    },
    isProfileCompleted() {
      return Boolean(state.user && state.user.profileCompleted);
    },
    setUser(user) {
      store.setState({ user: user || null });
    },

    /* -------------------------- 购物车 -------------------------- */

    async refreshCart() {
      if (!state.session) return null;
      const result = await api.getCart();
      if (!result.ok) {
        if (result.error.code === 'UNAUTHORIZED' || result.error.code === 'SESSION_EXPIRED') store.clearSession();
        return null;
      }
      store.setCart(result.data.lines, result.data.totals);
      return result.data;
    },
    setCart(lines, totals) {
      const list = Array.isArray(lines) ? lines : [];
      store.setState({
        cart: list,
        cartCount: list.length,
        cartTotals: totals || INITIAL_STATE.cartTotals,
      });
    },
    cartBadgeText() {
      const count = state.cart.filter((line) => line && line.qty > 0).length;
      if (!state.session) return '';
      return count > LIMITS.CART_BADGE_MAX ? LIMITS.CART_BADGE_MAX + '+' : count > 0 ? String(count) : '';
    },
    cartItemCount() {
      return state.cart.reduce((total, line) => total + (Number(line.qty) || 0), 0);
    },

    /* -------------------------- 订单 -------------------------- */

    async refreshOrders(status = 'all') {
      if (!state.session) return null;
      const result = await api.getOrders({ status });
      if (!result.ok) return null;
      store.setState({ orders: result.data.orders, orderStats: result.data.stats });
      return result.data;
    },

    /* -------------------------- 定期购（CR-03） -------------------------- */

    /** 刷新导航角标所需的最小数据（进行中任务数 / 待确认采购单数） */
    async refreshPlanBadge() {
      if (!state.session) {
        store.setState({ planPending: 0, planActive: 0 });
        return null;
      }
      const result = await planApi.planCount();
      if (!result.ok) return null;
      store.setState({ planPending: result.data.pendingCount, planActive: result.data.activeCount });
      return result.data;
    },
    setPlanBadge(pendingCount, activeCount) {
      store.setState({
        planPending: Number(pendingCount) || 0,
        planActive: Number.isFinite(Number(activeCount)) ? Number(activeCount) : state.planActive,
      });
    },

    /* ------------------------------- UI ------------------------------- */

    setRoute(routeInfo) {
      store.setState({ ui: { ...state.ui, route: routeInfo } });
    },
    setLoading(key, value) {
      store.setState({ ui: { ...state.ui, loading: { ...state.ui.loading, [key]: Boolean(value) } } });
    },
    isLoading(key) {
      return Boolean(state.ui.loading[key]);
    },
    setError(error) {
      store.setState({ ui: { ...state.ui, lastError: error || null } });
    },

    /* --------------------------- 跨标签页同步 --------------------------- */

    /**
     * 监听 window.storage：任一标签页登录 / 退出后同步登录态（01 §5.5）
     * @param {{ onLogout?:(message:string)=>void, onLogin?:Function }} handlers
     */
    initCrossTab(handlers = {}) {
      if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return () => {};
      const onStorage = async (event) => {
        if (!event || event.key !== STORAGE_KEYS.session) return;
        const before = Boolean(state.session);
        const restored = await api.restoreSession();
        const data = restored.ok ? restored.data : { session: null, user: null };
        if (data.session) {
          store.setSession(data.session, data.user);
          await store.refreshCart();
          if (!before && typeof handlers.onLogin === 'function') handlers.onLogin(data);
        } else {
          store.clearSession();
          if (before && typeof handlers.onLogout === 'function') handlers.onLogout(MESSAGES.session.logoutElsewhere);
        }
      };
      window.addEventListener('storage', onStorage);
      return () => window.removeEventListener('storage', onStorage);
    },

    /** 存储降级提示（隐私模式 / 配额满）：仅提示，不影响页面可用性 */
    storageMode() {
      return { local: local.degraded ? 'memory' : 'persistent', session: sessionStore.degraded ? 'memory' : 'persistent' };
    },
  };

  return store;
}

export const store = createStore();
export default store;
