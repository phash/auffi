interface AuffiReportContext {
  log?: string[];
  lastError?: string;
  appVersion?: string;
  os?: string;
}

/** Response-like value the dialog reads `status` and `json()` from. */
interface AuffiReportResponse {
  status: number;
  json(): Promise<unknown>;
}

interface AuffiReportTransport {
  preview(body: unknown): Promise<AuffiReportResponse>;
  send(body: unknown): Promise<AuffiReportResponse>;
  /** Resolves false when the user cancelled the save dialog. */
  saveFile(name: string, text: string): Promise<boolean | void>;
  installId(): Promise<string>;
}

interface AuffiReportConfig {
  component: "viewer" | "website" | "dashboard" | "sharer";
  transport?: AuffiReportTransport;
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
