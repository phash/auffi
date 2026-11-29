export interface ReportLog {
  push(line: string): void;
  lines(): string[];
}

export function createReportLog(max = 200): ReportLog {
  const buffer: string[] = [];
  return {
    push(line) {
      buffer.push(`${new Date().toISOString()} ${line}`);
      if (buffer.length > max) buffer.splice(0, buffer.length - max);
    },
    lines: () => [...buffer],
  };
}

export const reportLog = createReportLog();

let shownError: string | undefined;

export function setLastError(text: string | undefined): void {
  shownError = text;
}

export function lastError(): string | undefined {
  return shownError;
}
