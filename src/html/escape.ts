// Every interpolated string is escaped; only Html fragments built by `html` pass through. Shared by every page
// flake-warden renders, so no page builds markup from data any other way.

const RAW = Symbol('html');
export interface Html {
  readonly [RAW]: string;
}
export type Part = Html | string | number | null | undefined | false | readonly Part[];

export function html(strings: TemplateStringsArray, ...parts: Part[]): Html {
  let out = strings[0];
  parts.forEach((part, i) => {
    out += render(part) + strings[i + 1];
  });
  return { [RAW]: out };
}

export function htmlText(fragment: Html): string {
  return fragment[RAW];
}

function render(part: Part): string {
  if (part === null || part === undefined || part === false) return '';
  if (Array.isArray(part)) return part.map(render).join('');
  if (typeof part === 'object') return (part as Html)[RAW];
  return escapeHtml(String(part));
}

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
// A test name read from JUnit can carry control characters, which HTML cannot show and treats as parse errors.
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ESCAPES[c]).replace(CONTROL, '\uFFFD');
}

/** A link from data is followed only to https or to a relative path; anything else, such as javascript:, stays text. */
export function safeHref(url: string): string | null {
  if (/^https:\/\//i.test(url)) return url;
  return /^[\w.~-]+(\/[\w.~%-]+)*$/.test(url) ? url : null;
}

/** Stricter than safeHref, for pages about one GitHub repository: https to github.com itself, or relative. */
export function githubHref(url: string): string | null {
  const href = safeHref(url);
  if (href === null || !/^https:/i.test(href)) return href;
  try {
    const parsed = new URL(href);
    return parsed.hostname === 'github.com' && !parsed.username && !parsed.password && !parsed.port ? href : null;
  } catch {
    return null;
  }
}

export interface Link {
  label: string;
  href: string | null;
}

export function link(l: Link): Html {
  return l.href ? html`<a href="${l.href}">${l.label}</a>` : html`<span>${l.label}</span>`;
}
