interface AuffiReportContext {
  log?: string[];
  lastError?: string;
}

interface AuffiReportConfig {
  component: "viewer" | "website" | "dashboard" | "sharer";
  transport?: unknown;
  getContext?: () => AuffiReportContext | Promise<AuffiReportContext>;
  contactEmail?: string;
}

interface AuffiReportApi {
  configure(config: AuffiReportConfig): void;
  mountFab(): void;
  open(options?: { kind?: "bug" | "feedback" | "crash"; lastError?: string }): void;
}

interface Window {
  AuffiReport?: AuffiReportApi;
}
