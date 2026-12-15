import { readFileSync } from 'node:fs';

import { describe, expect, test } from 'vitest';

import * as entry from '../src/index';

// Runtime names in the API report, so a name tagged `@internal` cannot ride along on a barrel.
function reportedRuntimeNames(): string[] {
  const report = readFileSync(new URL('../etc/cashu-ts.api.md', import.meta.url), 'utf8');
  const declared = [...report.matchAll(/^export (?:function|const|class|enum) (\w+)/gm)];
  const aliased = [...report.matchAll(/^export \{ \w+ as (\w+) \}/gm)];
  // An overloaded function is listed once per signature.
  return [...new Set([...declared, ...aliased].map((m) => m[1]))].sort();
}

describe('package entry point', () => {
  test('runtime exports match the API report', () => {
    expect(Object.keys(entry).sort()).toEqual(reportedRuntimeNames());
  });
});
