/**
 * 组件 · 顶部导航壳（移动端标题栏 + 桌面端顶部导航，互斥由 responsive.css 控制）
 * 契约：render(props) -> HTMLElement；update(el, props) 局部更新
 */

import { APP_NAME, ROUTE_TABLE, TABBAR_ROOT_ROUTES, MESSAGES } from '../core/constants.js';
import { h, qs, qsa, on, cls } from '../core/dom.js';
import { renderSearch, bindSearch } from './field.js';

/**
 * @param {{
 *   title?: string, current?: string, showBack?: boolean,
 *   user?: { nickname?: string, phone?: string }|null,
 *   cartBadge?: string,
 *   onBack?: Function, onNavigate?: (hash:string)=>void, onLogout?: Function, onSearch?: (keyword:string)=>void
 * }} props
 */
export function render(props = {}) {
  const {
    title = APP_NAME,
    current = 'home',
    showBack = false,
    user = null,
    planBadge = 0,
    isFactory = false,
    onBack,
    onNavigate,
    onLogout,
    onSearch,
  } = props;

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
    ),
  );

  const navLinks = [
    { name: 'home', hash: '#/', label: '首页' },
    { name: 'category', hash: '#/category', label: '分类' },
    { name: 'orders', hash: '#/orders', label: '我的订单' },
    // CR-03 定期购：桌面端主导航新增入口（当前页高亮 + 待确认采购单角标）
    { name: 'plans', hash: '#/plans', label: '定期购', badge: 'plan' },
    // CR-04 生产端 / CR-05 商品管理：仅生产经理可见，两者相邻
    ...(isFactory
      ? [
          { name: 'factory', hash: '#/factory', label: '生产端' },
          { name: 'productsAdmin', hash: '#/products-admin', label: '商品管理' },
        ]
      : []),
  ].map((item) =>
    h(
      'a',
      {
        class: cls('app-header__link', current === item.name && 'is-active', item.name === 'plans' && 'app-header__link--plan'),
        href: item.hash,
        dataset: { nav: item.name },
        'aria-current': current === item.name ? 'page' : null,
        onClick: (event) => {
          if (typeof onNavigate === 'function') {
            event.preventDefault();
            onNavigate(item.hash);
          }
        },
      },
      item.label,
      item.badge === 'plan' && Number(planBadge) > 0
        ? h('span', { class: 'app-header__link-badge', 'data-role': 'plan-badge' }, String(Number(planBadge)))
        : null,
    ),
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
    account,
  );

  return h(
    'header',
    { class: 'app-header', 'data-role': 'app-header', dataset: { current } },
    mobileBar,
    desktopNav,
  );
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
  if (props.current !== undefined) {
    el.setAttribute('data-current', props.current);
    for (const link of qsa('.app-header__link', el)) {
      const active = link.dataset.nav === props.current;
      link.classList.toggle('is-active', active);
      if (active) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
  }
  return el;
}

/** 桌面端头像下拉：点击展开，Esc / 点击外部关闭 */
export function bindAccountMenu(el) {
  if (!el) return () => {};
  const button = qs('[data-action="account-menu"]', el);
  const menu = qs('[data-role="account-menu"]', el);
  if (!button || !menu) return () => {};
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

export default { render, update, bindAccountMenu, bindHeaderSearch, shouldShowBack, routeTitle };
