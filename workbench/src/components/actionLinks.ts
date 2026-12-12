export interface ActionLinkMatch {
  isAction: boolean;
  kind: 'pr' | 'cta';
  /** Cleaned display label when an explicit prefix (e.g. `按钮:`) or bare URL should be prettified; null means render original children. */
  overrideLabel: string | null;
  /** Tooltip text for the rendered anchor. */
  tooltip: string;
}

const EXPLICIT_TITLE_RE = /^(?:cta|btn|button|action|按钮|操作)(?::[a-z0-9_-]+)?$/i;
const EXPLICIT_PREFIX_RE = /^(?:(?:按钮|操作|cta|btn)\s*[:：]\s*)/i;
const POINTER_EMOJI_RE = /^(?:👉|🔘|🚀)\s*/u;

// High-confidence external PR / MR / Compare / Approval URLs (excluding API endpoints)
const PR_URL_RE = /\/(?:-\/)?(?:pulls?(?:\/\d+)?|merge_requests?(?:\/\d+)?|compare\/[^\s?#]+)/i;
const ACTION_URL_RE = /\/(?:approv(?:e|al)s?|confirm|authorize|oauth|deployments?|releases\/new)(?:[/?#]|$)/i;

// Action-oriented link text on external HTTP(S) links
const ACTION_LABEL_RE =
  /(?:(?:点击|点此|前往|打开|去|立即|马上|一键).{0,10}(?:创建|合并|合入|审批|审核|确认|验收|发布|部署|处理|登录|授权|跳转|查看\s*PR|打开))|(?:(?:创建|合并|合入|审批|审核|确认|提交)\s*(?:PR|MR|合并请求|发布|上线|工单))|(?:^|\s)(?:PR\s*#\d+|MR\s*!\d+)(?:\s|$)/i;

const STATIC_ASSET_RE = /\.(?:png|jpe?g|gif|webp|svg|ico|css|js|mjs|map|woff2?|ttf|mp3|wav|mp4|pdf|zip)(?:[?#]|$)/i;

function isHttpUrl(href: string): boolean {
  return /^https?:\/\//i.test(href);
}

function isExcludedAutoUrl(href: string): boolean {
  if (!isHttpUrl(href)) return true;
  try {
    const u = new URL(href);
    const host = u.hostname.toLowerCase();
    if (host.startsWith('api.')) return true;
    if (host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0') return true;
    if (/^\/api(?:\/|$)/i.test(u.pathname)) return true;
    if (STATIC_ASSET_RE.test(u.pathname)) return true;
  } catch {
    return true;
  }
  return false;
}

function formatBareActionUrlLabel(href: string): string {
  try {
    const u = new URL(href);
    const prMatch = u.pathname.match(/\/(?:-\/)?(?:pulls?|merge_requests?)\/(\d+)/i);
    if (prMatch) {
      return `打开 PR #${prMatch[1]}`;
    }
    if (/\/(?:-\/)?pulls?\/?$/i.test(u.pathname) || /\/(?:-\/)?merge_requests?\/?$/i.test(u.pathname)) {
      return '打开 PR 列表';
    }
    if (/\/(?:-\/)?compare\//i.test(u.pathname)) {
      return '创建 PR（分支对比）';
    }
  } catch {
    // fall through
  }
  return '打开操作链接';
}

/**
 * Determine whether a Markdown link should be rendered as a highlighted action button.
 *
 * Rules:
 * - Never triggers inside `<details>` (`inDetails === true`), for `file://` / non-HTTP(S) links, or for HTML report links.
 * - Explicit CTA trigger (100% deterministic):
 *   1. Markdown title: `[文案](https://... "cta")` / `"btn"` / `"action"` / `"按钮"` / `"操作"`
 *   2. Label prefix: `[按钮：文案](https://...)` / `[操作：文案](https://...)` / `[CTA: 文案](https://...)` / `[👉 文案](https://...)`
 * - Smart auto-detection (external non-API HTTP(S) URLs):
 *   1. PR / MR / Compare / Approval URLs (e.g. CNB `/-/pulls/5420`, `/-/compare/...`, GitHub `/pull/123`)
 *   2. Concise action-intent link text (e.g. `点此创建 PR`, `前往线上验收`, `PR #5420`)
 */
export function classifyActionLink(params: {
  href?: string;
  title?: string;
  text: string;
  inDetails?: boolean;
  isReportLink?: boolean;
}): ActionLinkMatch {
  const href = String(params.href ?? '').trim();
  const title = String(params.title ?? '').trim();
  const text = String(params.text ?? '').trim();

  if (params.inDetails || !href || !isHttpUrl(href)) {
    return { isAction: false, kind: 'cta', overrideLabel: null, tooltip: title || href };
  }

  const isBareUrl = !text || text === href || text.replace(/\/$/, '') === href.replace(/\/$/, '');
  const isPrUrl = PR_URL_RE.test(href);

  // 1. Explicit Markdown title trigger: [label](url "cta")
  if (title && EXPLICIT_TITLE_RE.test(title)) {
    const cleaned = text.replace(EXPLICIT_PREFIX_RE, '').trim();
    const overrideLabel = isBareUrl
      ? formatBareActionUrlLabel(href)
      : cleaned && cleaned !== text
        ? cleaned
        : null;
    return {
      isAction: true,
      kind: isPrUrl ? 'pr' : 'cta',
      overrideLabel,
      tooltip: `在新标签页打开：${href}`,
    };
  }

  // 2. Explicit label prefix trigger: [按钮：xxx](url) / [CTA: xxx](url) / [👉 xxx](url)
  if (EXPLICIT_PREFIX_RE.test(text)) {
    const cleaned = text.replace(EXPLICIT_PREFIX_RE, '').trim();
    return {
      isAction: true,
      kind: isPrUrl ? 'pr' : 'cta',
      overrideLabel: cleaned || formatBareActionUrlLabel(href),
      tooltip: title || `在新标签页打开：${href}`,
    };
  }

  if (POINTER_EMOJI_RE.test(text) && text.length <= 48) {
    return {
      isAction: true,
      kind: isPrUrl ? 'pr' : 'cta',
      overrideLabel: null,
      tooltip: title || `在新标签页打开：${href}`,
    };
  }

  // Report links already render dedicated preview cards; skip auto-detection
  if (params.isReportLink) {
    return { isAction: false, kind: 'cta', overrideLabel: null, tooltip: title || href };
  }

  // 3. Smart auto-detection (external non-API URLs only)
  if (isExcludedAutoUrl(href)) {
    return { isAction: false, kind: 'cta', overrideLabel: null, tooltip: title || href };
  }

  if (isPrUrl) {
    return {
      isAction: true,
      kind: 'pr',
      overrideLabel: isBareUrl ? formatBareActionUrlLabel(href) : null,
      tooltip: title || `在新标签页打开：${href}`,
    };
  }

  if (ACTION_URL_RE.test(href)) {
    return {
      isAction: true,
      kind: 'cta',
      overrideLabel: isBareUrl ? formatBareActionUrlLabel(href) : null,
      tooltip: title || `在新标签页打开：${href}`,
    };
  }

  if (!isBareUrl && text.length <= 42 && ACTION_LABEL_RE.test(text)) {
    return {
      isAction: true,
      kind: 'cta',
      overrideLabel: null,
      tooltip: title || `在新标签页打开：${href}`,
    };
  }

  return { isAction: false, kind: 'cta', overrideLabel: null, tooltip: title || href };
}
