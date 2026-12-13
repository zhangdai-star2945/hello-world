/**
 * 组件 · 数据备份（导出 / 导入）
 * 文件：src/js/components/data-backup-card.js
 *
 * 定位：C 路线（纯前端）的数据搬迁入口，挂在「账号安全」页（#/settings/security）。
 * 契约：`render()` → HTMLElement；`mount(el)` → cleanup。
 * 钩子：data-role="data-backup" / "data-backup-status" / "data-import-file"；
 *       data-action="data-export" / "data-import"；确认框内 data-role="import-summary"。
 *
 * 分工：下载 / 选文件 / 刷新页面这些**浏览器专属动作**都留在这里；
 *       打包、校验、合并口径全部在 core/data-port.js（纯函数），存储读写在 api/data-port-api.js。
 */

import { MESSAGES } from '../core/constants.js';
import { h, on, qs } from '../core/dom.js';
import dataPortApi from '../api/data-port-api.js';
import modal from './modal.js';
import toast from './toast.js';

/** 时间戳 → `YYYY-MM-DD HH:mm`（本地时区） */
function formatTime(ms) {
  const value = Math.trunc(Number(ms) || 0);
  if (!value) return '';
  const date = new Date(value);
  const pad = (item) => String(item).padStart(2, '0');
  return (
    date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes())
  );
}

/** 文本 → 浏览器下载（Blob + <a download>，仅 UI 层可用） */
function downloadText(filename, text) {
  const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 读文件文本（File.text() 优先，老浏览器退回 FileReader） */
function readFileText(file) {
  if (file && typeof file.text === 'function') return file.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result === null || reader.result === undefined ? '' : reader.result));
    reader.onerror = () => reject(reader.error || new Error('read failed'));
    reader.readAsText(file, 'utf-8');
  });
}

export function render() {
  return h(
    'section',
    { class: 'card', 'data-role': 'data-backup' },
    h('h2', { class: 'section__title' }, MESSAGES.dataPort.title),
    h('p', { class: 'field__help' }, MESSAGES.dataPort.desc),
    h(
      'div',
      { class: 'data-backup__actions' },
      h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'data-export' }, MESSAGES.dataPort.export),
      h('button', { type: 'button', class: 'btn btn--sm btn--secondary', 'data-action': 'data-import' }, MESSAGES.dataPort.import),
    ),
    h('p', { class: 'data-backup__status', 'data-role': 'data-backup-status', 'aria-live': 'polite' }, MESSAGES.dataPort.neverExported),
    h('input', { type: 'file', accept: '.json,application/json', 'data-role': 'data-import-file', hidden: true, tabindex: '-1' }),
  );
}

export function mount(el) {
  if (!el) return () => {};
  const offs = [];
  const fileInput = qs('[data-role="data-import-file"]', el);
  const statusNode = qs('[data-role="data-backup-status"]', el);
  let busy = false;

  const setBusy = (value) => {
    busy = value === true;
    Array.prototype.forEach.call(el.querySelectorAll('button'), (button) => {
      button.disabled = busy;
    });
  };

  const paintStatus = async () => {
    const result = await dataPortApi.getPortMeta();
    if (!result.ok || !statusNode) return;
    const lastExportAt = result.data.lastExportAt;
    statusNode.textContent = lastExportAt
      ? MESSAGES.dataPort.lastExport.replace('{time}', formatTime(lastExportAt))
      : MESSAGES.dataPort.neverExported;
  };

  const doExport = async () => {
    setBusy(true);
    try {
      const result = await dataPortApi.exportBundle();
      if (!result.ok) {
        toast.error(result.error.message || MESSAGES.dataPort.exportFailed);
        return;
      }
      const counts = result.data.counts || {};
      const total = Object.keys(counts).reduce((sum, key) => sum + (Number(counts[key]) || 0), 0);
      downloadText(result.data.filename, result.data.text);
      if (total > 0) toast.success(MESSAGES.dataPort.exported.replace('{n}', String(total)));
      else toast.info(MESSAGES.dataPort.exportEmpty);
      await paintStatus();
    } finally {
      setBusy(false);
    }
  };

  const doImport = async (file) => {
    if (!file) {
      toast.error(MESSAGES.dataPort.chooseFile);
      return;
    }
    setBusy(true);
    try {
      let text = '';
      try {
        text = await readFileText(file);
      } catch (error) {
        toast.error(MESSAGES.dataPort.readFailed);
        return;
      }
      const preview = await dataPortApi.previewImport(text);
      if (!preview.ok) {
        // 具体原因由 core 给出：JSON 语法 / 版本过高 / 结构不正确 / 文件过大
        toast.error(preview.error.message || MESSAGES.dataPort.importFailed);
        return;
      }
      const stats = preview.data.stats || { added: 0, skipped: 0, rejected: 0 };
      const confirmed = await modal.confirm({
        title: MESSAGES.dataPort.importTitle,
        confirmText: MESSAGES.dataPort.import,
        cancelText: MESSAGES.common.cancel,
        content: h(
          'div',
          { class: 'form' },
          h(
            'p',
            { 'data-role': 'import-summary' },
            MESSAGES.dataPort.importSummary.replace('{added}', String(stats.added)).replace('{skipped}', String(stats.skipped)),
          ),
          stats.rejected > 0
            ? h('p', { class: 'field__help', 'data-role': 'import-rejected' }, MESSAGES.dataPort.importRejected.replace('{n}', String(stats.rejected)))
            : null,
          preview.data.userMismatch
            ? h('p', { class: 'field__help', 'data-role': 'import-mismatch' }, MESSAGES.dataPort.importMismatch.replace('{userId}', preview.data.bundleUserId || '—'))
            : null,
          h('p', { class: 'field__help' }, MESSAGES.dataPort.importNote),
        ),
      });
      if (!confirmed) return;
      const applied = await dataPortApi.commitImport(text);
      if (!applied.ok) {
        toast.error(applied.error.message || MESSAGES.dataPort.importFailed);
        return;
      }
      const added = Number(applied.data.stats.added) || 0;
      const skipped = Number(applied.data.stats.skipped) || 0;
      if (!added) {
        toast.info(MESSAGES.dataPort.importNothing);
        return;
      }
      toast.success(
        MESSAGES.dataPort.importDone.replace('{added}', String(added)).replace('{skipped}', String(skipped)) +
          ' · ' +
          MESSAGES.dataPort.importReload,
      );
      // 让页面用新数据重新初始化（会话与本地缓存都是内存态）
      setTimeout(() => {
        if (typeof location !== 'undefined' && typeof location.reload === 'function') location.reload();
      }, 900);
    } finally {
      setBusy(false);
    }
  };

  offs.push(
    on(el, 'click', (event) => {
      const target = event.target && event.target.closest ? event.target.closest('[data-action]') : null;
      if (!target || busy) return;
      const action = target.getAttribute('data-action');
      if (action === 'data-export') void doExport();
      else if (action === 'data-import' && fileInput) fileInput.click();
    }),
  );
  if (fileInput) {
    offs.push(
      on(fileInput, 'change', () => {
        const file = fileInput.files && fileInput.files[0];
        fileInput.value = '';
        if (file) void doImport(file);
      }),
    );
  }
  void paintStatus();

  return () => {
    for (const off of offs) if (typeof off === 'function') off();
  };
}

export default { render, mount };
