/* Start once the workspace is available. Payment views can finish loading later. */
"use strict";
const shellStyles = document.querySelectorAll('link[data-crm-style], link[href^="/app-shell.css?"]');
if (!document.documentElement.dataset.rdBootFailed && shellStyles.length && Array.from(shellStyles).every(link=>link.sheet) && typeof initialize === "function" &&
    typeof window.__rdAccess === "function" && typeof window.__rdCreateSettingsHub === "function" &&
    window.__rdOrdersWorkspace && window.__rdStaffInvitation) {
  window.dispatchEvent(new Event("rd:boot"));
  void initialize();
}
