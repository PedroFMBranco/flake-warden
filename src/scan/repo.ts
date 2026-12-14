declare const parsed: unique symbol;

/** A GitHub owner/repo pair that is safe to put in an API path and in a cache folder name. Only parseRepo makes one. */
export interface RepoRef {
  owner: string;
  name: string;
  full: string;
  readonly [parsed]: true;
}

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const NAME = /^[A-Za-z0-9._-]{1,100}$/;

/** Accepts owner/repo or a github.com URL of the repository, with or without a trailing path or .git. */
export function parseRepo(input: string): RepoRef {
  const text = input.trim();
  let parts: string[];
  if (/^[^/:]+\/[^/:]+$/.test(text)) {
    parts = text.split('/');
  } else {
    let url: URL;
    try {
      url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`);
    } catch {
      throw new Error(`not a GitHub repository: ${input}`);
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error(`not a GitHub repository: ${input}`);
    if (url.hostname !== 'github.com' && url.hostname !== 'www.github.com') throw new Error(`not a github.com repository: ${input}`);
    if (url.username || url.password || url.port) throw new Error(`not a GitHub repository: ${input}`);
    parts = url.pathname.split('/').filter(Boolean).slice(0, 2);
  }
  const [owner, rawName] = parts;
  const name = rawName?.replace(/\.git$/, '');
  if (!owner || !name || !OWNER.test(owner) || !NAME.test(name) || name === '.' || name === '..') {
    throw new Error(`not a GitHub owner/repo: ${input}`);
  }
  return { owner, name, full: `${owner}/${name}` } as RepoRef;
}
