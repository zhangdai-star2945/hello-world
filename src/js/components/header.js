/**
 * 组件 · 顶部导航壳（移动端标题栏 + 桌面端顶部导航，互斥由 responsive.css 控制）
 * 契约：render(props) -> HTMLElement；update(el, props) 局部更新
 *
 * 2026-12-24 用户要求（本轮 UI 升级）：
 *   · 桌面主导航新增与首页 / 分类同级的「需求广场」链接（#/demands，当前路由高亮）；
 *   · 移动端新增「菜单」按钮与下拉主导航（需求广场 / 首页 / 分类 / 我的订单 / 定期购…可达，当前路由高亮）；
 *   · 购物车入口放到 header 右侧（桌面端在账号右侧最靠右；移动端在动作区最右），保留数量角标（data-role="cart-badge"）、
 *     未登录也可进入（路由守卫会带回登录页，与既有购物车页一致）；旧钩子 data-role="app-header" / data-action="to-login" 等不变。
 */

import { APP_NAME, ROUTE_TABLE, TABBAR_ROOT_ROUTES, MESSAGES } from '../core/constants.js';
import { h, qs, qsa, on, cls } from '../core/dom.js';
import { renderSearch, bindSearch } from './field.js';

/** 主导航（桌面链接与移动菜单共用一份数据；需求广场与首页/分类同级） */
function navItemsOf(planBadge, isFactory) {
  return [
    { name: 'home', hash: '#/', label: '首页' },
    { name: 'category', hash: '#/category', label: '分类' },
    // 需求广场独立一级入口：当前在广场 / 发布 / 详情 / 我的需求时都高亮这一栏
    { name: 'demands', hash: '#/demands', label: '需求广场', match: ['demands', 'demandDetail', 'demandNew', 'myDemands'] },
    { name: 'orders', hash: '#/orders', label: '我的订单' },
    // CR-03 定期购：桌面端主导航入口（当前页高亮 + 待确认采购单角标）
    { name: 'plans', hash: '#/plans', label: '定期购', badge: 'plan' },
    // CR-04 生产端 / CR-05 商品管理：仅生产经理可见，两者相邻
    ...(isFactory
      ? [
          { name: 'factory', hash: '#/factory', label: '生产端' },
          { name: 'productsAdmin', hash: '#/products-admin', label: '商品管理' },
        ]
      : []),
  ].map((item) => ({ ...item, badgeText: item.badge === 'plan' && Number(planBadge) > 0 ? String(Number(planBadge)) : '' }));
}

function isNavActive(item, current) {
  if (!item) return false;
  if (Array.isArray(item.match) && item.match.indexOf(current) >= 0) return true;
  return item.name === current;
}

export function render(props = {}) {
  const {
    title = APP_NAME,
    current = 'home',
    showBack = false,
    user = null,
    cartBadge = '',
    planBadge = 0,
    isFactory = false,
    onBack,
    onNavigate,
    onLogout,
  } = props;
  const cartCount = String(cartBadge === undefined || cartBadge === null ? '' : cartBadge).trim();
  const cartAria = cartCount ? '购物车，' + cartCount + ' 件商品' : '购物车';

  const go = (event, hash, after) => {
    if (typeof onNavigate === 'function') {
      event.preventDefault();
      if (typeof after === 'function') after();
      onNavigate(hash);
    }
  };

  /** 购物车入口（角标 [data-role="cart-badge"]；data-action="to-cart" 兼容旧钩子） */
  const cartLink = (extraClass) =>
    h(
      'a',
      {
        class: cls('app-header__cart', extraClass),
        href: '#/cart',
        dataset: { action: 'to-cart', role: 'header-cart' },
        'aria-label': cartAria,
        title: '购物车',
        onClick: (event) => go(event, '#/cart'),
      },
      h('span', { class: 'app-header__cart-icon', 'aria-hidden': 'true' }, '🛒'),
      extraClass === 'app-header__cart--bar' ? h('span', { class: 'sr-only' }, '购物车') : h('span', { class: 'app-header__cart-label' }, '购物车'),
      h(
        'span',
        {
          class: 'app-header__cart-badge',
          'data-role': 'cart-badge',
          'aria-live': 'polite',
          hidden: !cartCount,
        },
        cartCount,
      ),
    );

  const mobileBar = h(
    'div',
    { class: 'app-header__bar' },
    h(
      'button',
      {
        type: 'button',
        class: cls('app-header__back', !showBack && 'is-hidden'),
        'data-action': 'back',
        'aria-label': MESSAGES.common.back,
        onClick: () => (typeof onBack === 'function' ? onBack() : undefined),
      },
      h('span', { 'aria-hidden': 'true' }, '←'),
    ),
    h('p', { class: 'app-header__title', 'data-role': 'page-title' }, title),
    h(
      'div',
      { class: 'app-header__actions', 'data-role': 'header-actions' },
      // 移动端菜单：展开主导航（需求广场 / 首页 / 分类 / 订单 / 定期购…）
      h(
        'button',
        {
          type: 'button',
          class: 'app-header__icon-btn app-header__menu-btn',
          'data-action': 'toggle-mobile-nav',
          'aria-expanded': 'false',
          'aria-controls': 'app-mobile-nav',
          'aria-label': '打开主导航菜单',
          title: '菜单',
        },
        h('span', { 'aria-hidden': 'true' }, '☰'),
      ),
      // CR-03 定期购：移动端顶栏补一个入口（TabBar 五项顺序不可变，不动它）
      h(
        'button',
        {
          type: 'button',
          class: cls('app-header__icon-btn', 'app-header__plan-btn', Number(planBadge) > 0 && 'has-badge'),
          'data-action': 'to-plans',
          'aria-label': '定期购',
          title: '定期购 · 定期采购任务',
          onClick: () => onNavigate && onNavigate('#/plans'),
        },
        h('span', { 'aria-hidden': 'true' }, '📅'),
        h('span', { class: 'app-header__plan-badge', 'data-role': 'plan-badge', hidden: Number(planBadge) <= 0 }, String(Number(planBadge) || 0)),
      ),
      // CR-05：移动端给生产经理补一个「商品管理」入口（TabBar 五项顺序不可变，不动它）
      isFactory
        ? h(
            'button',
            {
              type: 'button',
              class: 'app-header__icon-btn',
              'data-action': 'to-products-admin',
              'aria-label': '商品管理',
              title: '商品管理 · 批次与证明',
              onClick: () => onNavigate && onNavigate('#/products-admin'),
            },
            h('span', { 'aria-hidden': 'true' }, '🏷️'),
          )
        : null,
      // QA-02 修复：移动端顶栏补齐「登录 / 头像」入口（CR-01 §三 要求移动端同构）
      user
        ? h(
            'button',
            {
              type: 'button',
              class: 'app-header__avatar-btn app-header__avatar-btn--compact',
              'data-action': 'to-profile',
              'aria-label': MESSAGES.profile.title,
              onClick: () => onNavigate && onNavigate('#/profile'),
            },
            h('span', { class: 'avatar avatar--sm', 'aria-hidden': 'true' }, String(user.nickname || user.phone || '我').slice(0, 1)),
          )
        : h(
            'button',
            {
              type: 'button',
              class: 'btn btn--sm btn--primary',
              'data-action': 'to-login',
              onClick: () => onNavigate && onNavigate('#/login'),
            },
            '登录',
          ),
      // 2026-12-24：购物车固定放在移动端顶栏最右侧（明显靠右，角标保留）
      cartLink('app-header__cart--bar'),
    ),
  );

  const items = navItemsOf(planBadge, isFactory);
  const navLinks = items.map((item) => {
    const active = isNavActive(item, current);
    return h(
      'a',
      {
        class: cls('app-header__link', active && 'is-active', item.name === 'plans' && 'app-header__link--plan'),
        href: item.hash,
        dataset: { nav: item.name, ...(item.match ? { match: item.match.join(',') } : {}) },
        'aria-current': active ? 'page' : null,
        onClick: (event) => go(event, item.hash),
      },
      item.label,
      item.badgeText ? h('span', { class: 'app-header__link-badge', 'data-role': 'plan-badge' }, item.badgeText) : null,
    );
  });

  // 移动端下拉主导航（与桌面主导航同源，当前路由高亮）
  const mobileNav = h(
    'nav',
    { class: 'app-header__mobile-nav', id: 'app-mobile-nav', 'data-role': 'mobile-nav', 'aria-label': '移动端主导航', hidden: true },
    items.map((item) => {
      const active = isNavActive(item, current);
      return h(
        'a',
        {
          class: cls('app-header__mobile-link', active && 'is-active'),
          href: item.hash,
          dataset: { nav: item.name },
          'aria-current': active ? 'page' : null,
          onClick: (event) => go(event, item.hash, () => closeMobileNav()),
        },
        item.label,
        item.badgeText ? h('span', { class: 'app-header__link-badge', 'data-role': 'plan-badge' }, item.badgeText) : null,
      );
    }),
  );

  // 顶栏搜索框与页面内搜索框共用同一套联想与提交逻辑（01b §3.3 / §9.6）
  const searchForm = renderSearch({
    id: 'header-search-input',
    role: 'header-search',
    className: 'app-header__search',
    label: '搜索商品',
  });

  const account = user
    ? h(
        'div',
        { class: 'app-header__account' },
        h(
          'button',
          {
            type: 'button',
            class: 'app-header__avatar-btn',
            'data-action': 'account-menu',
            'aria-haspopup': 'true',
            'aria-expanded': 'false',
          },
          h('span', { class: 'avatar avatar--sm', 'aria-hidden': 'true' }, String(user.nickname || user.phone || '我').slice(0, 1)),
          h('span', { class: 'app-header__nickname' }, user.nickname || '未设置昵称'),
          h('span', { 'aria-hidden': 'true' }, '▾'),
        ),
        h(
          'ul',
          { class: 'app-header__menu', 'data-role': 'account-menu', hidden: true },
          h('li', null, h('a', { href: '#/profile', dataset: { target: 'profile' }, onClick: (e) => { e.preventDefault(); onNavigate && onNavigate('#/profile'); } }, '个人中心')),
          h('li', null, h('a', { href: '#/settings/security', dataset: { target: 'security' }, onClick: (e) => { e.preventDefault(); onNavigate && onNavigate('#/settings/security'); } }, MESSAGES.securityPage.title)),
          h('li', null, h('button', { type: 'button', class: 'text-danger', 'data-action': 'logout', onClick: () => onLogout && onLogout() }, MESSAGES.profile.logout)),
        ),
      )
    : h(
        'div',
        { class: 'app-header__guest' },
        h('button', { type: 'button', class: 'btn btn--sm btn--ghost', 'data-action': 'to-login', onClick: () => onNavigate && onNavigate('#/login') }, '登录'),
        h('button', { type: 'button', class: 'btn btn--sm btn--primary', 'data-action': 'to-register', onClick: () => onNavigate && onNavigate('#/register') }, '注册'),
      );

  const desktopNav = h(
    'div',
    { class: 'app-header__nav' },
    h('a', { class: 'app-header__brand', href: '#/', onClick: (e) => { e.preventDefault(); onNavigate && onNavigate('#/'); } }, '🛍️ ' + APP_NAME),
    h('nav', { class: 'app-header__links', 'aria-label': '主导航' }, navLinks),
    searchForm,
    h(
      'div',
      { class: 'app-header__right' },
      account,
      // 2026-12-24：购物车在桌面主导航最右侧（账号右侧、明显靠右），带角标
      cartLink('app-header__cart--desktop'),
    ),
  );

  return h(
    'header',
    { class: 'app-header', 'data-role': 'app-header', dataset: { current } },
    mobileBar,
    mobileNav,
    desktopNav,
  );
}

function closeMobileNav() {
  if (typeof document === 'undefined') return;
  const headerEl = document.querySelector('[data-role="app-header"]');
  if (!headerEl) return;
  const menu = headerEl.querySelector('[data-role="mobile-nav"]');
  const toggle = headerEl.querySelector('[data-action="toggle-mobile-nav"]');
  if (menu) menu.hidden = true;
  if (toggle) {
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-label', '打开主导航菜单');
  }
}

function syncCartBadge(headerEl, text) {
  const count = String(text === undefined || text === null ? '' : text).trim();
  for (const cart of qsa('[data-role="header-cart"]', headerEl)) {
    const badge = qs('[data-role="cart-badge"]', cart);
    if (badge) {
      badge.textContent = count;
      badge.hidden = !count;
    }
    cart.setAttribute('aria-label', count ? '购物车，' + count + ' 件商品' : '购物车');
  }
}

/** 局部更新：标题、返回箭头、角标、当前项 */
export function update(el, props = {}) {
  if (!el) return el;
  const titleNode = qs('[data-role="page-title"]', el);
  if (titleNode && props.title !== undefined) titleNode.textContent = props.title;
  if (props.showBack !== undefined) {
    const back = qs('[data-action="back"]', el);
    if (back) back.classList.toggle('is-hidden', !props.showBack);
  }
  if (props.cartBadge !== undefined) syncCartBadge(el, props.cartBadge);
  if (props.current !== undefined) {
    el.setAttribute('data-current', props.current);
    for (const link of qsa('.app-header__link, .app-header__mobile-link', el)) {
      const matches = String(link.dataset.match || '')
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
      const active = link.dataset.nav === props.current || matches.indexOf(props.current) >= 0;
      link.classList.toggle('is-active', active);
      if (active) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
  }
  return el;
}

/** 移动端主导航菜单：点击展开/收起，Esc / 点击外部关闭（在 bindAccountMenu 中一并绑定） */
export function bindMobileNav(el) {
  if (!el) return () => {};
  const button = qs('[data-action="toggle-mobile-nav"]', el);
  const menu = qs('[data-role="mobile-nav"]', el);
  if (!button || !menu) return () => {};
  const close = () => {
    menu.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    button.setAttribute('aria-label', '打开主导航菜单');
  };
  const offClick = on(button, 'click', (event) => {
    event.stopPropagation();
    const next = menu.hidden;
    menu.hidden = !next;
    button.setAttribute('aria-expanded', String(next));
    button.setAttribute('aria-label', next ? '收起主导航菜单' : '打开主导航菜单');
  });
  const offDoc = on(document, 'click', (event) => {
    if (menu.hidden) return;
    if (menu.contains(event.target) || button.contains(event.target)) return;
    close();
  });
  const offKey = on(document, 'keydown', (event) => {
    if (event.key === 'Escape' && !menu.hidden) {
      close();
      button.focus();
    }
  });
  return () => {
    offClick();
    offDoc();
    offKey();
  };
}

/** 桌面端头像下拉：点击展开，Esc / 点击外部关闭（同时绑定移动端主导航菜单） */
export function bindAccountMenu(el) {
  if (!el) return () => {};
  const offMobile = bindMobileNav(el);
  const button = qs('[data-action="account-menu"]', el);
  const menu = qs('[data-role="account-menu"]', el);
  if (!button || !menu) return offMobile;
  const close = () => {
    menu.hidden = true;
    button.setAttribute('aria-expanded', 'false');
  };
  const toggle = () => {
    const next = menu.hidden;
    menu.hidden = !next;
    button.setAttribute('aria-expanded', String(next));
  };
  const offClick = on(button, 'click', (event) => {
    event.stopPropagation();
    toggle();
  });
  const offDoc = on(document, 'click', (event) => {
    if (!menu.hidden && !menu.contains(event.target) && event.target !== button) close();
  });
  const offKey = on(document, 'keydown', (event) => {
    if (event.key === 'Escape' && !menu.hidden) {
      close();
      button.focus();
    }
  });
  return () => {
    offMobile();
    offClick();
    offDoc();
    offKey();
  };
}

/**
 * 绑定顶栏搜索框（联想 + 提交，与首页 / 结果页共用 field.js 的实现）
 * @param {HTMLElement} el header.render() 的返回值
 * @param {{ onSubmit?: (keyword:string)=>void, fetchSuggest?: Function }} spec
 * @returns {() => void} 解绑函数
 */
export function bindHeaderSearch(el, spec = {}) {
  if (!el) return () => {};
  const form = qs('[data-role="header-search"]', el);
  if (!form) return () => {};
  return bindSearch(form, {
    onSubmit: (keyword) => {
      if (typeof spec.onSubmit === 'function') spec.onSubmit(keyword);
    },
    fetchSuggest: spec.fetchSuggest,
  });
}

/** 当前路由是否需要显示返回箭头（TabBar 根页面不显示） */
export function shouldShowBack(routeName) {
  return !TABBAR_ROOT_ROUTES.includes(routeName);
}

export function routeTitle(routeName) {
  const route = ROUTE_TABLE.find((item) => item.name === routeName);
  return route ? route.title : APP_NAME;
}

export default { render, update, bindAccountMenu, bindMobileNav, bindHeaderSearch, shouldShowBack, routeTitle };
