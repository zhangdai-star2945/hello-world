/**
 * 定期购 · 领域状态机（纯 ESM；顶层不得访问 window / document / localStorage）
 * 三部分：
 *   1) 用户生命周期状态机（注册 → 首次验证码登录 → 引导完成 → 密码登录 / 找回密码 / 注销）
 *   2) 验证码生命周期状态机（01 §5.1，注册 / 登录 / 找回 / 换绑四场景各自独立）
 *   3) 双休日历与配送承诺纯函数（01 §1.4、§1.2）
 * 所有函数均为纯函数：输入旧状态 + 动作 → 输出新状态与副作用描述，不触碰任何存储。
 */

import {
  CERT_FILE_EXTENSIONS,
  CODE_RULES,
  DELIVERY,
  LISTING_STATUS,
  LISTING_STATUS_LABEL,
  LOCK_RULES,
  MESSAGES,
  ONBOARDING_TOTAL_STEPS,
  ORDER_STATUS,
  ORDER_STATUS_LABEL,
  PROFILE_ITEMS,
  PRODUCT_ADMIN_LIMITS,
  PRODUCT_PARAM_GROUPS,
  WEEKEND_THEMES,
} from './constants.js';
import { BATCH_STATUS } from './production.js';

/* ================================================================== *
 * 一、用户生命周期
 * ================================================================== */

export const USER_STAGES = {
  anonymous: 'anonymous',
  pendingProfile: 'pending-profile',
  active: 'active',
};

/** 创建用户记录（mock-api 落库前的纯数据形态） */
export function createUser(overrides = {}) {
  const now = typeof overrides.now === 'number' ? overrides.now : 0;
  return {
    id: overrides.id || '',
    phone: overrides.phone || '',
    nickname: overrides.nickname || '',
    email: overrides.email || '',
    passwordHash: overrides.passwordHash || '',
    passwordUpdatedAt: overrides.passwordUpdatedAt || 0,
    passwordHint: overrides.passwordHint || null,
    profileCompleted: overrides.profileCompleted === true,
    // CR-04 生产端：账号角色（'shopper' 买家 / 'factory' 生产经理）；老数据无该字段按买家处理
    role: overrides.role === 'factory' ? 'factory' : 'shopper',
    createdAt: overrides.createdAt || now,
    lastLoginAt: overrides.lastLoginAt || 0,
    loginCount: overrides.loginCount || 0,
    passwordFailCount: overrides.passwordFailCount || 0,
    lockedUntil: overrides.lockedUntil || 0,
  };
}

/** 完成判定（01 §5.3）：昵称与密码均已设置即视为可完成引导 */
export function isProfileCompleted(user) {
  if (!user) return false;
  return Boolean(user.nickname) && Boolean(user.passwordHash);
}

/** 资料完善度：4 项（昵称 / 密码 / 邮箱 / 密码提醒） */
export function profileCompleteness(user) {
  const u = user || {};
  const items = PROFILE_ITEMS.map((item) => {
    let done = false;
    if (item.key === 'nickname') done = Boolean(u.nickname);
    else if (item.key === 'password') done = Boolean(u.passwordHash);
    else if (item.key === 'email') done = Boolean(u.email);
    else if (item.key === 'passwordHint') done = Boolean(u.passwordHint && (u.passwordHint.text || u.passwordHint.question));
    return { ...item, done };
  });
  const completed = items.filter((item) => item.done).length;
  const missing = items.filter((item) => !item.done);
  return {
    items,
    completed,
    total: ONBOARDING_TOTAL_STEPS,
    missing,
    isComplete: completed === ONBOARDING_TOTAL_STEPS,
    nextStep: missing.length ? missing[0].step : 'done',
  };
}

/** 引导缺省步骤定位：昵称未填 → 1；密码未设 → 2；邮箱未绑 → 3；提醒未设 → 4；全完成 → 'done' */
export function nextOnboardingStep(user) {
  return profileCompleteness(user).nextStep;
}

export function userStage(user) {
  if (!user || !user.phone) return USER_STAGES.anonymous;
  return isProfileCompleted(user) ? USER_STAGES.active : USER_STAGES.pendingProfile;
}

/** 密码是否处于锁定中（R8：连续 5 次错误锁定 15 分钟） */
export function isLocked(user, now = Date.now()) {
  if (!user || !user.lockedUntil) return false;
  return user.lockedUntil > now;
}

export function lockRemainingMs(user, now = Date.now()) {
  if (!isLocked(user, now)) return 0;
  return user.lockedUntil - now;
}

const SESSION_REASONS = { register: 'register', code: 'code', password: 'password' };

/**
 * 用户状态机：输入旧状态 + 动作 → 输出新状态与副作用描述
 * 动作：
 *   { type:'REGISTER', phone, now }
 *   { type:'LOGIN_BY_CODE', now, remember }
 *   { type:'LOGIN_BY_PASSWORD', now, remember }
 *   { type:'PASSWORD_FAILED', now }
 *   { type:'UPDATE_PROFILE', patch, now }
 *   { type:'COMPLETE_ONBOARDING', now }
 *   { type:'RESET_PASSWORD', passwordHash, now }
 *   { type:'LOGOUT' }
 *   { type:'DELETE_ACCOUNT', now }
 * @returns {{ user: object|null, stage: string, effects: Array<object>, result: {ok:boolean, code:string, message:string} }}
 */
export function reduceUser(user, action = {}) {
  const now = typeof action.now === 'number' ? action.now : 0;
  const current = user ? { ...user } : null;
  const effects = [];
  const done = () => ({ user: current, stage: userStage(current), effects, result: { ok: true, code: '', message: '' } });
  const reject = (code, message) => ({
    user: current,
    stage: userStage(current),
    effects: [],
    result: { ok: false, code, message },
  });

  switch (action.type) {
    case 'REGISTER': {
      const next = createUser({
        id: action.id || 'u-' + String(action.phone || ''),
        phone: action.phone || '',
        nickname: '',
        email: '',
        passwordHash: '',
        profileCompleted: false,
        createdAt: now,
        lastLoginAt: now,
        loginCount: 1,
      });
      effects.push({ type: 'SESSION_CREATE', payload: { userId: next.id, reason: SESSION_REASONS.register, remember: false } });
      effects.push({ type: 'NAVIGATE', payload: { hash: '#/onboarding', replace: true } });
      effects.push({ type: 'TOAST', payload: { type: 'success', message: MESSAGES.onboarding.registerToast } });
      return { user: next, stage: userStage(next), effects, result: { ok: true, code: '', message: '' } };
    }
    case 'LOGIN_BY_CODE':
    case 'LOGIN_BY_PASSWORD': {
      if (!current) return reject('UNAUTHORIZED', MESSAGES.common.loginRequired);
      if (action.type === 'LOGIN_BY_PASSWORD' && isLocked(current, now)) {
        return reject('ACCOUNT_LOCKED', MESSAGES.password.locked);
      }
      current.lastLoginAt = now;
      current.loginCount = (current.loginCount || 0) + 1;
      current.passwordFailCount = 0;
      current.lockedUntil = 0;
      effects.push({
        type: 'SESSION_CREATE',
        payload: {
          userId: current.id,
          reason: action.type === 'LOGIN_BY_CODE' ? SESSION_REASONS.code : SESSION_REASONS.password,
          remember: action.remember !== false,
        },
      });
      const needOnboarding = !isProfileCompleted(current);
      effects.push({
        type: 'NAVIGATE',
        payload: needOnboarding ? { hash: '#/onboarding', replace: true } : { hash: '#/', replace: false },
      });
      return { user: current, stage: userStage(current), effects, result: { ok: true, code: '', message: '' } };
    }
    case 'PASSWORD_FAILED': {
      if (!current) return reject('UNAUTHORIZED', MESSAGES.common.loginRequired);
      current.passwordFailCount = (current.passwordFailCount || 0) + 1;
      if (current.passwordFailCount >= LOCK_RULES.MAX_FAILS) {
        current.lockedUntil = now + LOCK_RULES.LOCK_MS;
        effects.push({ type: 'LOCK_PERSIST', payload: { phone: current.phone, lockedUntil: current.lockedUntil } });
        return { user: current, stage: userStage(current), effects, result: { ok: false, code: 'ACCOUNT_LOCKED', message: MESSAGES.password.locked } };
      }
      const remaining = LOCK_RULES.MAX_FAILS - current.passwordFailCount;
      return {
        user: current,
        stage: userStage(current),
        effects,
        result: {
          ok: false,
          code: 'PASSWORD_WRONG',
          message: MESSAGES.password.wrong.replace('{n}', String(remaining)),
        },
      };
    }
    case 'UPDATE_PROFILE': {
      if (!current) return reject('UNAUTHORIZED', MESSAGES.common.loginRequired);
      const patch = action.patch || {};
      for (const key of ['nickname', 'email', 'passwordHash', 'passwordHint']) {
        if (Object.prototype.hasOwnProperty.call(patch, key)) current[key] = patch[key];
      }
      if (Object.prototype.hasOwnProperty.call(patch, 'passwordHash')) current.passwordUpdatedAt = now;
      current.profileCompleted = isProfileCompleted(current);
      effects.push({ type: 'PROFILE_PERSIST', payload: { userId: current.id } });
      return done();
    }
    case 'COMPLETE_ONBOARDING': {
      if (!current) return reject('UNAUTHORIZED', MESSAGES.common.loginRequired);
      current.profileCompleted = isProfileCompleted(current);
      effects.push({ type: 'PROFILE_PERSIST', payload: { userId: current.id } });
      effects.push({ type: 'NAVIGATE', payload: { hash: action.hash || '#/', replace: true } });
      effects.push({ type: 'TOAST', payload: { type: 'success', message: MESSAGES.onboarding.done } });
      return done();
    }
    case 'RESET_PASSWORD': {
      if (!current) return reject('UNAUTHORIZED', MESSAGES.common.loginRequired);
      if (action.passwordHash && action.passwordHash === current.passwordHash) {
        return reject('PASSWORD_SAME_AS_OLD', MESSAGES.password.sameAsOld);
      }
      current.passwordHash = action.passwordHash || current.passwordHash;
      current.passwordUpdatedAt = now;
      current.passwordFailCount = 0;
      current.lockedUntil = 0;
      effects.push({ type: 'PROFILE_PERSIST', payload: { userId: current.id } });
      effects.push({ type: 'SESSION_KEEP', payload: { userId: current.id } });
      return done();
    }
    case 'LOGOUT': {
      effects.push({ type: 'SESSION_CLEAR', payload: {} });
      effects.push({ type: 'NAVIGATE', payload: { hash: '#/login', replace: true } });
      effects.push({ type: 'TOAST', payload: { type: 'success', message: MESSAGES.profile.logoutDone } });
      return { user: null, stage: USER_STAGES.anonymous, effects, result: { ok: true, code: '', message: '' } };
    }
    case 'DELETE_ACCOUNT': {
      if (!current) return reject('UNAUTHORIZED', MESSAGES.common.loginRequired);
      effects.push({ type: 'USER_REMOVED', payload: { userId: current.id } });
      effects.push({ type: 'CART_CLEAR', payload: { userId: current.id } });
      effects.push({ type: 'ORDERS_CLEAR', payload: { userId: current.id } });
      effects.push({ type: 'SESSION_CLEAR', payload: {} });
      effects.push({ type: 'NAVIGATE', payload: { hash: '#/login', replace: true } });
      effects.push({ type: 'TOAST', payload: { type: 'success', message: MESSAGES.deleteAccount.done } });
      return { user: null, stage: USER_STAGES.anonymous, effects, result: { ok: true, code: '', message: '' } };
    }
    default:
      return reject('UNKNOWN_ACTION', '未知动作：' + String(action.type));
  }
}

/* ================================================================== *
 * 二、验证码生命周期（01 §5.1）
 * ================================================================== */

export const CODE_STATUS = {
  idle: 'idle',
  active: 'active',
  expired: 'expired',
  invalidated: 'invalidated',
  used: 'used',
};

export function createCodeState(overrides = {}) {
  return {
    scene: overrides.scene || '',
    phone: overrides.phone || '',
    code: overrides.code || '',
    status: overrides.status || CODE_STATUS.idle,
    sentAt: overrides.sentAt || 0,
    expiresAt: overrides.expiresAt || 0,
    attempts: overrides.attempts || 0,
    sendCount: overrides.sendCount || 0,
    lastSentAt: overrides.lastSentAt || 0,
    dailyCount: overrides.dailyCount || 0,
    dayKey: overrides.dayKey || '',
  };
}

const dayKeyOf = (now) => {
  const d = new Date(now);
  return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
};

/** 派生状态：active 且已过期 → expired */
export function codeStatus(state, now = 0) {
  if (!state) return CODE_STATUS.idle;
  if (state.status === CODE_STATUS.active && now > state.expiresAt) return CODE_STATUS.expired;
  return state.status;
}

/** 重发剩余毫秒（不足 60s 时为正数） */
export function resendRemainingMs(state, now = 0) {
  if (!state || !state.lastSentAt) return 0;
  const remain = state.lastSentAt + CODE_RULES.RESEND_MS - now;
  return remain > 0 ? remain : 0;
}

/** 剩余秒数（向上取整，用于「操作过于频繁，请 {n}s 后再试」） */
export function resendRemainingSeconds(state, now = 0) {
  return Math.ceil(resendRemainingMs(state, now) / 1000);
}

/** 倒计时按钮文案（01 §5.1 规则 4） */
export function codeButtonText(state, now = 0) {
  const seconds = resendRemainingSeconds(state, now);
  if (seconds > 0) return MESSAGES.code.countdown.replace('{n}', String(seconds));
  if (state && state.sendCount > 0) return MESSAGES.code.resend;
  return MESSAGES.code.getCode;
}

/**
 * 验证码状态机：输入旧状态 + 动作 → 输出新状态与副作用
 * 动作：{ type:'SEND', code, now } / { type:'VERIFY', code, now } / { type:'INVALIDATE' }
 * @returns {{ state: object, result: {ok:boolean, code:string, message:string}, effects: Array<object> }}
 */
export function reduceCode(state, action = {}, now = action.now || 0) {
  const current = createCodeState(state || {});
  const effects = [];
  const dayKey = dayKeyOf(now);

  switch (action.type) {
    case 'SEND': {
      const remain = resendRemainingSeconds(current, now);
      if (remain > 0) {
        return {
          state: current,
          effects,
          result: {
            ok: false,
            code: 'CODE_RATE_LIMITED',
            message: MESSAGES.code.rateLimited.replace('{n}', String(remain)),
          },
        };
      }
      const dailyCount = current.dayKey === dayKey ? current.dailyCount : 0;
      if (dailyCount >= CODE_RULES.DAILY_LIMIT) {
        return {
          state: current,
          effects,
          result: { ok: false, code: 'CODE_DAILY_LIMIT', message: MESSAGES.code.dailyLimit },
        };
      }
      const next = createCodeState({
        ...current,
        code: action.code || '',
        status: CODE_STATUS.active,
        sentAt: now,
        expiresAt: now + CODE_RULES.TTL_MS,
        attempts: 0,
        sendCount: current.sendCount + 1,
        lastSentAt: now,
        dailyCount: dailyCount + 1,
        dayKey,
      });
      effects.push({ type: 'CODE_SENT', payload: { scene: next.scene, phone: next.phone, devCode: next.code, sentAt: next.sentAt, expiresAt: next.expiresAt } });
      return { state: next, effects, result: { ok: true, code: '', message: '' } };
    }
    case 'VERIFY': {
      const status = codeStatus(current, now);
      if (status === CODE_STATUS.idle) {
        return { state: current, effects, result: { ok: false, code: 'CODE_NOT_SENT', message: MESSAGES.code.notSent } };
      }
      if (status === CODE_STATUS.used || status === CODE_STATUS.invalidated) {
        return { state: { ...current, status: CODE_STATUS.invalidated }, effects, result: { ok: false, code: 'CODE_INVALIDATED', message: MESSAGES.code.invalidated } };
      }
      if (status === CODE_STATUS.expired) {
        return { state: { ...current, status: CODE_STATUS.expired }, effects, result: { ok: false, code: 'CODE_EXPIRED', message: MESSAGES.code.expired } };
      }
      const input = String(action.code === null || action.code === undefined ? '' : action.code);
      if (input !== String(current.code)) {
        const attempts = current.attempts + 1;
        if (attempts >= CODE_RULES.MAX_ATTEMPTS) {
          const invalidated = { ...current, attempts, status: CODE_STATUS.invalidated };
          return { state: invalidated, effects, result: { ok: false, code: 'CODE_INVALIDATED', message: MESSAGES.code.invalidated } };
        }
        const nextState = { ...current, attempts };
        return {
          state: nextState,
          effects,
          result: {
            ok: false,
            code: 'CODE_WRONG',
            message: MESSAGES.code.wrong.replace('{n}', String(CODE_RULES.MAX_ATTEMPTS - attempts)),
          },
        };
      }
      const used = { ...current, status: CODE_STATUS.used };
      effects.push({ type: 'CODE_CONSUMED', payload: { scene: used.scene, phone: used.phone } });
      return { state: used, effects, result: { ok: true, code: '', message: '' } };
    }
    case 'INVALIDATE': {
      const next = { ...current, status: CODE_STATUS.invalidated };
      return { state: next, effects, result: { ok: true, code: '', message: '' } };
    }
    default:
      return { state: current, effects, result: { ok: false, code: 'UNKNOWN_ACTION', message: '未知动作：' + String(action.type) } };
  }
}

/* ================================================================== *
 * 三、双休日历与配送承诺（01 §1.2 / §1.4）
 * ================================================================== */

const startOfDay = (ts) => {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

const addDays = (ts, days) => {
  const d = new Date(ts);
  d.setDate(d.getDate() + days);
  return d.getTime();
};

/** 本周六 00:00:00.000（周日调用时返回「昨天」） */
export function thisSaturday(now) {
  const base = startOfDay(now);
  const day = new Date(base).getDay();
  return addDays(base, (6 - day + 7) % 7);
}

export function thisSunday(now) {
  return addDays(thisSaturday(now), 1);
}

/**
 * 当前倒计时目标（01 §1.4）
 * 周一–周五 → 本周六 00:00；周六 → 本周日 00:00；周日 → 下周一 00:00
 */
export function nextCountdownTarget(now) {
  const day = new Date(now).getDay();
  if (day === 6) return addDays(startOfDay(now), 1);
  if (day === 0) return addDays(startOfDay(now), 1);
  return thisSaturday(now);
}

/**
 * 首页欢迎区主题（01 §1.4，唯一文案来源）
 * @returns {{ key:string, title:string, headline:string, targetTs:number }}
 */
export function weekendTheme(now) {
  const day = new Date(now).getDay();
  const targetTs = nextCountdownTarget(now);
  if (day === 6) return { key: 'sat', ...WEEKEND_THEMES.sat, headline: WEEKEND_THEMES.sat.headline, targetTs };
  if (day === 0) return { key: 'sun', ...WEEKEND_THEMES.sun, targetTs };
  if (day === 5) return { key: 'order', ...WEEKEND_THEMES.order, targetTs };
  const daysToWeekend = Math.max(1, Math.round((thisSaturday(now) - startOfDay(now)) / 86400000));
  return {
    key: 'plan',
    ...WEEKEND_THEMES.plan,
    headline: WEEKEND_THEMES.plan.headline.replace('{n}', String(daysToWeekend)),
    targetTs,
  };
}

/** 倒计时格式 HH:MM:SS（小时按实际值，不截断到 24） */
export function formatCountdown(ms) {
  const total = Math.max(0, Math.floor(Number(ms) / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return [hours, minutes, seconds].map((value) => String(value).padStart(2, '0')).join(':');
}

/**
 * 配送承诺文案（01 §1.2）：周一 00:00 至周日 20:00 下单 → 本周末送达；
 * 周日 20:00 之后下单 → 顺延下周六。
 */
export function deliveryPromiseText(now) {
  const d = new Date(now);
  const day = d.getDay();
  const hour = d.getHours();
  if (day === 0 && hour >= DELIVERY.WINDOW_END_HOUR) return '下周六 ' + DELIVERY.SLOT + ' 送达';
  if (day === 6 || day === 0) return '本周日 ' + DELIVERY.SLOT + ' 送达';
  return '本周六 ' + DELIVERY.SLOT + ' 送达';
}

/** 促销是否在生效区间内 */
export function isDealActive(deal, now) {
  if (!deal) return false;
  return now >= deal.startAt && now <= deal.endAt;
}

/** 促销阶段：active（进行中）/ upcoming（未开始）/ ended（已结束） */
export function dealPhase(deal, now) {
  if (!deal) return 'ended';
  if (now < deal.startAt) return 'upcoming';
  if (now > deal.endAt) return 'ended';
  return 'active';
}

/** 订单状态中文标签（未知状态回退「未知状态」） */
export function orderStatusLabel(status) {
  return ORDER_STATUS_LABEL[status] || '未知状态';
}

/** 订单 id：SO + yyyyMMdd（UTC+8）+ 4 位当日序列 */
export function buildOrderId(now, sequence = 1) {
  const d = new Date(now + 8 * 3600 * 1000);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return 'SO' + yyyy + mm + dd + String(sequence).padStart(4, '0');
}

export const ORDER_STATE = ORDER_STATUS;

/* ================================================================== *
 * 四、CR-05 · 批次上架状态机与「商品资料」纯函数
 * 口径来源：docs/15-batch-cert-design.md §三 §四
 * 全部为纯函数（不读存储、不做 IO），api / 页面共用同一份口径。
 * ================================================================== */

/** 安全取整（非有限值归 0，负数归 0） */
const intOf = (value) => {
  const num = Number(value);
  return Number.isFinite(num) ? Math.max(0, Math.trunc(num)) : 0;
};

/** 货号归一：去首尾空白、把全角/多空白收成单个空格 */
export function normalizeLotNo(value) {
  return String(value === null || value === undefined ? '' : value).trim().replace(/\s+/g, ' ');
}

/**
 * 货号校验（只校形状，唯一性由 api 层用同 productId+specId 的其它批次比对）
 * @returns {null | { field:string, message:string, code:string }}
 */
export function validateLotNo(value) {
  const text = normalizeLotNo(value);
  if (!text) return { field: 'lotNo', message: '请填写批次货号', code: 'LOT_REQUIRED' };
  if (text.length > PRODUCT_ADMIN_LIMITS.MAX_LOT_LEN) {
    return { field: 'lotNo', message: '批次货号最多 ' + PRODUCT_ADMIN_LIMITS.MAX_LOT_LEN + ' 个字符', code: 'LOT_REQUIRED' };
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9\-_.\/]*$/.test(text)) {
    return { field: 'lotNo', message: '批次货号只能包含字母、数字与 - _ . /', code: 'LOT_REQUIRED' };
  }
  return null;
}

/**
 * 日期归一：接受毫秒时间戳 / 'YYYY-MM-DD' / ISO 字符串 → 当天 00:00 的毫秒；非法返回 null。
 * 用本地时区的「当天 00:00」，与页面上的 <input type="date"> 口径一致。
 */
export function parseCertDate(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number' && Number.isFinite(value)) {
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return null;
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }
  const text = String(value).trim();
  const matched = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (matched) {
    const d = new Date(Number(matched[1]), Number(matched[2]) - 1, Number(matched[3]), 0, 0, 0, 0);
    if (Number.isNaN(d.getTime())) return null;
    // 反向校验，拦住 2026-02-31 这类非法日期
    if (d.getFullYear() !== Number(matched[1]) || d.getMonth() !== Number(matched[2]) - 1 || d.getDate() !== Number(matched[3])) return null;
    return d.getTime();
  }
  const parsed = Date.parse(text);
  if (Number.isNaN(parsed)) return null;
  const d = new Date(parsed);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** 毫秒 → 'YYYY-MM-DD'（页面与文案用；非法返回 '—'） */
export function formatCertDate(ms) {
  if (!Number.isFinite(Number(ms)) || !ms) return '—';
  const d = new Date(Number(ms));
  if (Number.isNaN(d.getTime())) return '—';
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

/** 文件名归一：只保留 basename，禁止路径分隔符 */
export function normalizeCertFileName(value) {
  const text = String(value === null || value === undefined ? '' : value).trim();
  if (!text) return '';
  const base = text.split(/[\\/]/).pop() || '';
  return base.slice(0, PRODUCT_ADMIN_LIMITS.MAX_FILE_NAME_LEN);
}

/** 附件名是否只含扩展名（拒绝 base64 / data URI / 二进制内容） */
export function certFileNameError(fileName) {
  const text = normalizeCertFileName(fileName);
  if (!text) return { field: 'fileName', message: '请填写证明附件文件名' };
  if (/^data:/i.test(text)) return { field: 'fileName', message: '只保存文件名，不要粘贴文件内容（data URI）' };
  if (/;base64,/i.test(text)) return { field: 'fileName', message: '只保存文件名，不要粘贴 base64 内容' };
  if (text.length > PRODUCT_ADMIN_LIMITS.MAX_FILE_NAME_LEN) {
    return { field: 'fileName', message: '附件文件名最多 ' + PRODUCT_ADMIN_LIMITS.MAX_FILE_NAME_LEN + ' 个字符' };
  }
  const lower = text.toLowerCase();
  if (!CERT_FILE_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
    return { field: 'fileName', message: '附件需为 ' + CERT_FILE_EXTENSIONS.join(' / ') + ' 文件' };
  }
  return null;
}

/**
 * 证明归一：只保留结构化字段 + 文件名（绝不保留任何二进制 / base64）
 * @returns {null | { certNo, issuer, issuedAt, validUntil, conclusion, fileName, uploadedAt }}
 */
export function normalizeCert(input) {
  if (!input || typeof input !== 'object') return null;
  const cert = {
    certNo: String(input.certNo || '').trim().slice(0, PRODUCT_ADMIN_LIMITS.MAX_CERT_NO_LEN),
    issuer: String(input.issuer || '').trim().slice(0, PRODUCT_ADMIN_LIMITS.MAX_ISSUER_LEN),
    issuedAt: parseCertDate(input.issuedAt),
    validUntil: parseCertDate(input.validUntil),
    conclusion: String(input.conclusion || '').trim().slice(0, PRODUCT_ADMIN_LIMITS.MAX_CONCLUSION_LEN),
    fileName: normalizeCertFileName(input.fileName),
    uploadedAt: Number.isFinite(Number(input.uploadedAt)) ? Number(input.uploadedAt) : 0,
  };
  const hasAny = cert.certNo || cert.issuer || cert.issuedAt || cert.validUntil || cert.conclusion || cert.fileName;
  return hasAny ? cert : null;
}

/**
 * 证明完整性：编号 / 发证机构 / 签发日期 / 有效期 / 结论 / 文件名 缺一不可
 * @returns {null | { field:string, message:string }}
 */
export function certCompleteError(cert) {
  if (!cert || typeof cert !== 'object') return { field: 'cert', message: '请先录入合格证明' };
  if (!cert.certNo) return { field: 'certNo', message: '请填写证明编号' };
  if (!cert.issuer) return { field: 'issuer', message: '请填写发证机构' };
  if (!Number.isFinite(Number(cert.issuedAt)) || !cert.issuedAt) return { field: 'issuedAt', message: '请填写签发日期' };
  if (!Number.isFinite(Number(cert.validUntil)) || !cert.validUntil) return { field: 'validUntil', message: '请填写有效期至' };
  if (!cert.conclusion) return { field: 'conclusion', message: '请填写检测结论（如「合格」）' };
  const fileError = certFileNameError(cert.fileName);
  if (fileError) return fileError;
  return null;
}

/** 证明是否在有效期内（validUntil 当天仍有效；缺字段视为无效） */
export function certIsExpired(cert, now = Date.now()) {
  const validUntil = Number(cert && cert.validUntil);
  if (!Number.isFinite(validUntil) || !validUntil) return true;
  const end = new Date(validUntil);
  end.setHours(23, 59, 59, 999);
  return Number(now) > end.getTime();
}

/**
 * 批次上架字段派生（**状态机的唯一口径**）
 *
 * 生产完工入库（status='done'）后：
 *   · sellableQty = 入库良品数（restockedQty，回退 goodQty）—— 派生、不可手改
 *   · 有货号 + 证明齐全 + 未过期 → on-sale；否则 pending-cert
 *   · soldQty ≥ sellableQty（且 sellableQty > 0）→ sold-out
 * 未完工批次：sellableQty = 0，listing = null（还没进入销售环节）。
 *
 * 一次性完工与分批报工结批**都只写 goodQty / restockedQty**，因此两条路径天然共用这一份派生。
 * @param {object} batch
 * @param {number} [now]
 */
export function deriveBatchListing(batch, now = Date.now()) {
  const item = batch || {};
  const soldQty = intOf(item.soldQty);
  if (item.status !== BATCH_STATUS.done) {
    return { sellableQty: 0, soldQty, listing: null, certValid: false, certExpired: false };
  }
  const restocked = Number(item.restockedQty);
  const good = Number(item.goodQty);
  const sellableQty = restocked > 0 ? intOf(restocked) : intOf(good);
  const cert = normalizeCert(item.cert);
  const certValid = Boolean(cert) && !certCompleteError(cert) && !certIsExpired(cert, now);
  const hasLot = Boolean(normalizeLotNo(item.lotNo));
  let listing;
  if (sellableQty > 0 && soldQty >= sellableQty) {
    // 售罄是终态（换批次才恢复）：可售量被卖完就不再上架
    listing = LISTING_STATUS.soldOut;
  } else if (item.listing === LISTING_STATUS.onSale && certValid && hasLot) {
    // 已人工上架、且资料仍有效 → 继续在售；证明过期/资料被清空会回落到 pending-cert
    listing = LISTING_STATUS.onSale;
  } else {
    // 资料齐全也只是「可上架」，仍需 B 端点「上架销售」确认（见 docs/15 §七 实现记录）
    listing = LISTING_STATUS.pendingCert;
  }
  return {
    sellableQty,
    soldQty,
    listing,
    certValid,
    certExpired: Boolean(cert) && certIsExpired(cert, now),
  };
}

/** 把派生字段并回批次（**只补派生字段，不改 lotNo / cert 等人工字段**） */
export function withBatchListing(batch, now = Date.now()) {
  const derived = deriveBatchListing(batch, now);
  return {
    ...batch,
    sellableQty: derived.sellableQty,
    soldQty: derived.soldQty,
    listing: derived.listing,
  };
}

/** 上架状态中文标签（未完工批次显示「待完工」） */
export function listingStatusLabel(status) {
  if (!status) return '待完工';
  return LISTING_STATUS_LABEL[status] || '未知状态';
}

/* ---------------------- CR-05 第二步：买家侧可售判定 ---------------------- */

/** 买家侧销售模式：batch = 有批次可卖；sold-out = 有批次但都卖完/未上架；legacy = 无任何批次记录（老数据） */
export const SALE_MODE = {
  batch: 'batch',
  soldOut: 'sold-out',
  legacy: 'legacy',
};

/** 批次剩余可售量（不会小于 0） */
export function batchRemaining(batch, now = Date.now()) {
  const derived = deriveBatchListing(batch, now);
  return Math.max(0, derived.sellableQty - derived.soldQty);
}

/**
 * 该商品是否有任何批次记录（任意状态）。
 * 用于「老数据兜底」：一条批次都没有的商品退回按库存购买，不得因为无批次就判死。
 */
export function hasBatchRecords(batches, productId) {
  const list = Array.isArray(batches) ? batches : [];
  return list.some((batch) => batch && batch.productId === productId);
}

/**
 * 同一 productId+specId 的「当前在售批次」——**先进先出**：
 * 先按入库时间（completedAt，回退 createdAt）升序，再按 batchId 兜底稳定排序。
 * 只挑 listing='on-sale' 且剩余可售量 > 0 的批次。
 */
export function pickSaleBatch(batches, productId, specId, now = Date.now()) {
  const list = (Array.isArray(batches) ? batches : []).filter((batch) => batch
    && batch.productId === productId
    && (batch.specId || '') === (specId || ''));
  const candidates = list
    .map((batch) => ({ batch, derived: deriveBatchListing(batch, now) }))
    .filter((entry) => entry.derived.listing === LISTING_STATUS.onSale
      && entry.derived.sellableQty - entry.derived.soldQty > 0)
    .sort((a, b) => {
      const ta = Number(a.batch.completedAt || a.batch.createdAt) || 0;
      const tb = Number(b.batch.completedAt || b.batch.createdAt) || 0;
      if (ta !== tb) return ta - tb;
      return String(a.batch.batchId).localeCompare(String(b.batch.batchId));
    });
  if (!candidates.length) return null;
  const picked = candidates[0];
  return {
    batch: picked.batch,
    remaining: Math.max(0, picked.derived.sellableQty - picked.derived.soldQty),
    sellableQty: picked.derived.sellableQty,
    soldQty: picked.derived.soldQty,
  };
}

/**
 * 买家侧可售状态（商详主按钮 / 库存展示 / 下单校验的唯一口径）
 * @param {{productId:string, specId:string, stock:number, batches:Array, now?:number}} input
 * @returns {{mode:'batch'|'sold-out'|'legacy', remaining:number, batch:object|null,
 *            batchCount:number, onSaleCount:number, soldOutBatch?:object|null}}
 */
export function saleStateOf(input = {}) {
  const { productId = '', specId = '', stock = 0, batches = [], now = Date.now() } = input;
  const all = Array.isArray(batches) ? batches : [];
  if (!hasBatchRecords(all, productId)) {
    // 老数据：按库存购买（与 CR-05 之前的行为一致）
    return {
      mode: SALE_MODE.legacy,
      remaining: Math.max(0, Math.trunc(Number(stock) || 0)),
      batch: null,
      // PERSPEC-QTY-01：把可售 / 已售透传给调用方（页面将来要显示「该规格本期剩余」）
      sellableQty: 0,
      soldQty: 0,
      batchCount: 0,
      onSaleCount: 0,
      soldOutBatch: null,
    };
  }
  const sameSpec = all.filter((batch) => batch
    && batch.productId === productId
    && (batch.specId || '') === (specId || ''));
  const picked = pickSaleBatch(all, productId, specId, now);
  if (picked) {
    return {
      mode: SALE_MODE.batch,
      remaining: picked.remaining,
      batch: picked.batch,
      sellableQty: Math.max(0, Math.trunc(Number(picked.sellableQty) || 0)),
      soldQty: Math.max(0, Math.trunc(Number(picked.soldQty) || 0)),
      batchCount: sameSpec.length,
      onSaleCount: sameSpec.filter((batch) => deriveBatchListing(batch, now).listing === LISTING_STATUS.onSale).length,
      soldOutBatch: null,
    };
  }
  // 有批次但没有在售的：取最近一个已售罄批次，用于「本批次已售罄」文案
  const soldOut = sameSpec
    .filter((batch) => deriveBatchListing(batch, now).listing === LISTING_STATUS.soldOut)
    .sort((a, b) => (Number(b.completedAt || b.createdAt) || 0) - (Number(a.completedAt || a.createdAt) || 0))[0] || null;
  const soldOutTotals = sameSpec.reduce((acc, batch) => {
    const derived = deriveBatchListing(batch, now);
    acc.sellableQty += Math.max(0, Math.trunc(derived.sellableQty) || 0);
    acc.soldQty += Math.max(0, Math.trunc(derived.soldQty) || 0);
    return acc;
  }, { sellableQty: 0, soldQty: 0 });
  return {
    mode: SALE_MODE.soldOut,
    remaining: 0,
    batch: null,
    sellableQty: soldOutTotals.sellableQty,
    soldQty: soldOutTotals.soldQty,
    batchCount: sameSpec.length,
    onSaleCount: 0,
    soldOutBatch: soldOut,
  };
}

/** 在售批次的证明摘要（商详「质量与证明」区块直接展示） */
export function batchCertSummary(batch) {
  if (!batch) return null;
  const cert = normalizeCert(batch.cert);
  if (!cert || certCompleteError(cert)) return null;
  return {
    lotNo: normalizeLotNo(batch.lotNo),
    certNo: cert.certNo,
    issuer: cert.issuer,
    validUntil: cert.validUntil,
    conclusion: cert.conclusion,
    fileName: cert.fileName,
    expired: certIsExpired(cert, Date.now()),
  };
}

/**
 * 从同规格批次里按 FIFO 扣减（下单时用）。
 * 返回 { ok:true, allocations:[{batchId, qty}] } 或 { ok:false, available }
 */
export function allocateBatchQty(batches, productId, specId, qty, now = Date.now()) {
  let need = Math.max(0, Math.trunc(Number(qty) || 0));
  const allocations = [];
  const ordered = (Array.isArray(batches) ? batches : [])
    .filter((batch) => batch && batch.productId === productId && (batch.specId || '') === (specId || ''))
    .map((batch) => ({ batch, derived: deriveBatchListing(batch, now) }))
    .filter((entry) => entry.derived.listing === LISTING_STATUS.onSale
      && entry.derived.sellableQty - entry.derived.soldQty > 0)
    .sort((a, b) => {
      const ta = Number(a.batch.completedAt || a.batch.createdAt) || 0;
      const tb = Number(b.batch.completedAt || b.batch.createdAt) || 0;
      if (ta !== tb) return ta - tb;
      return String(a.batch.batchId).localeCompare(String(b.batch.batchId));
    });
  const available = ordered.reduce((sum, entry) => sum + (entry.derived.sellableQty - entry.derived.soldQty), 0);
  if (need > available) return { ok: false, available, allocations: [] };
  for (const entry of ordered) {
    if (need <= 0) break;
    const left = entry.derived.sellableQty - entry.derived.soldQty;
    const take = Math.min(left, need);
    allocations.push({ batchId: entry.batch.batchId, qty: take });
    need -= take;
  }
  return { ok: true, available, allocations };
}

/** 同 productId+specId 下货号是否与他人重复（排除自身批次） */
export function findLotDuplicate(batches, batch, lotNo) {
  const target = normalizeLotNo(lotNo);
  if (!target) return null;
  const list = Array.isArray(batches) ? batches : [];
  const self = batch || {};
  return list.find((item) => item
    && item.batchId !== self.batchId
    && item.productId === self.productId
    && item.specId === self.specId
    && normalizeLotNo(item.lotNo).toLowerCase() === target.toLowerCase()) || null;
}

/* ---------------------- 商品资料（params / standards） ---------------------- */

/** 参数行归一：group / label 必填，value 转字符串；filterable 只保留布尔真值 */
export function normalizeProductParams(params) {
  const list = Array.isArray(params) ? params : [];
  return list
    .map((row) => {
      const item = row && typeof row === 'object' ? row : {};
      return {
        group: String(item.group || '').trim().slice(0, PRODUCT_ADMIN_LIMITS.MAX_GROUP_LEN),
        label: String(item.label || '').trim().slice(0, PRODUCT_ADMIN_LIMITS.MAX_LABEL_LEN),
        value: String(item.value === null || item.value === undefined ? '' : item.value).trim().slice(0, PRODUCT_ADMIN_LIMITS.MAX_VALUE_LEN),
        ...(item.filterable === true ? { filterable: true } : {}),
        ...(item.key ? { key: String(item.key).slice(0, 24) } : {}),
      };
    })
    // 整行为空的行直接丢弃（编辑器里新加的空行不该报错）
    .filter((row) => row.group || row.label || row.value)
    .slice(0, PRODUCT_ADMIN_LIMITS.MAX_PARAMS);
}

/**
 * 参数表校验：组名 / 标签必填；同一分组内标签不得重复
 * @returns {null | { field:string, message:string }}
 */
export function validateProductParams(params) {
  const rows = normalizeProductParams(params);
  if (!rows.length) return { field: 'params', message: '至少要有一条规格参数（组名与标签必填）' };
  const seen = new Set();
  for (const row of rows) {
    if (!row.group) return { field: 'group', message: '参数「' + (row.label || '未命名') + '」缺少分组名' };
    if (!row.label) return { field: 'label', message: '参数「' + (row.value || row.group) + '」缺少标签' };
    const key = row.group + '#' + row.label;
    if (seen.has(key)) return { field: 'label', message: '同一分组内标签重复：' + row.group + ' / ' + row.label };
    seen.add(key);
  }
  return null;
}

/** 标准归一：三个字段都允许为空（空表示未标注），只做长度与去空白 */
export function normalizeProductStandards(standards) {
  const source = standards && typeof standards === 'object' ? standards : {};
  return {
    national: String(source.national || '').trim().slice(0, 60),
    quality: String(source.quality || '').trim().slice(0, 60),
    extra: String(source.extra || '').trim().slice(0, 60),
  };
}

/** 标准是否「未填写国标」（页面据此展示「暂无强制国标」，不算错误） */
export function standardsNationalEmpty(standards) {
  return !normalizeProductStandards(standards).national;
}

/** 参数按分组归并（保持 PRODUCT_PARAM_GROUPS 的顺序，未知分组按出现顺序排后面） */
export function groupProductParams(params) {
  const rows = normalizeProductParams(params);
  const order = PRODUCT_PARAM_GROUPS.slice();
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.group)) groups.set(row.group, []);
    groups.get(row.group).push(row);
  }
  const names = Array.from(groups.keys()).sort((a, b) => {
    const ia = order.indexOf(a);
    const ib = order.indexOf(b);
    if (ia >= 0 && ib >= 0) return ia - ib;
    if (ia >= 0) return -1;
    if (ib >= 0) return 1;
    return a.localeCompare(b);
  });
  return names.map((name) => ({ group: name, rows: groups.get(name) }));
}

