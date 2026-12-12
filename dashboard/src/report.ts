// "Problem melden": the shared dialog (public/report-dialog.js, a synced
// classic script loaded with `defer`) owns all UI. The dashboard only names
// its component and prefills the contact address.

let contactEmail: string | null = null;

function configure(): void {
  window.AuffiReport?.configure({
    component: "dashboard",
    ...(contactEmail ? { contactEmail } : {}),
  });
}

function mount(): void {
  const report = window.AuffiReport;
  if (!report) return;
  configure();
  report.mountFab();
}

// The production build hoists the module bundle into <head>, ahead of the
// deferred report-dialog.js, so AuffiReport is usually not there yet. Every
// deferred script has run by DOMContentLoaded.
export function mountReport(): void {
  if (window.AuffiReport || document.readyState === "complete") {
    mount();
    return;
  }
  document.addEventListener("DOMContentLoaded", mount, { once: true });
}

/** A later configure() overrides the earlier one, so this also clears the email on logout. */
export function setReportContact(email: string | null): void {
  contactEmail = email;
  configure();
}
