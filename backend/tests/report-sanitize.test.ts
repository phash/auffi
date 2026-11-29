import { describe, expect, test } from 'vitest';
import shared from '../src/report/rules/sanitize-vectors.json' with { type: 'json' };
import auffi from '../src/report/rules/auffi-sanitize.json' with { type: 'json' };
import {
  REPORT_TEXT_TOKENS,
  findPatientData,
  sanitizeReportText,
} from '../src/report/sanitize.js';

interface VectorCase {
  id: string;
  input: string;
  expected: string;
  patient_data: boolean;
}

const suites: Array<[string, VectorCase[]]> = [
  ['shared', shared.cases as VectorCase[]],
  ['auffi', auffi.cases as VectorCase[]],
];

describe('sanitizeReportText vectors', () => {
  test('vector file is mrd-report-1 with >= 53 rules and >= 259 cases', () => {
    expect(shared.protocol).toBe('mrd-report-1');
    expect(shared.rules.length).toBeGreaterThanOrEqual(53);
    expect(shared.cases.length).toBeGreaterThanOrEqual(259);
  });

  test('exports the placeholder tokens', () => {
    expect(REPORT_TEXT_TOKENS).toEqual(['<email>', '<ip>', '<secret>', '<user>', '<patient>', '<code>']);
  });

  for (const [suite, cases] of suites) {
    describe(suite, () => {
      test.each(cases.map((c) => [c.id, c] as const))('%s', (_id, c) => {
        expect(sanitizeReportText(c.input)).toBe(c.expected);
        expect(sanitizeReportText(c.expected)).toBe(c.expected);
        expect(findPatientData(c.input).length > 0).toBe(c.patient_data);
        expect(findPatientData(c.expected)).toEqual([]);
      });
    });
  }
});
