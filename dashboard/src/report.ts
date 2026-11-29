// "Problem melden": the shared dialog (public/report-dialog.js, a synced
// classic script loaded with `defer` before the module bundle) owns all UI.
// The dashboard only names its component and prefills the contact address.

export function mountReport(): void {
  const report = window.AuffiReport;
  if (!report) return;
  report.configure({ component: "dashboard" });
  report.mountFab();
}

/** A later configure() overrides the earlier one, so this also clears the email on logout. */
export function setReportContact(email: string | null): void {
  window.AuffiReport?.configure({
    component: "dashboard",
    ...(email ? { contactEmail: email } : {}),
  });
}
