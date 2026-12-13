/**
 * 定期购 · DOM 构建小工具（纯 ESM）
 * 约束：顶层不得访问 window / document；仅在函数体内特性检测。
 * 该模块为 S2 新增（见 docs/02-architecture.md「对上游产物的调整点」），
 * 目的是让页面模块用统一、可读的方式构建 DOM，避免各页重复实现。
 */

function requireDocument() {
  const doc = typeof document !== 'undefined' ? document : globalThis.document;
  if (!doc) throw new Error('当前环境没有 document，无法创建 DOM 节点');
  return doc;
}

/**
 * 创建元素：h('div', { class:'a', dataset:{ role:'x' }, onClick: fn }, '文本', child)
 */
export function h(tag, props = null, ...children) {
  const doc = requireDocument();
  const el = doc.createElement(tag);
  if (props) {
    for (const [key, value] of Object.entries(props)) {
      if (value === null || value === undefined || value === false) continue;
      if (key === 'class' || key === 'className') {
        el.className = Array.isArray(value) ? value.filter(Boolean).join(' ') : String(value);
      } else if (key === 'dataset') {
        for (const [dataKey, dataValue] of Object.entries(value)) {
          if (dataValue === null || dataValue === undefined) continue;
          el.dataset[dataKey] = String(dataValue);
        }
      } else if (key === 'style' && typeof value === 'object') {
        Object.assign(el.style, value);
      } else if (key === 'html') {
        el.innerHTML = String(value);
      } else if (key.startsWith('on') && typeof value === 'function') {
        el.addEventListener(key.slice(2).toLowerCase(), value);
      } else if (key === 'text') {
        el.textContent = String(value);
      } else {
        el.setAttribute(key, value === true ? '' : String(value));
      }
    }
  }
  append(el, children);
  return el;
}

/** 追加子节点，自动忽略 null / undefined / false，把数组拍平 */
export function append(parent, children) {
  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    if (child === null || child === undefined || child === false || child === '') continue;
    if (Array.isArray(child)) {
      append(parent, child);
    } else if (typeof child === 'string' || typeof child === 'number') {
      parent.appendChild(requireDocument().createTextNode(String(child)));
    } else {
      parent.appendChild(child);
    }
  }
  return parent;
}

/** 文档片段：frag(child1, child2, ...) */
export function frag(...children) {
  const doc = requireDocument();
  const fragment = doc.createDocumentFragment();
  append(fragment, children);
  return fragment;
}

export function qs(selector, root) {
  const scope = root || requireDocument();
  return scope.querySelector(selector);
}

export function qsa(selector, root) {
  const scope = root || requireDocument();
  return Array.prototype.slice.call(scope.querySelectorAll(selector));
}

/** 绑定事件并返回解绑函数 */
export function on(target, type, handler, options) {
  target.addEventListener(type, handler, options);
  return () => target.removeEventListener(type, handler, options);
}

/** 事件委托：root 上监听，命中最接近 selector 的元素时回调 */
export function delegate(root, type, selector, handler) {
  return on(root, type, (event) => {
    const matched = event.target && event.target.closest ? event.target.closest(selector) : null;
    if (matched && root.contains(matched)) handler(event, matched);
  });
}

export function clear(el) {
  if (!el) return el;
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

export function setText(el, text) {
  if (el) el.textContent = text === null || text === undefined ? '' : String(text);
  return el;
}

export function toggleClass(el, name, force) {
  if (el) el.classList.toggle(name, Boolean(force));
  return el;
}

/** 类名拼接：cls('a', cond && 'b', ['c']) → 'a b c' */
export function cls(...args) {
  const out = [];
  for (const arg of args) {
    if (!arg) continue;
    if (Array.isArray(arg)) out.push(cls(...arg));
    else out.push(String(arg));
  }
  return out.filter(Boolean).join(' ');
}

/** SVG 图标（内联，零外链）：icons 为 path 的 d 属性 */
export function svgIcon(pathData, options = {}) {
  const { size = 20, className = 'icon', label = '' } = options;
  const doc = requireDocument();
  const ns = 'http://www.w3.org/2000/svg';
  const svg = doc.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('class', className);
  if (label) {
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', label);
  } else {
    svg.setAttribute('aria-hidden', 'true');
  }
  const path = doc.createElementNS(ns, 'path');
  path.setAttribute('d', pathData);
  svg.appendChild(path);
  return svg;
}

/** 焦点定位到容器内第一个可聚焦元素 */
export function focusFirst(root) {
  if (!root) return null;
  const target = root.querySelector(
    'input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
  );
  if (target) target.focus();
  return target;
}
