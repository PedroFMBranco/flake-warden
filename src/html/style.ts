// The look every flake-warden page shares: system fonts, tabular numbers, light or dark from the system.

import { html } from './escape.ts';

export const STYLE = html`<style>
:root {
  --bg: #fcfcfb; --fg: #1c1c1e; --muted: #6e6e73; --line: #e5e5e2; --soft: #f4f4f2;
  --fail: #d0392b; --pass: #c4c4c0;
  --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
@media (prefers-color-scheme: dark) {
  :root { --bg: #161618; --fg: #e9e9eb; --muted: #9b9ba1; --line: #2d2d31; --soft: #1f1f22; --fail: #ff6b5a; --pass: #4b4b51; }
}
* { box-sizing: border-box; }
html { background: var(--bg); color: var(--fg); }
body { margin: 0; font: 15px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", sans-serif; }
main { max-width: 1180px; margin: 0 auto; padding: 36px 28px 48px; }
a { color: inherit; text-underline-offset: 2px; }
code, pre { font-family: var(--mono); }
code { font-size: 0.9em; }
.num { font-variant-numeric: tabular-nums; }
.muted { color: var(--muted); }
.eyebrow { margin: 0 0 2px; color: var(--muted); font-size: 13px; }
h1 { margin: 0; font-size: 26px; font-weight: 600; letter-spacing: -0.01em; overflow-wrap: anywhere; }
header > .muted { margin: 2px 0 0; }
h2 { margin: 40px 0 10px; font-size: 17px; font-weight: 600; }
h2 + p.muted { margin: -6px 0 10px; font-size: 14px; }
h2 .muted { font-weight: 400; margin-left: 4px; }
h3 { margin: 12px 0 4px; font-size: 13px; font-weight: 600; color: var(--muted); }
.stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)) minmax(0, 2fr); margin: 22px 0 0; border: 1px solid var(--line); border-radius: 6px; }
.stats > div { padding: 12px 16px; border-left: 1px solid var(--line); }
.stats > div:first-child { border-left: 0; }
.stats dt { color: var(--muted); font-size: 13px; }
.stats dd { margin: 0; font-size: 26px; font-weight: 600; line-height: 1.25; }
.stats .lost dd .muted { font-size: 14px; font-weight: 400; }
.stats .quiet { color: var(--muted); font-size: 17px; font-weight: 500; padding-top: 5px; }
.grid { display: grid; grid-template-columns: minmax(0, 2.2fr) 6.5rem 12rem minmax(0, 2.6fr); gap: 20px; align-items: start; }
.investigated .grid { grid-template-columns: minmax(0, 2.2fr) 6.5rem 12rem minmax(0, 2.3fr) minmax(0, 1.5fr); }
.head { padding: 0 10px 8px 30px; border-bottom: 1px solid var(--line); color: var(--muted); font-size: 13px; }
.row > summary { padding: 13px 10px 13px 30px; border-bottom: 1px solid var(--line); cursor: pointer; list-style: none; position: relative; }
.row > summary::-webkit-details-marker, .broken summary::-webkit-details-marker { display: none; }
.row > summary:hover, .broken summary:hover { background: var(--soft); }
.row > summary::before, .broken summary::before { content: ""; position: absolute; left: 12px; top: 20px; border: 4px solid transparent; border-left: 5px solid var(--muted); }
.row[open] > summary::before, .broken details[open] > summary::before { transform: rotate(90deg); transform-origin: 2px 4px; }
.row[open] > summary { border-bottom-color: transparent; background: var(--soft); }
.test { display: flex; flex-direction: column; min-width: 0; }
.name { font-weight: 500; overflow-wrap: anywhere; }
.file { color: var(--muted); font-size: 13px; overflow-wrap: anywhere; }
.rate b { font-weight: 600; }
.lost-row { display: block; font-size: 13px; }
.strip { padding-top: 3px; }
.strip svg { display: block; max-width: 100%; height: 16px; }
.strip .f { fill: var(--fail); }
.strip .p { fill: var(--pass); }
.signal, .inv { font-size: 14px; overflow-wrap: anywhere; }
.tag { font-weight: 600; }
.said { display: block; }
.reason { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.links { display: block; font-size: 13px; }
.detail { padding: 2px 10px 18px 30px; border-bottom: 1px solid var(--line); background: var(--soft); }
.detail p { margin: 0 0 8px; max-width: 80ch; overflow-wrap: anywhere; }
pre { margin: 0 0 8px; padding: 10px 12px; font-size: 12.5px; line-height: 1.45; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 20em; overflow: auto; background: var(--bg); border: 1px solid var(--line); border-radius: 4px; }
.broken { list-style: none; margin: 0; padding: 0; border-top: 1px solid var(--line); }
.broken summary { display: flex; flex-wrap: wrap; gap: 2px 14px; align-items: baseline; padding: 11px 10px 11px 30px; border-bottom: 1px solid var(--line); cursor: pointer; list-style: none; position: relative; }
.broken summary::before { top: 18px; }
.broken summary .muted { font-size: 13px; margin-left: auto; }
.table-wrap { overflow-x: auto; border: 1px solid var(--line); border-radius: 6px; }
table { width: 100%; border-collapse: collapse; font-size: 14px; }
th, td { text-align: left; padding: 8px 12px; border-bottom: 1px solid var(--line); white-space: nowrap; }
th { font-weight: 500; color: var(--muted); }
tbody tr:last-child td { border-bottom: 0; }
footer { margin-top: 44px; padding-top: 14px; border-top: 1px solid var(--line); font-size: 13px; }
footer p { margin: 0 0 4px; }
footer b { color: var(--fg); font-weight: 500; }
@media (max-width: 760px) {
  main { padding: 22px 16px 36px; }
  h1 { font-size: 22px; }
  .stats { grid-template-columns: repeat(4, minmax(0, 1fr)); }
  .stats > div { padding: 10px 12px; }
  .stats dd { font-size: 22px; }
  .stats .lost { grid-column: 1 / -1; border-left: 0; border-top: 1px solid var(--line); }
  .stats .quiet { padding-top: 0; font-size: 15px; }
  .head { display: none; }
  .grid, .investigated .grid { grid-template-columns: auto minmax(0, 1fr); gap: 8px 16px; }
  .row > summary { padding: 12px 6px 12px 26px; }
  .row > summary::before { left: 8px; }
  .test, .signal, .inv { grid-column: 1 / -1; }
  [data-label]::before { content: attr(data-label); display: block; color: var(--muted); font-size: 12px; }
  .detail { padding: 2px 6px 16px 26px; }
  .broken summary .muted { margin-left: 0; }
}
</style>`;
