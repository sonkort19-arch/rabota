/* A swipe borrows the adjacent section for the duration of the gesture.
   The dock still owns navigation, permissions, history and scroll restoration. */
"use strict";
(() => {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const fields = "input,textarea,select,[contenteditable],[role=slider]";
  const blockers = 'dialog[open],[role=dialog],#rdScreenBack,#owFilters,.la-editor,.gw-editor,.fp-manager-form';
  const visible = node => node.getClientRects().length > 0;
  const current = button => button.getAttribute("aria-current") === "page";
  const page = button => button.dataset.page || button.dataset.mwPage;
  const scope = () => window.__rdSettingsConnection?.getScope();
  const passive = {passive:true};
  let gesture = null;
  let dismissingMenu = false;

  function blocked() {
    return document.documentElement.hasAttribute("data-rd-keyboard-open") ||
      document.activeElement?.matches(fields) || window.getSelection()?.isCollapsed === false ||
      Math.abs((window.visualViewport?.scale ?? 1) - 1) > .01 ||
      Array.from(document.querySelectorAll(blockers)).some(node => !node.closest("[data-rd-swipe-preview]") && visible(node));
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

  function valid(g) {
    return !g.screen.hidden && g.scope === scope() && current(g.active) &&
      tabs()[g.index + g.direction] === g.next && !blocked();
  }

  function tint(button) {
    const {backgroundColor, color} = getComputedStyle(button);
    return {backgroundColor, color};
  }

  function mount(g) {
    const {screen, active, next, dock, rect} = g;
    const key = page(next);
    const outgoing = Array.from(screen.children).filter(el => !el.matches("nav") && visible(el));
    let view = dock.rdSwipePreview?.(key);
    if (view?.node.id === "ordersArea") {
      const orders = window.__rdOrdersWorkspace?.preview();
      view = orders ? {...view, ...orders} : null;
    }
    const panel = document.createElement("div");
    panel.dataset.rdSwipePreview = key;
    panel.inert = true;
    panel.setAttribute("aria-hidden", "true");
    Object.assign(panel.style, {left:rect.x+"px", top:rect.y+"px", width:rect.width+"px", height:rect.height+"px"});
    // A placeholder keeps the exact DOM order and a single copy of each id.
    // Keep the section logically hidden until the normal navigation handler runs.
    const marker = document.createComment("swipe");
    if (view) {
      const {node} = view;
      if (node.parentNode) node.replaceWith(marker);
      panel.append(node);
    } else {
      // Cold modules load only after confirmation, never on a cancelled gesture.
      const loading = document.createElement("div");
      loading.className = "rd-panel";
      loading.textContent = next.textContent.trim();
      loading.classList.add("rd-swipe-loading");
      panel.append(loading);
    }
    screen.dataset.rdSwiping = "";
    screen.append(panel);
    view?.restore?.();
    panel.scrollTop = view?.scrollTop || 0;
    const on = tint(active), off = tint(next);
    const effects = [active.animate([on,off], 1000), next.animate([off,on], 1000)];
    if (key === "orders" || page(active) === "orders") {
      const backdrop = document.getElementById("rdWorkspaceBackdrop");
      const colors = ["var(--rd-soft)", "var(--ow-backdrop)"];
      effects.push(backdrop.animate({backgroundColor:key === "orders" ? colors : colors.reverse()}, 1000));
    }
    for (const effect of effects) effect.pause();
    const waves = window.__rdSwipeWaves?.();
    g.preview = {view, panel, outgoing, marker, effects, waves};
  }

  function paint(g, progress) {
    g.progress = progress;
    const {panel, outgoing, effects, waves} = g.preview;
    const distance = g.rect.width * g.direction;
    for (const el of outgoing) el.style.translate = -progress * distance + "px";
    panel.style.translate = (1-progress) * distance + "px";
    for (const effect of effects) effect.currentTime = progress * 1000;
    waves?.seek(progress);
  }

  function unmount(g) {
    if (!g.preview) return;
    const {view, panel, outgoing, marker, effects} = g.preview;
    for (const el of outgoing) el.style.removeProperty("translate");
    for (const effect of effects) effect.cancel();
    if (marker.parentNode) marker.replaceWith(view.node);
    view?.cleanup?.();
    panel.remove();
    delete g.screen.dataset.rdSwiping;
    g.preview = null;
  }

  function finish(commit = false) {
    const g = gesture;
    if (!g) return;
    gesture = null;
    cancelAnimationFrame(g.frame);
    const preview = g.preview;
    unmount(g);
    try {
      if (!commit || !valid(g)) return;
      const view = preview?.view;
      if (view) g.dock.rdSwipeCommit = view.node;
      g.next.click();
      if (current(g.next)) view?.restore?.();
    } finally {
      delete g.dock.rdSwipeCommit;
      preview?.waves?.finish();
    }
  }

  function settle(commit) {
    const g = gesture;
    if (!g?.preview || reduced.matches) return finish(commit);
    g.settling = true;
    g.commit = commit;
    const from = g.progress, to = commit ? 1 : 0;
    const start = performance.now(), duration = 145 + Math.abs(to - from) * 115;
    function tick(now) {
      if (gesture !== g) return;
      const t = Math.max(0, (now - start) / duration);
      if (t >= 1) return finish(commit);
      paint(g, to + (from - to) * (1 - t) ** 3);
      g.frame = requestAnimationFrame(tick);
    }
    g.frame = requestAnimationFrame(tick);
  }

  // Header menus close on pointerdown, before the corresponding touchstart.
  document.addEventListener("pointerdown", event => {
    dismissingMenu = event.pointerType === "touch" &&
      !!document.querySelector("#rdProfileMenu:not([hidden]),#pushPopover:not([hidden])");
  }, true);

  document.addEventListener("touchstart", event => {
    finish(gesture?.commit);
    const screen = event.target.closest?.("#appScreen,#helperScreen");
    if (!screen || event.touches.length !== 1 || dismissingMenu || event.defaultPrevented) return;
    const {identifier, clientX:x, clientY:y} = event.touches[0];
    // Reserve both edges for native history gestures.
    if (x < 28 || x > innerWidth - 28 || reserved(event.target, screen) || blocked()) return;
    const buttons = tabs(), index = buttons.findIndex(current);
    if (index < 0 || buttons.length < 2) return;
    const active = buttons[index];
    gesture = {identifier, x, y, start:event.timeStamp, screen, scroll:screen.scrollTop,
      buttons, index, active, dock:active.closest("nav"), rect:screen.getBoundingClientRect(),
      scope:scope(), lastX:x, lastTime:event.timeStamp, speed:0};
  }, passive);

  function track(event, finger) {
    const g = gesture;
    if (!finger || finger.identifier !== g.identifier || event.defaultPrevented ||
        Math.abs(g.screen.scrollTop - g.scroll) > 2) return false;
    const dx = finger.clientX - g.x, dy = Math.abs(finger.clientY - g.y);
    if (!g.direction && dy >= 10 && Math.abs(dx) <= dy * 2) return false;
    const dt = event.timeStamp - g.lastTime;
    if (dt > 95) g.speed = 0;
    else if (dt > 0 && finger.clientX !== g.lastX) g.speed = (finger.clientX - g.lastX) / dt;
    if (finger.clientX !== g.lastX) {
      g.lastX = finger.clientX;
      g.lastTime = event.timeStamp;
    }
    const direction = -Math.sign(dx);
    if (!g.direction && Math.abs(dx) < 10) return true;
    if (direction !== g.direction) {
      g.preview?.waves?.finish();
      unmount(g);
      g.direction = direction;
      g.next = direction && g.buttons[g.index + direction];
      if (g.next && !reduced.matches) {
        if (!valid(g)) return false;
        mount(g);
      }
    }
    if (g.preview) paint(g, Math.min(1, Math.abs(dx) / g.rect.width));
    return true;
  }

  document.addEventListener("touchmove", event => {
    // Chromium can deliver a coalesced move from the previous swipe late.
    if (!gesture || gesture.settling || event.timeStamp < gesture.start) return;
    if (event.touches.length !== 1 || !track(event, event.touches[0])) return finish();
    // Once locked horizontally, prevent a simultaneous browser history swipe.
    if (gesture.next && event.cancelable) event.preventDefault();
  }, {passive:false});

  document.addEventListener("touchend", event => {
    const g = gesture;
    if (!g || g.settling) return;
    if (event.touches.length || !track(event, event.changedTouches[0]) || !g.next) return finish();
    const distance = Math.abs(g.lastX - g.x), speed = -g.direction * g.speed;
    const commit = speed > -.45 && (distance >= g.rect.width * .3 || (distance >= 32 && speed >= .55));
    if ((g.preview || commit) && event.cancelable) event.preventDefault();
    settle(commit && valid(g));
  }, {passive:false});
  document.addEventListener("touchcancel", () => { if (!gesture?.settling) settle(false); }, passive);
  const cancel = () => finish();
  window.__rdCancelModuleSwipe = cancel;
  window.addEventListener("pagehide", cancel);
  window.addEventListener("resize", cancel);
  document.addEventListener("visibilitychange", cancel);
})();
