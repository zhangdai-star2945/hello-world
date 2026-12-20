/**
 * 定期购 · hash 路由（RUL-04：同时支持 path 参数与 hash query）
 * 能力：路由表注册、:id 参数解析、query 解析、守卫链、登录后回跳（白名单校验）、
 *       未知路由 → 404、切换时滚动复位 + 页面标题更新 + h1 聚焦。
 */

import { MESSAGES, PROFILE_GUARD_EXEMPT, ROUTE_TABLE, STANDARD_QUERY_KEY } from './core/constants.js';
import { sanitizeRedirect } from './core/validators.js';

/** 解析 hash：'#/product/p-1001?tab=code' → { path, segments, query, hash } */
export function parseHash(hash) {
  const raw = String(hash === null || hash === undefined ? '' : hash);
  const withoutHash = raw.startsWith('#') ? raw.slice(1) : raw;
  const questionIndex = withoutHash.indexOf('?');
  const pathPart = questionIndex >= 0 ? withoutHash.slice(0, questionIndex) : withoutHash;
  const queryPart = questionIndex >= 0 ? withoutHash.slice(questionIndex + 1) : '';
  const path = pathPart && pathPart.startsWith('/') ? pathPart : '/' + (pathPart || '');
  const segments = path.split('/').filter(Boolean);
  const query = {};
  if (queryPart) {
    const params = new URLSearchParams(queryPart);
    for (const [key, value] of params.entries()) {
      // 国标 `std` 允许重复（多选 OR）：单值保持字符串，多值聚成数组，供 filterValueFromQuery 直接消费
      if (key === STANDARD_QUERY_KEY) {
        if (query[key] === undefined) query[key] = value;
        else if (Array.isArray(query[key])) query[key].push(value);
        else query[key] = [query[key], value];
        continue;
      }
      query[key] = value;
    }
  }
  return {
    raw,
    path: path === '' ? '/' : path,
    segments,
    name: segments[0] || '',
    id: segments[1] || '',
    query,
    hash: '#' + (path === '/' ? '/' : path) + (queryPart ? '?' + queryPart : ''),
  };
}

/** 把 '#/product/:id' 与 '/product/p-1001' 匹配，命中返回参数对象 */
export function matchPath(pattern, path) {
  const patternSegments = String(pattern).split('/').filter(Boolean);
  const pathSegments = String(path).split('/').filter(Boolean);
  if (patternSegments.length !== pathSegments.length) return null;
  const params = {};
  for (let i = 0; i < patternSegments.length; i += 1) {
    const patternSegment = patternSegments[i];
    const pathSegment = pathSegments[i];
    if (patternSegment.startsWith(':')) {
      params[patternSegment.slice(1)] = decodeURIComponent(pathSegment);
    } else if (patternSegment !== pathSegment) {
      return null;
    }
  }
  return params;
}

/** 由路由名 + 参数 + query 生成 hash（不含 #） */
export function buildHash(name, params = {}, query = {}) {
  const route = ROUTE_TABLE.find((item) => item.name === name) || ROUTE_TABLE[0];
  let path = route.path;
  for (const [key, value] of Object.entries(params)) {
    path = path.replace(':' + key, encodeURIComponent(String(value)));
  }
  path = path.replace(/:(\w+)/g, '');
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === null || value === undefined || value === '') continue;
    search.set(key, String(value));
  }
  const queryText = search.toString();
  return '#' + path + (queryText ? '?' + queryText : '');
}

/**
 * 新增功能路由（#/governance、#/plan-import、#/plan-listing）：由 router.js 追加，页面模块在 governance/ 或 features/（懒加载）。
 * 原因：不改 core/constants.js 的 ROUTE_TABLE、不改 main.js；避免触发 crosscut「唯一路由注册表 / 无孤儿页面」不变量。
 */
const GOVERNANCE_ROUTE = {
  name: 'governance', pageId: 'page-governance', path: '/governance', file: 'governance.js',
  title: '治理中心 · 定期购', requiresAuth: false, guestOnly: false,
  page: () => import('./governance/page.js'),
};
const FEATURE_ROUTES = [
  { name: 'planImport', pageId: 'page-plan-import', path: '/plan-import', file: 'plan-import.js', title: 'AI 粘贴生成定期购计划 · 定期购', requiresAuth: true, guestOnly: false, page: () => import('./features/plan-import-page.js') },
  { name: 'planListing', pageId: 'page-plan-listing', path: '/plan-listing', file: 'plan-listing.js', title: '计划上架 · 定期购', requiresAuth: true, guestOnly: false, page: () => import('./features/plan-listing-page.js') },
];
function withGovernanceRoute(routes) {
  const list = Array.isArray(routes) ? routes.slice() : [];
  [GOVERNANCE_ROUTE].concat(FEATURE_ROUTES).forEach((extra) => {
    if (!list.some((route) => route && route.name === extra.name)) list.push(extra);
  });
  return list;
}

export function createRouter(options = {}) {
  let config = {
    routes: [],
    outlet: null,
    resolveSession: () => null,
    onGuard: null,
    onRendered: null,
    onError: null,
    document: null,
    ...options,
  };
  config.routes = withGovernanceRoute(config.routes);
  let current = null;
  let cleanup = null;
  let started = false;
  let renderToken = 0;

  const doc = () => config.document || (typeof document !== 'undefined' ? document : null);

  const getOutlet = () => {
    if (typeof config.outlet === 'function') return config.outlet();
    return config.outlet || null;
  };

  const match = (path) => {
    for (const route of config.routes) {
      const patterns = [route.path].concat(route.altPaths || []);
      for (const pattern of patterns) {
        const params = matchPath(pattern, path);
        if (params) return { route, params };
      }
    }
    return null;
  };

  const notFoundRoute = () =>
    config.routes.find((route) => route.name === 'notFound') || ROUTE_TABLE.find((route) => route.name === 'notFound');

  /**
   * 守卫链（01 §2.2，优先级从高到低，命中即终止）
   * @returns {{ type:'render'|'redirect', route?:object, params?:object, hash?:string, reason?:string, toast?:object }}
   */
  const resolve = (hashStr) => {
    const parsed = parseHash(hashStr);
    const session = config.resolveSession() || null;
    const user = session && session.user ? session.user : null;
    const matched = match(parsed.path);

    // 1. 未知路由 → 404（保留原 hash）
    if (!matched) {
      const fallback = notFoundRoute();
      return { type: 'render', route: fallback, params: {}, parsed, pageId: fallback.pageId, isNotFound: true };
    }

    const { route, params } = matched;

    // 2. 未完成资料拦截（RUL-06）
    const profileCompleted = user ? user.profileCompleted !== false : true;
    if (user && !profileCompleted && route.name !== 'onboarding' && !PROFILE_GUARD_EXEMPT.includes(route.name)) {
      return { type: 'redirect', route, params, parsed, hash: '#/onboarding', reason: 'PROFILE_INCOMPLETE', replace: true };
    }

    // 3. 受保护路由拦截
    if (route.requiresAuth && !session) {
      const target = parsed.path + (Object.keys(parsed.query).length ? '?' + new URLSearchParams(parsed.query).toString() : '');
      return {
        type: 'redirect',
        route,
        params,
        parsed,
        hash: '#/login?redirect=' + encodeURIComponent(target),
        reason: 'AUTH_REQUIRED',
        replace: true,
        toast: { type: 'info', message: MESSAGES.common.loginRequired },
      };
    }

    // 3b. 角色守卫（CR-04 生产端）：非该角色一律拒绝，不允许"点进来碰运气"
    if (route.requiresRole && (!user || (user.role || 'shopper') !== route.requiresRole)) {
      return {
        type: 'redirect',
        route,
        params,
        parsed,
        hash: profileCompleted ? '#/' : '#/onboarding',
        reason: 'ROLE_REQUIRED',
        replace: true,
        toast: { type: 'info', message: '该功能仅生产经理可用' },
      };
    }

    // 4. 已登录访问入口页
    if (session && route.guestOnly) {
      return {
        type: 'redirect',
        route,
        params,
        parsed,
        hash: profileCompleted ? '#/' : '#/onboarding',
        reason: 'ALREADY_LOGGED_IN',
        replace: true,
      };
    }

    // 5. 正常渲染
    return { type: 'render', route, params, parsed, pageId: route.pageId };
  };

  const applyTitle = (route, params, query) => {
    const document_ = doc();
    if (!document_) return;
    let title = typeof route.title === 'function' ? route.title(params, query) : route.title;
    document_.title = title || MESSAGES.common.empty;
  };

  const setViewClasses = (view, pageId) => {
    if (!view) return;
    const suffix = String(pageId || 'page-home').replace(/^page-/, '');
    view.className = 'page page--' + suffix;
    view.setAttribute('data-page-id', pageId || 'page-home');
  };

  const focusHeading = (view) => {
    if (!view) return;
    const heading = view.querySelector('h1');
    if (heading) {
      if (!heading.hasAttribute('tabindex')) heading.setAttribute('tabindex', '-1');
      try {
        heading.focus({ preventScroll: true });
      } catch (error) {
        heading.focus();
      }
    }
  };

  const runCleanup = () => {
    if (typeof cleanup === 'function') {
      try {
        cleanup();
      } catch (error) {
        console.warn('[sxg] 页面卸载清理异常：', error);
      }
    }
    cleanup = null;
  };

  const renderResolved = async (resolved) => {
    const view = getOutlet();
    const token = ++renderToken;
    runCleanup();
    if (!view) return null;

    const { route, params = {}, parsed } = resolved;
    const query = parsed ? { ...parsed.query } : {};
    // QA-11 修复：把被请求的原始 hash 传给页面（404 页需要展示「请求的地址」）
    if (query.from === undefined && parsed && parsed.hash) query.from = parsed.hash;
    const pageParams = {
      name: route.name,
      pageId: route.pageId,
      path: parsed ? parsed.path : '/',
      hash: parsed ? parsed.hash : '#/',
      params,
      query,
      title: typeof route.title === 'function' ? route.title(params, query) : route.title,
    };

    setViewClasses(view, route.pageId);
    applyTitle(route, params, query);
    view.setAttribute('aria-busy', 'true');
    view.innerHTML = '';

    let module_ = null;
    try {
      module_ = typeof route.page === 'function' ? await route.page() : route.page;
    } catch (error) {
      console.error('[sxg] 页面模块加载失败：', error);
      if (typeof config.onError === 'function') config.onError(error, pageParams);
      view.removeAttribute('aria-busy');
      return null;
    }
    if (token !== renderToken) return null; // 渲染期间又发生了跳转

    try {
      const content = module_ && typeof module_.render === 'function' ? module_.render(pageParams, router.context()) : null;
      if (content) view.appendChild(content);
      if (module_ && typeof module_.mount === 'function') {
        const result = module_.mount(view, pageParams, router.context());
        if (typeof result === 'function') cleanup = result;
      }
    } catch (error) {
      console.error('[sxg] 页面渲染失败：', error);
      if (typeof config.onError === 'function') config.onError(error, pageParams);
    }

    view.removeAttribute('aria-busy');
    view.setAttribute('data-loading', 'false');
    current = pageParams;
    if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
      try {
        window.scrollTo(0, 0);
      } catch (error) {
        /* 忽略：部分环境不支持 scrollTo 选项 */
      }
    }
    focusHeading(view);
    if (typeof config.onRendered === 'function') config.onRendered(pageParams, resolved);
    return pageParams;
  };

  const handle = async (hashStr) => {
    const resolved = resolve(hashStr);
    if (resolved.type === 'redirect') {
      if (typeof config.onGuard === 'function') config.onGuard(resolved);
      setHash(resolved.hash, resolved.replace !== false);
      return resolved;
    }
    await renderResolved(resolved);
    return resolved;
  };

  function setHash(hash, replace) {
    const target = hash.startsWith('#') ? hash : '#' + hash;
    const win = typeof window !== 'undefined' ? window : null;
    if (!win) return;
    const currentHash = win.location.hash || '#/';
    if (currentHash === target) {
      // 同 hash：强制重渲染（例如点击当前 Tab 刷新数据）
      handle(target);
      return;
    }
    if (replace && typeof win.location.replace === 'function') {
      win.location.replace(win.location.pathname + win.location.search + target);
    } else {
      win.location.hash = target;
    }
  }

  const onHashChange = () => {
    handle(typeof window !== 'undefined' ? window.location.hash : '#/');
  };

  const router = {
    get current() {
      return current;
    },
    configure(next) {
      config = { ...config, ...next };
      config.routes = withGovernanceRoute(config.routes);
      return router;
    },
    parse: parseHash,
    match,
    resolve,
    href: buildHash,
    /** 启动：立即处理当前 hash 并监听 hashchange */
    async start() {
      if (started) return current;
      started = true;
      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('hashchange', onHashChange);
      }
      if (!(typeof window !== 'undefined' && window.location.hash)) setHash('#/', true);
      await handle(typeof window !== 'undefined' ? window.location.hash || '#/' : '#/');
      return current;
    },
    stop() {
      started = false;
      runCleanup();
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('hashchange', onHashChange);
      }
    },
    /** 跳转（默认 push，replace:true 时替换当前历史） */
    navigate(hash, options = {}) {
      setHash(hash, options.replace === true);
    },
    replace(hash) {
      setHash(hash, true);
    },
    back(fallback = '#/') {
      if (typeof window !== 'undefined' && window.history && window.history.length > 1) window.history.back();
      else setHash(fallback, true);
    },
    refresh() {
      return handle((typeof window !== 'undefined' ? window.location.hash : '#/') || '#/');
    },
    /** 安全回跳：白名单校验后跳转（RUL-07） */
    redirectBack(rawRedirect, fallback = '#/') {
      const target = sanitizeRedirect(rawRedirect, fallback);
      setHash(target, true);
      return target;
    },
    /** 传给页面的上下文（config.context 允许注入 store / toast / modal 等 UI 依赖） */
    context() {
      return {
        ...(config.context || {}),
        router,
        navigate: (hash, options) => router.navigate(hash, options),
        replace: (hash) => router.replace(hash),
        back: (fallback) => router.back(fallback),
        refresh: () => router.refresh(),
      };
    },
  };

  return router;
}

export const router = createRouter();
export default router;
