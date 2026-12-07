/* Keep the fixed workspace inside the viewport visible to the user. */
"use strict";
(() => {
  const viewport = window.visualViewport;
  if (!viewport) return;

  const root = document.documentElement;
  let pending = false;
  let previousTop = 0;
  let previousBottom = 0;
  let previousHeight = 0;
  let restingWidth = 0;
  let restingHeight = 0;
  let previousKeyboard = false;
  let previousOrderKeyboard = false;
  let previousField = null;
  const keyboardThreshold = 100;
  const editableSelector = "textarea,input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]):not([type=reset]):not([type=range]):not([type=color]):not([type=file])";

  function focusedField() {
    const field = document.activeElement;
    return field?.matches(editableSelector) && !field.disabled && !field.readOnly &&
      field.getClientRects().length ? field : null;
  }

  function revealField(field) {
    const scroller = document.getElementById("appScreen");
    if (!scroller || scroller.hidden || !scroller.contains(field)) return;
    // Scroll only the existing workspace, never the outer iOS document.
    const bounds = scroller.getBoundingClientRect();
    const rect = field.getBoundingClientRect();
    const margin = 8;
    const available = bounds.height - margin * 2;
    if (rect.height > available || rect.top < bounds.top + margin)
      scroller.scrollTop += rect.top - bounds.top - margin;
    else if (rect.bottom > bounds.bottom - margin)
      scroller.scrollTop += rect.bottom - bounds.bottom + margin;
  }

  function revealOrderField(field) {
    const scroller = document.getElementById("orderFormScroll");
    if (!scroller || !scroller.contains(field)) return;
    const bounds = scroller.getBoundingClientRect();
    const margin = 8;
    if (bounds.height <= margin * 2) return;
    const fieldRect = field.getBoundingClientRect();
    const row = field.closest(".mq-client-field,.mq-client-source,.oc-row,.field,.order-time-field");
    const rowRect = row?.getBoundingClientRect();
    const rect = rowRect && rowRect.height <= bounds.height - margin * 2 ? rowRect : fieldRect;
    // Do not scroll the page or recenter fields already visible.
    if (rect.height > bounds.height - margin * 2 || rect.top < bounds.top + margin)
      scroller.scrollTop += rect.top - bounds.top - margin;
    else if (rect.bottom > bounds.bottom - margin)
      scroller.scrollTop += rect.bottom - bounds.bottom + margin;
  }

  function update() {
    pending = false;
    const height = Math.round(viewport.height);
    if (height <= 0) return;
    // Pinch zoom keeps native browser positioning and scrolling.
    const unzoomed = Math.abs(viewport.scale - 1) < 0.01;
    const top = unzoomed ? Math.max(0, Math.round(viewport.offsetTop)) : 0;
    const bottom = unzoomed ? Math.max(0, root.clientHeight - top - height) : 0;
    const visibleHeight = top || bottom ? height : 0;
    const geometryChanged = top !== previousTop || bottom !== previousBottom || visibleHeight !== previousHeight;
    if (geometryChanged) {
      previousTop = top;
      previousBottom = bottom;
      previousHeight = visibleHeight;
      root.style.setProperty("--rd-viewport-top", top + "px");
      root.style.setProperty("--rd-viewport-bottom", bottom + "px");
      if (visibleHeight) root.style.setProperty("--rd-visual-height", visibleHeight + "px");
      else root.style.removeProperty("--rd-visual-height");
    }

    const field = focusedField();
    if (unzoomed) {
      // Android can resize the layout viewport itself, while iOS usually
      // shrinks only visualViewport. Keep the pre-edit height for both.
      if (restingWidth !== root.clientWidth) {
        restingWidth = root.clientWidth;
        restingHeight = height;
      }
      if (!field && !previousKeyboard && !previousOrderKeyboard && root.clientHeight - height < keyboardThreshold)
        restingHeight = height;
      else restingHeight = Math.max(restingHeight, height);
    }
    const mobile = window.matchMedia("(max-width:790px), (pointer:coarse) and (orientation:landscape) and (max-height:500px)").matches;
    const consultationField = field && field.closest("#rdLeadsMount .la-dialog-compact") &&
      root.classList.contains("rd-app-open") && !document.getElementById("appScreen")?.hidden;
    const keyboardOpen = Boolean(unzoomed && mobile && consultationField &&
      Math.max(root.clientHeight - height, restingHeight - height) >= keyboardThreshold);
    if (keyboardOpen !== previousKeyboard) root.toggleAttribute("data-rd-consultation-keyboard", keyboardOpen);
    const keyboardChanged = previousKeyboard !== keyboardOpen;
    const focusChanged = field !== previousField;
    previousKeyboard = keyboardOpen;
    previousField = field;
    if (keyboardOpen && (keyboardChanged || focusChanged || geometryChanged)) revealField(field);

    const orderOverlay = document.getElementById("orderOverlay");
    const orderVisible = orderOverlay && !orderOverlay.hidden;
    const orderField = field && orderVisible && orderOverlay.contains(field);
    const orderKeyboardOpen = Boolean(unzoomed && mobile && orderVisible &&
      (orderField || previousOrderKeyboard) &&
      Math.max(root.clientHeight - height, restingHeight - height) >= keyboardThreshold);
    const orderKeyboardChanged = previousOrderKeyboard !== orderKeyboardOpen;
    if (orderKeyboardChanged) root.toggleAttribute("data-rd-order-keyboard", orderKeyboardOpen);
    if (orderKeyboardOpen) {
      root.style.setProperty("--rd-order-keyboard-height", height + "px");
      if (orderField && (orderKeyboardChanged || focusChanged || geometryChanged))
        revealOrderField(field);
    } else if (previousOrderKeyboard) {
      root.style.removeProperty("--rd-order-keyboard-height");
    }
    previousOrderKeyboard = orderKeyboardOpen;
  }

  function schedule() {
    if (pending) return;
    pending = true;
    window.requestAnimationFrame(update);
  }

  update();
  viewport.addEventListener("resize", schedule);
  viewport.addEventListener("scroll", schedule);
  window.addEventListener("resize", schedule);
  window.addEventListener("pageshow", schedule);
  document.addEventListener("visibilitychange", schedule);
  document.addEventListener("focusin", schedule);
  document.addEventListener("focusout", schedule);
})();
