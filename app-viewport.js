/* One visual viewport for the workspace, dialogs and mobile navigation. */
"use strict";
(() => {
  const root = document.documentElement;
  const viewport = window.visualViewport;
  const narrow = window.matchMedia("(max-width:790px)");
  const touch = window.matchMedia("(pointer:coarse)");
  let pending = false;
  let restingWidth = 0;
  let restingHeight = 0;
  let keyboardOpen = false;
  let previousField = null;
  let previousHeight = 0;
  let previousTop = 0;
  let previousBottom = 0;

  function focusedField() {
    const field = document.activeElement;
    if (!field || field.disabled || field.readOnly || field.inputMode === "none") return null;
    if (field.isContentEditable || field.matches("textarea") ||
        (field.matches("input") && /^(text|search|tel|url|email|password|number|date|time|datetime-local|month|week)$/.test(field.type)))
      return field;
    return null;
  }

  function revealField(field) {
    // Limit scrolling to the field's own form or workspace. Scrolling the
    // document would compete with Safari's automatic visual viewport pan.
    for (let box = field.parentElement; box && box !== document.body; box = box.parentElement) {
      if (box.scrollHeight <= box.clientHeight || !/^(auto|scroll)$/.test(getComputedStyle(box).overflowY)) continue;
      const bounds = box.getBoundingClientRect();
      const rect = field.getBoundingClientRect();
      const top = bounds.top + box.clientTop + 8;
      const bottom = top + box.clientHeight - 16;
      if (rect.top < top || rect.height > bottom - top) box.scrollTop += rect.top - top;
      else if (rect.bottom > bottom) box.scrollTop += rect.bottom - bottom;
    }
  }

  function update() {
    pending = false;
    const layoutHeight = root.clientHeight;
    const height = Math.round(viewport?.height ?? layoutHeight);
    if (height <= 0 || !layoutHeight) return;
    const field = focusedField();
    const unzoomed = !viewport || Math.abs(viewport.scale - 1) < 0.01;
    const top = unzoomed ? Math.max(0, Math.round(viewport?.offsetTop || 0)) : 0;
    const bottom = unzoomed ? Math.max(0, layoutHeight - top - height) : 0;

    // Safari shrinks and pans visualViewport. Android may shrink both
    // viewports, so retain the pre-edit height at the current orientation.
    if (unzoomed) {
      if (restingWidth !== root.clientWidth || (!field && !keyboardOpen)) {
        restingWidth = root.clientWidth;
        restingHeight = height;
      }
      restingHeight = Math.max(restingHeight, height);
    }
    // A window resize on a narrow desktop must not hide navigation.
    const lostHeight = (touch.matches ? Math.max(layoutHeight, restingHeight) : layoutHeight) - height;
    // Focus alone also happens with hardware keyboards. Once open, wait
    // for the viewport to recover even during blur or a focus transfer.
    const open = unzoomed && (narrow.matches || touch.matches) &&
      (keyboardOpen ? lostHeight >= 80 : field !== null && lostHeight >= 100);
    const visibleHeight = top || bottom || open ? height : 0;
    const resized = previousHeight !== visibleHeight;
    if (previousTop !== top || previousBottom !== bottom || resized) {
      root.style.setProperty("--rd-viewport-top", top + "px");
      root.style.setProperty("--rd-viewport-bottom", bottom + "px");
      if (visibleHeight) root.style.setProperty("--rd-visual-height", visibleHeight + "px");
      else root.style.removeProperty("--rd-visual-height");
      previousHeight = visibleHeight;
      previousTop = top;
      previousBottom = bottom;
    }
    if (open !== keyboardOpen) root.toggleAttribute("data-rd-keyboard-open", open);
    // Short dialogs may switch scroll containers as the keyboard closes.
    // Preserve deliberate scrolling through search results outside dialogs.
    if (field && unzoomed) {
      const restoreDialog = keyboardOpen && !open && field.closest('dialog,[role="dialog"]');
      if (restoreDialog || (open && (!keyboardOpen || resized || field !== previousField))) revealField(field);
    }
    previousField = field;
    keyboardOpen = open;
  }

  function schedule() {
    if (pending) return;
    pending = true;
    window.requestAnimationFrame(update);
  }

  update();
  viewport?.addEventListener("resize", schedule);
  viewport?.addEventListener("scroll", schedule);
  window.addEventListener("resize", schedule);
  window.addEventListener("pageshow", schedule);
  document.addEventListener("visibilitychange", schedule);
  document.addEventListener("focusin", schedule);
  document.addEventListener("focusout", schedule);
})();
