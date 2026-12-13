/**
 * 组件 · 闲置图片网格（C 端发布闲置用，也可复用到任何"本地存图"的场景）
 * ------------------------------------------------------------------
 * 能力：
 *   · 「＋」方块添加，1–5 张，缩略图网格
 *   · 读取 → canvas 压缩（最长边 ≤1200px / JPEG q0.72，>150KB 降到 0.5 重压）→ dataURL
 *   · 两道配额闸门：单张 >150KB 拒绝该张；合计 >2MB 直接停止追加并提示
 *   · 点击缩略图放大预览；每张右上角 × 删除；角标显示压缩后大小
 *
 * 事件仍由页面根统一委托（本项目约定）：本组件只暴露 openPicker / addFiles / remove / preview，
 * 不自己绑 click（避免"两个地方都在绑事件"）。
 */

import { MESSAGES } from '../core/constants.js';
import { h, qs, clear } from '../core/dom.js';
import modal from './modal.js';
import toast from './toast.js';
import { IDLE_LIMITS, formatBytes, totalImageBytes } from '../core/idle-listing.js';
import { compressImageFile } from '../core/image-compress.js';

const T = MESSAGES.idle;

/** 一张缩略图（点击放大 / 右上角删除 / 底部显示压缩后大小） */
function thumbNode(image, index) {
  return h(
    'div',
    { class: 'idle-thumb', dataset: { index: String(index) } },
    h(
      'button',
      {
        type: 'button',
        class: 'idle-thumb__img',
        'data-action': 'preview-image',
        dataset: { index: String(index) },
        'aria-label': T.imagePreview,
      },
      h('img', { src: image.dataURL, alt: '商品图片 ' + (index + 1), loading: 'lazy' }),
    ),
    h(
      'button',
      {
        type: 'button',
        class: 'idle-thumb__remove',
        'data-action': 'remove-image',
        dataset: { index: String(index) },
        'aria-label': T.imageRemove,
      },
      '×',
    ),
    h('span', { class: 'idle-thumb__size', 'aria-hidden': 'true' }, formatBytes(image.bytes)),
  );
}

/** 「＋」添加方块 */
function addTileNode() {
  return h(
    'button',
    { type: 'button', class: 'idle-add', 'data-action': 'add-image', 'aria-label': T.imageAdd },
    h('span', { class: 'idle-add__plus', 'aria-hidden': 'true' }, '＋'),
    h('span', { class: 'idle-add__text' }, '添加图片'),
  );
}

/** 图片区块骨架（含隐藏的 file input，放在网格外，重绘网格不会丢） */
export function renderImageSection() {
  return h(
    'section',
    { class: 'card idle-card', 'data-role': 'idle-images-section', 'aria-label': T.imagesTitle },
    h(
      'div',
      { class: 'section__head' },
      h('h2', { class: 'section__title' }, T.imagesTitle),
      h('span', { class: 'idle-count', 'data-role': 'image-count' }, T.imageCount.replace('{n}', '0').replace('{max}', String(IDLE_LIMITS.IMAGES_MAX))),
    ),
    // 必须在页面上明说：没有后端，图片只在本浏览器
    h('p', { class: 'idle-quota-note', 'data-role': 'image-note' }, T.imagesHint),
    h('div', { class: 'idle-thumbs', 'data-role': 'image-grid' }),
    h('input', {
      type: 'file',
      accept: 'image/*',
      multiple: true,
      hidden: true,
      'data-role': 'image-input',
      'aria-label': T.imageAdd,
    }),
    h('p', { class: 'idle-hint', 'data-role': 'image-size-hint' }, T.imageSizeHint),
  );
}

/**
 * 创建图片网格控制器
 * @param {HTMLElement} root 页面根（在其中查找 data-role 节点）
 * @param {{ onChange?: (images:string[]) => void }} [options]
 */
export function createImageGrid(root, options = {}) {
  const state = { images: [] };
  const onChange = typeof options.onChange === 'function' ? options.onChange : () => {};
  let disposed = false;

  const pick = (role) => qs('[data-role="' + role + '"]', root);
  const inputEl = () => pick('image-input');

  const countText = () =>
    T.imageCount.replace('{n}', String(state.images.length)).replace('{max}', String(IDLE_LIMITS.IMAGES_MAX));

  const paint = () => {
    const grid = pick('image-grid');
    if (!grid) return;
    clear(grid);
    state.images.forEach((image, index) => grid.appendChild(thumbNode(image, index)));
    if (state.images.length < IDLE_LIMITS.IMAGES_MAX) grid.appendChild(addTileNode());
    const count = pick('image-count');
    if (count) count.textContent = countText();
    onChange(state.images.map((image) => image.dataURL));
  };

  /** 打开系统选图（超过上限直接提示，不打开） */
  const openPicker = () => {
    if (state.images.length >= IDLE_LIMITS.IMAGES_MAX) {
      toast.error(T.imageFull);
      return false;
    }
    const input = inputEl();
    if (!input) return false;
    input.click();
    return true;
  };

  /** 逐张压缩入列：单张超限只拒绝该张；合计超 2MB 立即停止 */
  const addFiles = async (fileList) => {
    const files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return state.images.length;
    const room = IDLE_LIMITS.IMAGES_MAX - state.images.length;
    if (room <= 0) {
      toast.error(T.imageFull);
      return state.images.length;
    }
    if (files.length > room) {
      toast.show('最多 ' + IDLE_LIMITS.IMAGES_MAX + ' 张，已忽略多出的 ' + (files.length - room) + ' 张', { type: 'info' });
    }
    for (const file of files.slice(0, room)) {
      if (disposed) return state.images.length;
      const result = await compressImageFile(file);
      if (!result.ok) {
        // 压缩到 q0.5 仍 >150KB：拒绝该张（其余张照常入列）
        toast.error(result.error || T.imageRejected);
        continue;
      }
      const used = totalImageBytes(state.images.map((image) => image.dataURL));
      if (used + result.bytes > IDLE_LIMITS.IMAGE_TOTAL_MAX_BYTES) {
        toast.error(T.imageQuota);
        break;
      }
      state.images.push({ dataURL: result.dataURL, bytes: result.bytes, width: result.width, height: result.height });
      paint();
    }
    paint();
    return state.images.length;
  };

  const remove = (index) => {
    if (!Number.isInteger(index) || index < 0 || index >= state.images.length) return state.images.length;
    state.images.splice(index, 1);
    paint();
    return state.images.length;
  };

  const preview = (index) => {
    const image = state.images[index];
    if (!image) return null;
    return modal.open({
      title: T.imagePreview,
      hideCancel: true,
      confirmText: MESSAGES.common.ok,
      content: h(
        'div',
        { class: 'idle-preview' },
        h('img', { class: 'idle-preview__img', src: image.dataURL, alt: T.imagePreview }),
        h(
          'p',
          { class: 'idle-preview__meta' },
          String(index + 1) + ' / ' + String(state.images.length)
            + ' · ' + String(image.width) + '×' + String(image.height)
            + ' · ' + formatBytes(image.bytes),
        ),
      ),
    });
  };

  return {
    /** 当前图片 dataURL 列表（提交用） */
    images: () => state.images.map((image) => image.dataURL),
    /** 当前图片明细（探针用） */
    details: () => state.images.map((image) => ({ bytes: image.bytes, width: image.width, height: image.height })),
    paint,
    openPicker,
    addFiles,
    remove,
    preview,
    dispose: () => {
      disposed = true;
    },
  };
}

export default { renderImageSection, createImageGrid };
