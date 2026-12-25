/**
 * 渠道中心 · 「成员与邀请」子页
 * 商家侧：待审核申请（通过/拒绝）+ 模拟新申请 + 成员与权限（状态/等级/特殊价/特殊返点/操作员）+ 推荐关系与变更申请审核。
 * 成员侧：推荐关系变更申请（本人/操作员）+ 我直接推荐的成员与有限业绩。
 * UI：次要/高级表单（模拟新申请、改绑推荐人、成员特殊价/返点/操作员授权）用原生 details 渐进披露，DOM 钩子与校验逻辑原样保留。
 */
import { h } from '../core/dom.js';
import { MEMBER_STATUS, REQ_STATUS, badge, btn, empty, field, fmtTime, opt, sectionCard, yuanText } from './channel-ui.js';

export function renderMerchantMembers(d) {
  const frag = h('div', { class: 'channel-tabview channel-merchant', 'data-tabview': 'members' });
  {
      const pending = d.pendingMembers; const eligibleRef = d.activeMembers.filter((m) => m.referralPermission); const levels = d.levels.filter((l) => l.status === 'active');
      frag.appendChild(sectionCard('待审核申请（' + pending.length + '）',
        h('p', { class: 'demand-page__hint' }, '申请 → pending → 商家审核通过（可设权限/等级/推荐人）或拒绝；通过后成员才能按渠道价采购，返点仅在支付成功后生成。'),
        ...(pending.length ? pending.map((m) => h('div', { class: 'channel-row channel-row--pending', 'data-role': 'channel-pending-row', 'data-member': m.id },
          h('div', { class: 'channel-row__main' },
            h('strong', null, m.name), ' ', badge('待审核', 'warning'), h('span', { class: 'channel-muted' }, ' ' + m.id + ' · ' + (m.memberType === 'enterprise' ? '企业成员' : '个人成员') + ' · subject ' + m.subjectId),
            h('div', { class: 'channel-muted' }, '申请权限：' + (m.purchasePermission ? '采购 ' : '') + (m.referralPermission ? '推荐' : '') + (m.pendingReferrerMemberId ? ' · 申请推荐人：' + m.pendingReferrerMemberId : ' · 无推荐人'))),
          h('div', { class: 'channel-row__controls' },
            h('select', { class: 'input input--sm', 'data-role': 'approve-level', 'data-member': m.id }, opt('', '不设等级（默认价）'), ...levels.map((l) => opt(l.id, l.name + '（' + l.id + '）', false))),
            h('select', { class: 'input input--sm', 'data-role': 'approve-referrer', 'data-member': m.id }, opt('', '不绑定推荐人'), ...eligibleRef.map((r) => opt(r.id, r.id + ' · ' + r.name, r.id === m.pendingReferrerMemberId))),
            h('input', { class: 'input input--sm', 'data-role': 'reject-reason', 'data-member': m.id, placeholder: '拒绝原因（拒绝时可选）', maxlength: '80' }),
            btn('通过', 'channel-approve', { 'data-member': m.id }, 'btn btn--sm btn--primary'),
            btn('拒绝', 'channel-reject', { 'data-member': m.id }, 'btn btn--sm btn--ghost text-danger')))) : empty('暂无待审核申请。可在下方模拟新申请。')),
        h('details', { class: 'channel-subcard channel-disclosure', 'data-role': 'channel-apply-details' }, h('summary', { class: 'channel-edit-summary' }, '模拟新申请（applyMember）'),
          h('div', { class: 'channel-form-grid' },
            field('主体类型', h('select', { class: 'input', 'data-role': 'apply-subjectType' }, opt('user', '个人 user'), opt('enterprise', '企业 enterprise'))),
            field('主体 ID（subjectId）', h('input', { class: 'input', 'data-role': 'apply-subjectId', placeholder: '例如 u-grace', maxlength: '40' })),
            field('申请人名称', h('input', { class: 'input', 'data-role': 'apply-name', placeholder: '例如 Grace（新成员）', maxlength: '60' })),
            field('成员类型', h('select', { class: 'input', 'data-role': 'apply-memberType' }, opt('personal', '个人 personal'), opt('enterprise', '企业 enterprise'))),
            field('推荐人（可选）', h('select', { class: 'input', 'data-role': 'apply-referrer' }, opt('', '不指定推荐人'), ...eligibleRef.map((r) => opt(r.id, r.id + ' · ' + r.name)))),
            h('div', { class: 'channel-check-row' }, h('label', { class: 'ent-check' }, h('input', { type: 'checkbox', 'data-role': 'apply-purchase', checked: 'checked' }), h('span', null, '申请采购权限')), h('label', { class: 'ent-check' }, h('input', { type: 'checkbox', 'data-role': 'apply-referral' }), h('span', null, '申请推荐权限')))),
          h('div', { class: 'demand-form__actions' }, btn('提交成员申请', 'channel-apply', {}, 'btn btn--sm btn--primary')))));
  }
  {
      const products = d.catalog;
      frag.appendChild(sectionCard('成员与权限（' + d.members.length + '）',
        h('p', { class: 'demand-page__hint' }, '审核通过后的成员可按权限采购/推荐；暂停/终止/恢复保留全部历史；等级/个人特殊价/特殊返点、企业操作员授权撤销均写审计。'),
        ...d.members.map((m) => h('div', { class: 'channel-row channel-row--member', 'data-role': 'channel-member-row', 'data-member': m.id, 'data-status': m.status },
          h('div', { class: 'channel-row__main' },
            h('strong', null, m.name), ' ', badge(MEMBER_STATUS[m.status] || m.status, m.status === 'active' ? 'success' : (m.status === 'pending' ? 'warning' : 'muted')), h('span', { class: 'channel-muted' }, ' ' + m.id + ' · ' + m.memberType + ' · subject ' + m.subjectId + ' · 等级 ' + (m.levelId || '无') + ' · 推荐人 ' + (m.referrerMemberId || '无') + (m.specialRebateRateBp !== null && m.specialRebateRateBp !== undefined ? ' · 特殊返点 ' + m.specialRebateRateBp + 'bp' : '') + ' · 采购 ' + (m.purchasePermission ? '开' : '关') + ' / 推荐 ' + (m.referralPermission ? '开' : '关'))),
          h('div', { class: 'channel-row__controls' },
            (m.status === 'active' || m.status === 'paused') ? btn(m.status === 'paused' ? '恢复' : '暂停', 'channel-member-status', { 'data-member': m.id, 'data-status': m.status === 'paused' ? 'active' : 'paused' }) : null,
            (m.status === 'active' || m.status === 'paused') ? btn('终止', 'channel-member-status', { 'data-member': m.id, 'data-status': 'terminated' }, 'btn btn--sm btn--ghost text-danger') : null,
            m.status !== 'pending' ? h('select', { class: 'input input--sm', 'data-role': 'member-level-select', 'data-member': m.id }, opt('', '不设等级'), ...d.levels.map((l) => opt(l.id, l.name + (l.status === 'disabled' ? '（停用）' : ''), l.id === m.levelId))) : null,
            m.status !== 'pending' ? btn('设置等级', 'channel-assign-level', { 'data-member': m.id }) : null,
            m.status !== 'pending' ? btn('切换采购权限', 'channel-toggle-perm', { 'data-member': m.id, 'data-perm': 'purchase' }) : null,
            m.status !== 'pending' ? btn('切换推荐权限', 'channel-toggle-perm', { 'data-member': m.id, 'data-perm': 'referral' }) : null),
          ((m.status !== 'pending' && m.status !== 'terminated') || (m.memberType === 'enterprise' || m.subjectType === 'enterprise')) ? h('details', { class: 'channel-member-more', 'data-role': 'channel-member-more', 'data-member': m.id },
            h('summary', { class: 'channel-edit-summary' }, '更多设置（特殊价 / 特殊返点' + ((m.memberType === 'enterprise' || m.subjectType === 'enterprise') ? ' / 操作员' : '') + '）'),
            (m.status !== 'pending' && m.status !== 'terminated') ? h('div', { class: 'channel-row__controls channel-row__controls--wrap', 'data-member': m.id },
            h('select', { class: 'input input--sm', 'data-role': 'special-price-product', 'data-member': m.id }, ...products.map((p) => opt(p.productId, p.name))),
            h('input', { class: 'input input--sm', 'data-role': 'special-price-yuan', 'data-member': m.id, placeholder: '个人特殊价（元）', inputmode: 'decimal' }),
            btn('设个人特殊价', 'channel-set-special-price', { 'data-member': m.id }),
            btn('清除特殊价', 'channel-set-special-price', { 'data-member': m.id, 'data-clear': '1' }),
            h('input', { class: 'input input--sm', 'data-role': 'special-rebate-bp', 'data-member': m.id, placeholder: '个人特殊返点（bp）', inputmode: 'numeric' }),
            btn('设特殊返点', 'channel-set-special-rebate', { 'data-member': m.id }),
            btn('清除特殊返点', 'channel-set-special-rebate', { 'data-member': m.id, 'data-clear': '1' })) : null,
          (m.memberType === 'enterprise' || m.subjectType === 'enterprise') ? h('div', { class: 'channel-operators', 'data-member': m.id },
            h('span', { class: 'channel-muted' }, '企业操作员：'),
            ...((d.operators.filter((o) => o.memberId === m.id)).length ? d.operators.filter((o) => o.memberId === m.id).map((o) => h('span', { class: 'channel-op' }, o.operatorUserId + ' [' + o.permissionScope.join('+') + '] ' + (o.status === 'active' ? '有效' : '已撤销') + ' ', o.status === 'active' ? btn('撤销', 'channel-revoke-operator', { 'data-operator': o.id }, 'btn btn--sm btn--ghost text-danger') : null)) : [h('span', { class: 'channel-muted' }, '暂无')]),
            h('span', { class: 'channel-op-add' }, h('input', { class: 'input input--sm', 'data-role': 'grant-operator-user', 'data-member': m.id, placeholder: '操作员用户ID 如 u-op4' }),
              h('label', { class: 'ent-check' }, h('input', { type: 'checkbox', 'data-role': 'grant-operator-scope', 'data-member': m.id, value: 'purchase', checked: 'checked' }), '采购'),
              h('label', { class: 'ent-check' }, h('input', { type: 'checkbox', 'data-role': 'grant-operator-scope', 'data-member': m.id, value: 'referral' }), '推荐'),
              btn('授权操作员', 'channel-grant-operator', { 'data-member': m.id }, 'btn btn--sm btn--primary'))) : null) : null,
          h('div', { class: 'channel-row__meta' }, '创建 ' + fmtTime(m.createdAt) + ' · 更新 ' + fmtTime(m.updatedAt) + (m.statusReason ? ' · 原因：' + m.statusReason : ''))))));
  }
  {
      const eligibleRef = d.activeMembers.filter((m) => m.referralPermission);
      frag.appendChild(sectionCard('推荐关系（' + d.referrals.length + '）· 一级直荐',
        h('p', { class: 'demand-page__hint' }, '同一被推荐人在同一商家最多 1 个 active 推荐人；解除/改绑只影响未来新订单（旧订单快照不变），不删除历史，不影响被推荐人成员/采购权限。推荐人必须 active 且开通推荐权限。'),
        ...(d.referrals.length ? d.referrals.map((r) => h('div', { class: 'channel-row', 'data-role': 'channel-referral-row', 'data-referral': r.id, 'data-status': r.status },
          h('div', { class: 'channel-row__main' }, h('strong', null, r.referrerMemberId + ' → ' + r.referredMemberId), ' ', badge(r.status === 'active' ? '有效' : '已解除', r.status === 'active' ? 'success' : 'muted'), h('span', { class: 'channel-muted' }, ' ' + r.id + ' · 绑定 ' + fmtTime(r.boundAt) + ' · 生效起 ' + fmtTime(r.effectiveFrom) + ' · 终止 ' + (r.effectiveTo ? fmtTime(r.effectiveTo) : '—') + (r.terminationReason ? ' · 原因：' + r.terminationReason : '') + ' · 历史 ' + ((r.history || []).length) + ' 条')),
          r.status === 'active' ? h('div', { class: 'channel-row__controls' }, h('input', { class: 'input input--sm', 'data-role': 'referral-reason', 'data-referral': r.id, placeholder: '解除原因（必填）', maxlength: '60' }), btn('解除推荐', 'channel-terminate-referral', { 'data-referral': r.id }, 'btn btn--sm btn--ghost text-danger')) : null)) : empty('暂无推荐关系。')),
        h('details', { class: 'channel-subcard channel-disclosure', 'data-role': 'channel-rebind-details' }, h('summary', { class: 'channel-edit-summary' }, '绑定 / 改绑推荐人（同一被推荐人仅 1 个 active；改绑自动终止旧关系）'),
          h('div', { class: 'channel-form-grid' },
            field('被推荐成员', h('select', { class: 'input', 'data-role': 'rebind-referred' }, ...d.members.filter((m) => m.status !== 'pending').map((m) => opt(m.id, m.id + ' · ' + m.name)))),
            field('新推荐人（须 active + 推荐权限）', h('select', { class: 'input', 'data-role': 'rebind-referrer' }, opt('', '请选择推荐人'), ...eligibleRef.map((m) => opt(m.id, m.id + ' · ' + m.name)))),
            field('原因', h('input', { class: 'input', 'data-role': 'rebind-reason', placeholder: '改绑/绑定原因', maxlength: '80' }))),
          h('div', { class: 'demand-form__actions' }, btn('绑定 / 改绑推荐', 'channel-rebind-referral', {}, 'btn btn--sm btn--primary')))));
      const pendingReq = d.referralRequests.filter((q) => q.status === 'pending');
      frag.appendChild(sectionCard('推荐变更申请（待审核 ' + pendingReq.length + ' / 共 ' + d.referralRequests.length + '）· 成员本人/授权操作员提交 → 商家审核',
        h('p', { class: 'demand-page__hint' }, '审核通过即改绑推荐人：终止旧关系并新建 active 关系，只影响未来新订单；旧订单、旧返点快照与历史关系全部保留。拒绝保留审核人/时间/原因，审计可查 referralChange.request / approve / reject。'),
        ...(d.referralRequests.length ? d.referralRequests.slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).map((q) => {
          const reqMember = d.members.find((m) => m.id === q.memberId);
          return h('div', { class: 'channel-row channel-row--request', 'data-role': 'channel-referral-request', 'data-request': q.id, 'data-status': q.status },
            h('div', { class: 'channel-row__main' },
              h('strong', null, q.id + ' · ' + q.memberId + (reqMember ? '（' + reqMember.name + '）' : '') + ' 申请改由 ' + q.requestedReferrerMemberId + ' 推荐'), ' ',
              badge(REQ_STATUS[q.status] || q.status, q.status === 'approved' ? 'success' : (q.status === 'pending' ? 'warning' : 'muted')),
              h('div', { class: 'channel-muted' }, '当前推荐人 ' + (q.currentReferrerMemberId || '无') + ' → 新推荐人 ' + q.requestedReferrerMemberId + ' · 申请原因：' + q.reason + ' · 提交 ' + fmtTime(q.createdAt) + ' · 提交人 ' + q.createdBy + (q.operatorUserId ? '（操作员）' : '')),
              q.reviewedBy ? h('div', { class: 'channel-muted' }, '审核人 ' + q.reviewedBy + ' · ' + fmtTime(q.reviewedAt) + ' · 审核原因：' + (q.reviewReason || '—') + (q.referralId ? ' · 新推荐关系 ' + q.referralId : '') + (q.previousReferralId ? ' · 原推荐关系 ' + q.previousReferralId : '')) : null),
            q.status === 'pending' ? h('div', { class: 'channel-row__controls' },
              h('input', { class: 'input input--sm', 'data-role': 'request-review-reason', 'data-request': q.id, placeholder: '审核原因（选填；拒绝留痕）', maxlength: '200' }),
              btn('通过并改绑', 'channel-review-request', { 'data-request': q.id, 'data-approve': '1' }, 'btn btn--sm btn--primary'),
              btn('拒绝', 'channel-review-request', { 'data-request': q.id, 'data-approve': '0' }, 'btn btn--sm btn--ghost text-danger')) : null);
        }) : [empty('暂无推荐变更申请。成员可在「成员中心 → 推荐关系与变更申请」提交。')])));
  }
  return frag;
}

export function renderMemberMembers(d) {
  const frag = h('div', { class: 'channel-tabview channel-member', 'data-tabview': 'members' });
    const candidates = d.referralCandidates || [];
    frag.appendChild(sectionCard('推荐关系与变更申请（当前推荐人：' + (d.currentReferrerMemberId || '无') + '）',
      h('p', { class: 'demand-page__hint' }, '按商家规则（allowReferralChangeRequest=' + String(d.referralChangeRequestEnabled) + '）成员本人或授权操作员可申请变更直接推荐人；新推荐人须同商家 active 且开通推荐权限；须经商家审核通过后生效，只影响未来新订单，历史订单/返点/推荐关系保留。'),
      d.referralChangeAllowed ? h('div', { class: 'channel-form-grid', 'data-role': 'channel-referral-change-form' },
        field('新推荐人', h('select', { class: 'input', 'data-role': 'member-change-referrer' }, opt('', candidates.length ? '请选择新推荐人' : '暂无可选推荐人', true), ...candidates.map((c) => opt(c.memberId, c.memberId + ' · ' + c.name)))),
        field('申请原因（必填 1–200 字）', h('input', { class: 'input', 'data-role': 'member-change-reason', placeholder: '例如 工作调动，申请改由新推荐人对接', maxlength: '200' }))) : empty(d.referralChangeRequestEnabled ? (d.identity.channelEnabled ? '当前成员状态不是 active，暂不可申请变更推荐人。' : '商家渠道已停用，暂不受理新的推荐变更申请。') : '商家已关闭「允许成员申请变更推荐人」，请联系商家直接处理。'),
      d.referralChangeAllowed ? h('div', { class: 'demand-form__actions' }, btn('提交推荐变更申请', 'channel-request-referral-change', {}, 'btn btn--sm btn--primary')) : null,
      d.referralRequests.length ? h('div', { class: 'channel-table-wrap' }, h('table', { class: 'channel-table', 'data-role': 'channel-my-referral-requests' }, h('thead', null, h('tr', null, ...['申请ID', '状态', '原推荐人', '申请改由', '申请原因', '提交时间', '审核人', '审核时间', '审核原因'].map((x) => h('th', null, x)))), h('tbody', null, ...d.referralRequests.map((q) => h('tr', { 'data-role': 'channel-my-request-row', 'data-request': q.id, 'data-status': q.status }, h('td', null, q.id), h('td', null, REQ_STATUS[q.status] || q.status), h('td', null, q.currentReferrerMemberId || '无'), h('td', null, q.requestedReferrerMemberId), h('td', null, q.reason), h('td', null, fmtTime(q.createdAt)), h('td', null, q.reviewedBy || '—'), h('td', null, q.reviewedAt ? fmtTime(q.reviewedAt) : '—'), h('td', null, q.reviewReason || '—')))))) : empty('暂无推荐变更申请记录。')));
    frag.appendChild(sectionCard('我直接推荐的成员（' + d.directReferrals.length + '）与有限业绩',
      h('p', { class: 'demand-page__hint' }, '仅直接推荐（一级），不返回间接成员；业绩仅汇总订单数/GMV/不含税采购额，不返回被推荐人的订单明细、地址、电话。'),
      d.directReferrals.length ? h('div', { class: 'channel-direct-grid' }, ...d.directReferrals.map((r) => { const p = d.referralPerformance.byReferredMember.find((x) => x.referredMemberId === r.referredMemberId) || { orderCount: 0, gmvCents: 0, excludedPurchaseCents: 0 }; return h('div', { class: 'channel-direct-card', 'data-role': 'channel-direct-referral', 'data-referred': r.referredMemberId }, h('strong', null, r.referredName + '（' + r.referredMemberId + '）'), ' ', badge(r.status === 'active' ? '直接推荐·有效' : '直接推荐·已解除', r.status === 'active' ? 'success' : 'muted'), h('div', { class: 'channel-muted' }, '绑定 ' + fmtTime(r.boundAt) + (r.effectiveTo ? ' · 终止 ' + fmtTime(r.effectiveTo) : '') + (r.terminationReason ? ' · 原因：' + r.terminationReason : '')), h('div', { class: 'channel-muted' }, '订单数 ' + p.orderCount + ' · GMV ' + yuanText(p.gmvCents) + ' 元 · 不含税采购额 ' + yuanText(p.excludedPurchaseCents) + ' 元')); })) : empty('暂无直接推荐成员。'),
      h('div', { class: 'channel-summary-row', 'data-role': 'channel-performance-summary' }, h('span', null, '直接推荐 ' + d.referralPerformance.referredMemberCount + ' 人（有效 ' + d.referralPerformance.activeReferredCount + '）'), h('span', null, '订单数 ' + d.referralPerformance.orderCount), h('span', null, 'GMV ' + yuanText(d.referralPerformance.gmvCents) + ' 元'), h('span', null, '不含税采购额 ' + yuanText(d.referralPerformance.excludedPurchaseCents) + ' 元'))));
  return frag;
}
