/**
 * 组件 · 企业上架本地图片上传（发布/编辑商品、产品计划上架共用）
 * ------------------------------------------------------------------
 * 与「发布闲置」的 idle-image-grid 同一交互思路，但按企业上架规则独立配置：
 *   · 最多 6 张，JPG/PNG/WEBP；canvas 压缩为 JPEG（最长边 ≤1200，q0.72，超限降 q0.5），单张 ≤500KB，合计 ≤3MB；
 *   · 「＋添加图片」多选 → 逐张压缩入列；缩略图点击放大预览、右上角 × 删除；第一张作为封面；
 *   · 失败/超限/非图片：内联红色错误（role=alert）+ toast；不阻塞其余合法图片；
 *   · 图片仅存 dataURL 于本机（草稿/商品/计划上架记录），不上传云端。
 *
 * 用法：
 *   const host = h('div', { class: 'listing-images-host' }, listingImageUpload.render({ name: 'product' }));
 *   const ctrl = listingImageUpload.mount(host.firstChild, { initial: ['data:image/jpeg;base64,...'] });
 *   ctrl.images(); ctrl.addFiles(fileList); ctrl.remove(0); ctrl.preview(0); ctrl.dispose();
 */

import { h, qs, clear } from '../core/dom.js';
import modal from './modal.js';
import toast from './toast.js';
import { formatBytes } from '../core/idle-listing.js';
import { compressImageFile } from '../core/image-compress.js';
import {
  LISTING_MEDIA_LIMITS,
  evaluateCompressedImage,
  imageDataUrlError,
  planImageIntake,
} from '../core/listing-media.js';

const L = LISTING_MEDIA_LIMITS;

/** 上传区骨架（不含事件；事件由 mount 绑定） */
export function render(options = {}) {
  const name = String(options.name || 'listing');
  return h(
    'div',
    {
      class: 'listing-images',
      'data-role': 'listing-image-upload',
      'data-upload': name,
      dataset: { max: String(L.MAX_IMAGES), count: '0' },
    },
    h(
      'div',
      { class: 'listing-images__bar' },
      h('span', { class: 'listing-images__count', 'data-role': 'listing-image-count' }, '已选 0 / ' + L.MAX_IMAGES + ' 张'),
      h('span', { class: 'listing-images__tip' }, '第一张作为封面/缩略图 · 图片仅保存在本浏览器'),
    ),
    h('div', { class: 'listing-images__grid', 'data-role': 'listing-image-grid' }),
    h('input', {
      type: 'file',
      accept: L.ACCEPT_ATTR,
      multiple: true,
      hidden: true,
      'data-role': 'listing-image-input',
      'aria-label': '添加商品图片（最多 ' + L.MAX_IMAGES + ' 张）',
    }),
    h(
      'p',
      { class: 'listing-images__hint', 'data-role': 'listing-image-hint' },
      '最多 ' + L.MAX_IMAGES + ' 张，支持 JPG / PNG / WEBP；自动压缩为 JPEG，单张 ≤' + formatBytes(L.MAX_IMAGE_BYTES)
        + '、合计 ≤' + formatBytes(L.MAX_TOTAL_BYTES) + '；图片只存本机、不上传云端；本地存储配额不足时会提示并拒绝保存。',
    ),
    h('p', { class: 'listing-images__error', 'data-role': 'listing-image-error', role: 'alert', hidden: true }),
  );
}

function thumbNode(image, index, total) {
  const meta = [image.width && image.height ? image.width + '×' + image.height : '', formatBytes(image.bytes)].filter(Boolean).join(' · ');
  return h(
    'div',
    { class: 'listing-thumb' + (index === 0 ? ' listing-thumb--cover' : ''), dataset: { index: String(index) }, 'data-role': 'listing-thumb' },
    h(
      'button',
      {
        type: 'button',
        class: 'listing-thumb__img',
        'data-action': 'listing-image-preview',
        dataset: { index: String(index) },
        'aria-label': '查看第 ' + (index + 1) + ' 张商品图片大图',
      },
      h('img', { src: image.dataURL, alt: '商品图片 ' + (index + 1) + ' / ' + total, loading: 'lazy' }),
    ),
    index === 0 ? h('span', { class: 'listing-thumb__cover', 'data-role': 'listing-cover-badge' }, '封面') : null,
    h(
      'button',
      {
        type: 'button',
        class: 'listing-thumb__remove',
        'data-action': 'listing-image-remove',
        dataset: { index: String(index) },
        'aria-label': '删除第 ' + (index + 1) + ' 张商品图片',
      },
      '×',
    ),
    h('span', { class: 'listing-thumb__size', 'aria-hidden': 'true' }, meta || formatBytes(image.bytes)),
  );
}

function addTileNode() {
  return h(
    'button',
    { type: 'button', class: 'listing-add', 'data-action': 'listing-image-add', 'aria-label': '添加商品图片' },
    h('span', { class: 'listing-add__plus', 'aria-hidden': 'true' }, '＋'),
    h('span', { class: 'listing-add__text' }, '添加图片'),
  );
}

/**
 * 绑定到 render() 生成的根节点。
 * @param {HTMLElement} host
 * @param {{ initial?:string[], onChange?:(images:string[])=>void }} [options]
 */
export function mount(host, options = {}) {
  if (!host) return null;
  const max = L.MAX_IMAGES;
  const onChange = typeof options.onChange === 'function' ? options.onChange : () => {};
  const images = [];
  const pick = (role) => qs('[data-role="' + role + '"]', host);
  const grid = pick('listing-image-grid');
  const input = pick('listing-image-input');
  const countEl = pick('listing-image-count');
  const errorEl = pick('listing-image-error');
  let disposed = false;
  let busy = false;

  const setError = (message) => {
    if (!errorEl) return;
    const text = String(message || '');
    errorEl.hidden = !text;
    errorEl.textContent = text;
  };

  const totalBytes = () => images.reduce((sum, item) => sum + item.bytes, 0);

  const paint = () => {
    if (!grid) return;
    clear(grid);
    images.forEach((image, index) => grid.appendChild(thumbNode(image, index, images.length)));
    if (images.length < max) grid.appendChild(addTileNode());
    if (countEl) countEl.textContent = '已选 ' + images.length + ' / ' + max + ' 张 · 合计 ' + formatBytes(totalBytes());
    host.dataset.count = String(images.length);
    onChange(images.map((item) => item.dataURL));
  };

  const fromDataUrl = (dataURL) => {
    if (imageDataUrlError(dataURL) !== '') return null;
    const comma = String(dataURL).indexOf(',');
    const bytes = Math.max(0, Math.floor(((String(dataURL).length - comma - 1) * 3) / 4) - (String(dataURL).endsWith('==') ? 2 : String(dataURL).endsWith('=') ? 1 : 0));
    return { dataURL: String(dataURL), bytes, width: 0, height: 0 };
  };

  const setImages = (list) => {
    if (disposed) return images.length;
    images.length = 0;
    const errors = [];
    for (const item of Array.isArray(list) ? list : []) {
      if (images.length >= max) { errors.push('最多上传 ' + max + ' 张图片，多出的已忽略'); break; }
      const entry = fromDataUrl(item);
      if (entry) images.push(entry);
      else errors.push('已忽略无效图片：只支持不超过 ' + formatBytes(L.MAX_IMAGE_BYTES) + ' 的 JPG/PNG/WEBP');
    }
    setError(errors.join('；'));
    paint();
    return images.length;
  };

  const addFiles = async (fileList) => {
    if (disposed || busy) return images.length;
    const files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return images.length;
    busy = true;
    setError('');
    const plan = planImageIntake({ currentCount: images.length, files, maxImages: max });
    const errors = [];
    for (const entry of plan.rejected) errors.push(entry.reason);
    if (plan.overflow > 0) errors.push('最多上传 ' + max + ' 张，已忽略多出的 ' + plan.overflow + ' 张');
    try {
      for (const file of plan.accepted) {
        if (disposed) break;
        let result = null;
        try {
          result = await compressImageFile(file, {
            maxEdge: L.MAX_EDGE,
            quality: L.QUALITY,
            fallbackQuality: L.FALLBACK_QUALITY,
            maxBytes: L.MAX_IMAGE_BYTES,
          });
        } catch (error) {
          result = { ok: false, error: '图片压缩失败，请换一张' };
        }
        const verdict = evaluateCompressedImage(result, {
          existingBytes: totalBytes(),
          maxBytes: L.MAX_IMAGE_BYTES,
          totalMaxBytes: L.MAX_TOTAL_BYTES,
        });
        if (!verdict.accept) { errors.push((file && file.name ? file.name + '：' : '') + verdict.error); continue; }
        images.push({ dataURL: result.dataURL, bytes: verdict.bytes, width: Number(result.width) || 0, height: Number(result.height) || 0 });
        paint();
      }
    } finally {
      busy = false;
    }
    if (disposed) return images.length;
    paint();
    if (errors.length) {
      const message = errors.join('；');
      setError(message);
      toast.error(message);
    }
    return images.length;
  };

  const remove = (index) => {
    if (disposed) return images.length;
    if (!Number.isInteger(index) || index < 0 || index >= images.length) return images.length;
    images.splice(index, 1);
    setError('');
    paint();
    return images.length;
  };

  const preview = (index) => {
    const image = images[index];
    if (!image) return null;
    return modal.open({
      title: '商品图片预览',
      hideCancel: true,
      confirmText: '关闭',
      content: h(
        'div',
        { class: 'listing-preview', 'data-role': 'listing-image-preview-modal' },
        h('img', { class: 'listing-preview__img', src: image.dataURL, alt: '商品图片 ' + (index + 1) + ' 大图预览' }),
        h(
          'p',
          { class: 'listing-preview__meta' },
          String(index + 1) + ' / ' + String(images.length)
            + (image.width && image.height ? ' · ' + image.width + '×' + image.height : '')
            + ' · ' + formatBytes(image.bytes) + ' · 仅保存在本机',
        ),
      ),
    });
  };

  const clearAll = () => {
    if (disposed) return;
    images.length = 0;
    setError('');
    paint();
  };

  const openPicker = () => {
    if (images.length >= max) {
      const message = '最多上传 ' + max + ' 张图片，请先删除部分图片';
      setError(message);
      toast.error(message);
      return false;
    }
    if (input) input.click();
    return true;
  };

  const onClick = (event) => {
    const btn = event.target && event.target.closest ? event.target.closest('[data-action]') : null;
    if (!btn || !host.contains(btn)) return;
    const action = btn.dataset.action;
    if (action === 'listing-image-add') { event.preventDefault(); openPicker(); }
    else if (action === 'listing-image-remove') { event.preventDefault(); remove(Number(btn.dataset.index)); }
    else if (action === 'listing-image-preview') { event.preventDefault(); preview(Number(btn.dataset.index)); }
  };
  const onChangeInput = (event) => {
    if (event.target !== input) return;
    const files = Array.prototype.slice.call(input.files || []);
    try { input.value = ''; } catch (error) { /* 忽略 */ }
    void addFiles(files);
  };
  host.addEventListener('click', onClick);
  host.addEventListener('change', onChangeInput);

  const controller = {
    images: () => images.map((item) => item.dataURL),
    details: () => images.map((item) => ({ bytes: item.bytes, width: item.width, height: item.height })),
    totalBytes,
    count: () => images.length,
    addFiles,
    remove,
    preview,
    openPicker,
    setImages,
    clear: clearAll,
    setError,
    paint,
    dispose: () => { disposed = true; host.removeEventListener('click', onClick); host.removeEventListener('change', onChangeInput); },
  };
  // 便于 CUA / 探针读取实时状态（非持久化、不参与业务逻辑）
  host.__listingImageUpload = controller;
  if (Array.isArray(options.initial) && options.initial.length) setImages(options.initial);
  else paint();
  return controller;
}

/** 读取某个上传宿主当前图片（页面委托时用） */
export function imagesOf(hostOrRoot) {
  if (!hostOrRoot) return [];
  const hosts = hostOrRoot.matches && hostOrRoot.matches('[data-role="listing-image-upload"]') ? [hostOrRoot] : Array.from(hostOrRoot.querySelectorAll('[data-role="listing-image-upload"]'));
  const out = [];
  for (const host of hosts) {
    const ctrl = host.__listingImageUpload;
    if (ctrl && typeof ctrl.images === 'function') out.push(...ctrl.images());
  }
  return out;
}

export default { render, mount, imagesOf };
