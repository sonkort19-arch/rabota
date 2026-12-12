/* A horizontal swipe activates the adjacent visible dock button. The existing
   click handlers own permissions, history, scroll restoration and waves. */
"use strict";
(() => {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const fields = "input,textarea,select,[contenteditable],[role=slider]";
  const blockers = 'dialog[open],[role=dialog],#rdScreenBack,#owFilters,.la-editor,.gw-editor,.fp-manager-form';
  const visible = node => node.getClientRects().length > 0;
  const current = button => button.getAttribute("aria-current") === "page";
  const passive = {passive:true};
  let gesture = null;
  let dismissingMenu = false;
  let slide;

  function blocked() {
    return document.documentElement.hasAttribute("data-rd-keyboard-open") ||
      document.activeElement?.matches(fields) || window.getSelection()?.isCollapsed === false ||
      Math.abs((window.visualViewport?.scale ?? 1) - 1) > .01 ||
      Array.from(document.querySelectorAll(blockers)).some(visible);
  }

  function reserved(target, screen) {
    if (target.closest(fields + ",a,label,nav,form,[inert],[role=tablist],#calendarPanel,#rdOrdersDayPicker")) return true;
    // Wide, tappable order and dashboard cards are also swipe surfaces.
    const control = target.closest("button,summary,[role=button]");
    if (control && !control.matches(".rd-list-toggle,.master-schedule-toggle,.rd-home-metric,.rd-home-control-row,.rd-row")) return true;
    for (let node = target; node && node !== screen; node = node.parentElement) {
      if (node.scrollWidth > node.clientWidth + 1 && /^(auto|scroll)$/.test(getComputedStyle(node).overflowX)) return true;
    }
    return false;
  }

  function tabs() {
    const dock = Array.from(document.querySelectorAll("#rdMobileNav,#mwMasterNav,.rd-helper-nav")).find(visible);
    if (!dock) return [];
    return Array.from(dock.querySelectorAll("button[data-page],button[data-mw-page]"))
      .filter(button => !button.disabled && visible(button));
  }

  function settle(panel, offset) {
    panel.style.removeProperty("transform");
    if (!offset || reduced.matches) return;
    slide = panel.animate?.([{transform:"translateX(" + offset + "px)"}, {transform:"none"}],
      {duration:210, easing:"cubic-bezier(.2,.7,.25,1)"});
  }

  function cancel() {
    if (gesture?.offset) settle(gesture.panel, gesture.offset);
    gesture = null;
  }

  // Header menus close on pointerdown, before the corresponding touchstart.
  document.addEventListener("pointerdown", event => {
    dismissingMenu = event.pointerType === "touch" &&
      !!document.querySelector("#rdProfileMenu:not([hidden]),#pushPopover:not([hidden])");
  }, true);

  document.addEventListener("touchstart", event => {
    cancel();
    const screen = event.target.closest?.("#appScreen,#helperScreen");
    if (!screen || event.touches.length !== 1 || dismissingMenu || event.defaultPrevented) return;
    const {identifier, clientX:x, clientY:y} = event.touches[0];
    // Reserve both edges for native history gestures.
    if (x < 28 || x > innerWidth - 28 || reserved(event.target, screen) || blocked()) return;
    const buttons = tabs(), index = buttons.findIndex(current);
    if (index < 0 || buttons.length < 2) return;
    const panel = screen.querySelector(".rd-helper-content") || screen;
    gesture = {identifier, x, y, start:event.timeStamp, screen, panel, scroll:screen.scrollTop,
      buttons, index, offset:0};
  }, passive);

  function horizontal(event, finger) {
    const g = gesture;
    if (!g || !finger || finger.identifier !== g.identifier || event.defaultPrevented ||
        event.timeStamp - g.start > 700 || Math.abs(g.screen.scrollTop - g.scroll) > 2) return false;
    const dx = Math.abs(finger.clientX - g.x), dy = Math.abs(finger.clientY - g.y);
    return dy < 10 || dx > dy * 2;
  }

  document.addEventListener("touchmove", event => {
    // Chromium can deliver a coalesced move from the previous swipe late.
    if (!gesture || event.timeStamp < gesture.start) return;
    const finger = event.touches[0];
    if (event.touches.length !== 1 || !horizontal(event, finger)) return cancel();
    const g = gesture, dx = finger.clientX - g.x;
    if (reduced.matches || (!g.offset && Math.abs(dx) < 12)) return;
    slide?.cancel();
    g.offset = g.buttons[g.index - Math.sign(dx)] ? Math.max(-48, Math.min(48, dx * .32)) : 0;
    g.panel.style.transform = g.offset ? "translateX(" + g.offset + "px)" : "";
  }, passive);

  document.addEventListener("touchend", event => {
    if (!gesture) return;
    const finger = event.changedTouches[0];
    if (event.touches.length || !horizontal(event, finger)) return cancel();
    const g = gesture, dx = finger.clientX - g.x;
    const direction = -Math.sign(dx), next = g.buttons[g.index + direction];
    if (Math.abs(dx) < 60 || !next || blocked() || !current(g.buttons[g.index]) ||
        tabs()[g.index + direction] !== next) return cancel();
    gesture = null;
    // Suppress a synthetic tap on the original card only for a completed swipe.
    if (event.cancelable) event.preventDefault();
    next.click();
    settle(g.panel, current(next) ? direction * 64 : g.offset);
  }, {passive:false});
  document.addEventListener("touchcancel", cancel, passive);
  window.addEventListener("pagehide", cancel);
})();
