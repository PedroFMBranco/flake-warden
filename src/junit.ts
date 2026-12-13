import type { Failure, Outcome } from './observation.ts';

export interface JUnitCase {
  file: string;
  name: string;
  outcome: Outcome;
  durationMs: number;
  failure?: Failure;
}

const STACK_LINES = 5;

function decode(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function attributes(tag: string): Record<string, string> {
  return Object.fromEntries([...tag.matchAll(/(\w+)="([^"]*)"/g)].map(([, k, v]) => [k, decode(v)]));
}

function parseFailure(body: string): Failure | undefined {
  const match = body.match(/<(failure|error)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/);
  if (!match) return undefined;
  const lines = decode(match[3] ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  const frames = lines.filter((l) => l.startsWith('❯') || l.startsWith('at '));
  return {
    message: attributes(match[2]).message ?? lines[0] ?? '',
    stack: (frames.length > 0 ? frames : lines).slice(0, STACK_LINES),
  };
}

// Vitest's JUnit output is flat and regular, so a regex pass is enough here.
export function parseJUnit(xml: string): JUnitCase[] {
  return [...xml.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)].map(([, tag, body = '']) => {
    const attrs = attributes(tag);
    const failure = parseFailure(body);
    return {
      file: attrs.classname,
      name: attrs.name,
      outcome: failure ? 'failed' : /<skipped\b/.test(body) ? 'skipped' : 'passed',
      durationMs: Number(attrs.time) * 1000,
      failure,
    };
  });
}
