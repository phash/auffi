// Typed port of the mrd-report-1 sanitizer (§9).
// Source: pzweb repo, docs/protocols/mrd-report-1/conformance/port.js, commit 69dac50.
// Update together with rules/sanitize-vectors.json (shared) — Auffi additions live in rules/auffi-sanitize.json.
import auffiRules from './rules/auffi-sanitize.json' with { type: 'json' };
import sharedRules from './rules/sanitize-vectors.json' with { type: 'json' };

export const REPORT_TEXT_TOKENS = ['<email>', '<ip>', '<secret>', '<user>', '<patient>', '<code>'] as const;

export class ReportSanitizeError extends Error {
  constructor() {
    super('report text could not be sanitized');
    this.name = 'ReportSanitizeError';
  }
}

type PatientCategory = 'gdt' | 'dicom' | 'patient';
type Match = readonly string[];

interface RuleSpec {
  name: string;
  category: string;
  flags: string[];
  pattern: string;
  replacement: string;
  condition?: string;
  patient_value_group?: number;
}

interface Rule extends RuleSpec {
  re: RegExp;
}

const PATIENT_TOKEN = '<patient>';
const MAX_PASSES = 4;

const utf8len = (s: string): number => Buffer.byteLength(s, 'utf8');

const conditions: Record<string, (m: Match) => boolean> = {
  ipv4_octets: (m) => {
    const p = m[0]!.split('.');
    return p.length === 4 && p.every((x) => x.length >= 1 && x.length <= 3 && +x <= 255);
  },
  contains_digit: (m) => /[0-9]/.test(m[0]!),
  upper_lower_digit: (m) => /[A-Z]/.test(m[0]!) && /[a-z]/.test(m[0]!) && /[0-9]/.test(m[0]!),
  gdt_length: (m) => {
    const len = +m[2]! - 7;
    return [0, 1, 2].includes(len - [...m[4]!].length) || [0, 1, 2].includes(len - utf8len(m[4]!));
  },
  gdt_length_prefix: (m) => {
    const d = +m[2]! - 7;
    return d >= 6 && d - 2 <= Math.max(m[4]!.length, utf8len(m[4]!));
  },
};

const compile = (specs: RuleSpec[]): Rule[] =>
  specs.map((r) => ({ ...r, re: new RegExp(r.pattern, 'gu' + r.flags.join('')) }));

const rules: Rule[] = [
  ...compile(sharedRules.rules as RuleSpec[]),
  ...compile(auffiRules.rules as RuleSpec[]),
];

const ANSI = /\x1b\[[0-9;:?]{0,64}[ -/]{0,8}[@-~]|\x1b\][^\x07\x1b\n\r]{0,256}(?:\x07|\x1b\\)/g;
const ANSI_REST = /\x1b\[[0-9;:?]*[ -/]*[@-~]?|\x1b/g;
const ANSI_HEAD = /\x1b(?:\[[0-9;:?]*[ -/]*)?/g;

const lines = (t: string): string => t.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/ /g, ' ');
const normalize = (t: string): string => lines(t.replace(ANSI, '').replace(ANSI_REST, ' '));

const holds = (r: Rule, m: Match): boolean => !r.condition || conditions[r.condition]!(m);

// A loop, not /[ \t]+$/: the regex is quadratic in V8 on a long blank run before a non-blank.
const trimEnd = (s: string): string => {
  let e = s.length;
  while (e > 0 && (s[e - 1] === ' ' || s[e - 1] === '\t')) e--;
  return s.slice(0, e);
};

const valueOf = (r: Rule, m: Match): string => trimEnd(m[r.patient_value_group!] ?? '');

function apply(r: Rule, text: string, hits?: Set<string>): string {
  return text.replace(r.re, (...args: unknown[]) => {
    const m = args.slice(0, args.findIndex((a) => typeof a === 'number')) as string[];
    if (!holds(r, m)) return m[0]!;
    if (hits && r.patient_value_group && valueOf(r, m) !== PATIENT_TOKEN) hits.add(r.category);
    return r.replacement.replace(/\{(\d)\}/g, (_, n: string) => m[+n] || '');
  });
}

function run(input: string, hits?: Set<string>): string {
  let t = normalize(input);
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    let next = t;
    for (const r of rules) next = apply(r, next, hits);
    if (next === t) break;
    t = next;
  }
  return t;
}

export function sanitizeReportText(text: string): string {
  try {
    return run(text);
  } catch (e) {
    if (e instanceof RangeError) throw new ReportSanitizeError();
    throw e;
  }
}

export function findPatientData(text: string): string[] {
  const hits = new Set<string>();
  try {
    const variants = text.includes('\x1b')
      ? [normalize(text), lines(text.replace(ANSI_REST, ' ')), lines(text.replace(ANSI_HEAD, ' '))]
      : [normalize(text)];
    for (const raw of variants) {
      for (const r of rules) {
        if (!r.patient_value_group) continue;
        for (const m of raw.matchAll(r.re)) {
          if (holds(r, m) && valueOf(r, m) !== PATIENT_TOKEN) {
            hits.add(r.category);
            break;
          }
        }
      }
    }
    run(text, hits);
  } catch (e) {
    if (e instanceof RangeError) throw new ReportSanitizeError();
    throw e;
  }
  const order: PatientCategory[] = ['gdt', 'dicom', 'patient'];
  return order.filter((c) => hits.has(c));
}
