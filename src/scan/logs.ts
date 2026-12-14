// Failing test names from a job log. The patterns are narrow on purpose: each matches only the summary line a
// runner prints for a failed test, because a wrong name sends someone after the wrong test.

import type { Confidence, Runner } from './types.ts';

export interface LogMatch {
  test: string;
  runner: Runner;
  confidence: Confidence;
}

// Actions prefixes every line with an ISO timestamp; runners colour their output.
const TIMESTAMP = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z ?/;
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;
const CONTROL = /[\x00-\x08\x0b-\x1f\x7f]/g;

export function cleanLine(line: string): string {
  return line.replace(TIMESTAMP, '').replace(ANSI, '').replace(CONTROL, '').trimEnd();
}

const JS_FILE = String.raw`\S+\.[cm]?[jt]sx?`;
// Vitest's summary: " FAIL  [project] path/to/file.test.ts > suite > name".
const VITEST_FAIL = new RegExp(String.raw`^\s*FAIL\s+(?:[^\s/>]+\s+)?(${JS_FILE})\s+>\s+(.+)$`);
// Jest's file line, "FAIL src/orders.test.js", then one "● suite › name" heading per failed test.
const JEST_FILE = new RegExp(String.raw`^\s*FAIL\s+(${JS_FILE})(?:\s+\(\d+(?:\.\d+)?\s?m?s\))?$`);
const JEST_TEST = /^\s*● (\S.* › \S.*)$/;
// Jest and Vitest list each failed test as "✕ name (12 ms)" or "× name 12ms", without the file.
const DURATION = String.raw`\(?\d+(?:\.\d+)?\s?m?s\)?`;
const CROSS = new RegExp(String.raw`^\s*[✕×]\s+(?!${DURATION}$)(\S.*?[A-Za-z].*?)(?:\s+${DURATION})?$`);
// pytest's short summary: "FAILED tests/test_x.py::test_name[param] - AssertionError".
const PYTEST = /^FAILED\s+(\S+\.py::\S.*?)(?:\s+-\s.*)?$/;
const GO = /^\s*--- FAIL: (\S+) \(\d+(?:\.\d+)?s\)$/;
// gotestsum: "=== FAIL: pkg/path TestName (0.01s)".
const GOTESTSUM = /^=== FAIL: (\S+) (\S+) \(\d+(?:\.\d+)?s\)$/;
// Ginkgo's closing summary: "Summarizing 1 Failure:" then "  [FAIL] <spec text>" for each, up to "Ran N of M Specs".
const GINKGO_SUMMARY = /^Summarizing \d+ Failures?:$/;
const GINKGO_FAIL = /^\s*\[(?:FAIL|Fail)\] (\S.*)$/;
const GINKGO_END = /^Ran \d+ of \d+ Specs/;
const SUREFIRE_SUMMARY = /Tests run: \d+, Failures: \d+, Errors: \d+.*<<< (?:FAILURE|ERROR)!/;
// Surefire 3: "[ERROR] com.x.FooTest.testBar -- Time elapsed: 0.01 s <<< FAILURE!"; older: "[ERROR] testBar(com.x.FooTest)  Time elapsed: ...".
const SUREFIRE_DOTTED = /^\[ERROR\]\s+([\w$]+(?:\.[\w$]+)+)\.([\w$]+)\s+(?:--\s+)?Time elapsed:.*<<< (?:FAILURE|ERROR)!/;
const SUREFIRE_PAREN = /^\[ERROR\]\s+([\w$]+)\(([\w$.]+)\)\s+(?:--\s+)?Time elapsed:.*<<< (?:FAILURE|ERROR)!/;

export function failingTestsInLog(log: string): LogMatch[] {
  const lines = log.split('\n').map(cleanLine);
  const found = new Map<string, LogMatch>();
  const add = (test: string, runner: Runner, confidence: Confidence) => {
    const key = `${runner}\0${test}`;
    if (!found.has(key)) found.set(key, { test, runner, confidence });
  };

  const crosses: string[] = [];
  let jestFile: string | null = null;
  let ginkgo = false;
  const surefire = lines.some((l) => SUREFIRE_SUMMARY.test(l));
  for (const line of lines) {
    let m: RegExpMatchArray | null;
    if (GINKGO_SUMMARY.test(line)) ginkgo = true;
    else if (GINKGO_END.test(line)) ginkgo = false;
    else if (ginkgo && (m = line.match(GINKGO_FAIL))) add(m[1].trim(), 'ginkgo', 'medium');
    else if ((m = line.match(VITEST_FAIL))) add(`${m[1]} > ${m[2].trim()}`, 'vitest', 'medium');
    else if ((m = line.match(JEST_FILE))) jestFile = m[1];
    else if (jestFile && (m = line.match(JEST_TEST))) add(`${jestFile} > ${m[1].replaceAll(' › ', ' > ')}`, 'jest', 'medium');
    else if ((m = line.match(CROSS))) crosses.push(m[1].trim());
    else if ((m = line.match(PYTEST))) add(m[1], 'pytest', 'medium');
    else if ((m = line.match(GO))) add(m[1], 'go', 'medium');
    else if ((m = line.match(GOTESTSUM))) add(`${m[1]}.${m[2]}`, 'go', 'medium');
    else if (surefire && (m = line.match(SUREFIRE_DOTTED))) add(`${m[1]}.${m[2]}`, 'maven', 'medium');
    else if (surefire && (m = line.match(SUREFIRE_PAREN))) add(`${m[2]}.${m[1]}`, 'maven', 'medium');
  }
  // Vitest prints a failure both as a "×" line and as a FAIL line with the file. Use the bare names only when
  // there is nothing better, and rank them lower: a name without its file can match several tests.
  if (![...found.values()].some((f) => f.runner === 'vitest' || f.runner === 'jest')) for (const name of crosses) add(name, 'jest-vitest', 'low');
  return [...found.values()];
}
