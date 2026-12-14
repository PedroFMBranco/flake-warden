import assert from 'node:assert/strict';
import { test } from 'node:test';
import { githubHref, html, htmlText, safeHref } from './escape.ts';

test('interpolated text is escaped and control characters become a replacement character', () => {
  const name = `<img src=x onerror=alert(1)> "a" & 'b'\u0000\u001b[31m`;
  assert.equal(htmlText(html`<p title="${name}">${name}</p>`), `<p title="&lt;img src=x onerror=alert(1)&gt; &quot;a&quot; &amp; &#39;b&#39;\uFFFD\uFFFD[31m">&lt;img src=x onerror=alert(1)&gt; &quot;a&quot; &amp; &#39;b&#39;\uFFFD\uFFFD[31m</p>`);
});

test('safeHref keeps https and relative paths and drops other schemes', () => {
  assert.equal(safeHref('https://example.com/a'), 'https://example.com/a');
  assert.equal(safeHref('patch.diff'), 'patch.diff');
  assert.equal(safeHref('javascript:alert(1)'), null);
  assert.equal(safeHref('http://example.com/'), null);
});

test('githubHref follows only https links to github.com itself, or relative paths', () => {
  assert.equal(githubHref('https://github.com/o/r/actions/runs/9/job/91'), 'https://github.com/o/r/actions/runs/9/job/91');
  assert.equal(githubHref('runs/9'), 'runs/9');
  for (const url of ['https://github.com.evil.test/o/r', 'https://github.com@evil.test/o/r', 'https://user:pw@github.com/o/r', 'https://evil.test/o/r', 'https://api.github.com/x', 'https://github.com:8443/o/r', 'javascript:alert(1)', '//evil.test/x']) {
    assert.equal(githubHref(url), null, url);
  }
});
