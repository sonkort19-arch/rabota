/* Only the scenery follows the device clock. CRM dates keep their own time zone. */
"use strict";
(() => {
  const root = document.documentElement;
  let timer;

  function refresh() {
    clearTimeout(timer);
    const now = new Date();
    const hour = now.getHours();
    const sky = hour < 6 || hour >= 22 ? "night" :
      hour < 10 ? "morning" : hour < 17 ? "day" : "evening";
    if (root.dataset.rdSky !== sky) root.dataset.rdSky = sky;

    // Align to minute boundaries, also catching clock or timezone changes
    // that do not trigger a browser event while the page stays in focus.
    if (!document.hidden) {
      timer = setTimeout(refresh, 60000 - now.getSeconds() * 1000 - now.getMilliseconds());
    }
  }

  document.addEventListener("visibilitychange", refresh);
  window.addEventListener("pagehide", () => clearTimeout(timer));
  window.addEventListener("pageshow", refresh);
  window.addEventListener("focus", refresh);
  refresh();
})();
