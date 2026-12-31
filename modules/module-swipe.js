/* A swipe borrows the adjacent section for the duration of the gesture.
   The dock still owns navigation, permissions, history and scroll restoration. */
"use strict";
(() => {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const fields = "input,textarea,select,[contenteditable],[role=slider]";
  const blockers = 'dialog[open],[role=dialog],#rdScreenBack,#owFilters,.gw-editor,.fp-manager-form';
  const visible = node => node.getClientRects().length > 0;
  const current = button => button.getAttribute("aria-current") === "page";
  const page = button => button.dataset.page || button.dataset.mwPage;
  const scope = () => window.__rdSettingsConnection?.getScope();
  const passive = {passive:true};
  let gesture = null;
  let dismissingMenu = false;

  // Only the strip scrolls. scrollIntoView would also move the page on iOS.
  function dockOffset(dock, button) {
    const limit = dock.scrollWidth - dock.clientWidth;
    if (limit <= 0) return 0;
    const center = dock.getBoundingClientRect().left + dock.clientLeft + dock.clientWidth / 2;
    const item = button.getBoundingClientRect();
    return Math.max(0, Math.min(limit, dock.scrollLeft + item.left + item.width / 2 - center));
  }

  function align(dock, smooth = false) {
    if (dock.hasAttribute("data-rd-motion") || dock.hasAttribute("data-rd-tracking")) return;
    const selected = dock.querySelector('[aria-current="page"]');
    if (!selected || !visible(selected)) return;
    const left = dockOffset(dock, selected);
    dock.scrollTo({left, behavior:smooth && !reduced.matches ? "smooth" : "auto"});
  }

  // Re-align after rotation, keyboard dismissal or a change of permissions.
  // Refreshes of the current section must leave a manually scrolled strip alone.
  const observed = new WeakSet();
  const resized = window.ResizeObserver && new ResizeObserver(entries => {
    for (const {target} of entries) align(target);
  });
  window.__rdSetActiveNavItem = (nav, selected) => {
    const previous = nav.querySelector('[aria-current="page"]');
    for (const button of nav.querySelectorAll("[data-page], [data-mw-page]")) {
      const value = button === selected ? "page" : "false";
      if (button.getAttribute("aria-current") !== value) button.setAttribute("aria-current", value);
    }
    if (!nav.matches("#rdMobileNav,#mwMasterNav")) return;
    if (selected !== previous && nav.hasAttribute("data-rd-motion")) window.__rdMobileDock?.reset();
    if (!observed.has(nav)) {
      observed.add(nav);
      resized?.observe(nav);
      new MutationObserver(records => {
        if (records.some(r => r.type === "attributes" ? r.target.hidden !== (r.oldValue !== null) :
            r.target === nav && [...r.addedNodes,...r.removedNodes].some(node => node.matches?.("button")))) align(nav);
      }).observe(nav, {childList:true, subtree:true, attributeFilter:["hidden"], attributeOldValue:true});
      nav.addEventListener("click", event => {
        if (event.target.closest('[aria-current="page"]')) align(nav, true);
      }, true);
    }
    if (selected !== previous && !nav.rdSwipeAligned) align(nav, !!previous);
  };

  function blocked() {
    return document.documentElement.hasAttribute("data-rd-keyboard-open") ||
      document.activeElement?.matches(fields) || window.getSelection()?.isCollapsed === false ||
      Math.abs((window.visualViewport?.scale ?? 1) - 1) > .01 ||
      Array.from(document.querySelectorAll(blockers)).some(node => !node.closest("[data-rd-swipe-preview]") && visible(node));
  }

  function reserved(target, screen, internal) {
    if (!internal && window.__rdPayments?.enabled() && target.closest("#rdPayments,#rdWallet")) return true;
    if (target.closest(fields + ",a,label,nav,form,[inert],[role=tablist],#calendarPanel,#rdOrdersDayPicker")) return true;
    // Wide, tappable order and dashboard cards are also swipe surfaces.
    const control = target.closest("button,summary,[role=button]");
    if (!internal && control && !control.matches(".rd-list-toggle,.master-schedule-toggle,.rd-home-metric,.rd-home-control-row,.rd-row")) return true;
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

  function moduleContext() {
    const buttons = tabs(), index = buttons.findIndex(current);
    return {buttons, index, dock:buttons[index]?.closest("nav")};
  }

  function valid(g) {
    if (g.screen.hidden || g.scope !== scope() || blocked()) return false;
    if (g.internal) return g.payment.valid() && current(g.active) && visible(g.next) && !g.next.disabled;
    return current(g.active) && tabs()[g.index + g.direction] === g.next;
  }

  // The accent is a gradient, not a color. Clip the gradient and its white
  // labels together over a stationary, dark set of labels. Both edges follow
  // the drag, including between tabs of different widths.
  function paymentHighlight(dock, active, next) {
    const strip = dock.getBoundingClientRect();
    const keyframe = button => {
      const box = button.getBoundingClientRect();
      const left = box.left - strip.left, top = box.top - strip.top;
      const inset = [top, strip.right - box.right, strip.bottom - box.bottom, left];
      return {
        clipPath:"inset(" + inset.map(n => n+"px").join(" ") + " round " + getComputedStyle(button).borderRadius + ")",
        backgroundPosition:left+"px "+top+"px",
        backgroundSize:box.width+"px "+box.height+"px"
      };
    };
    const frames = [keyframe(active),keyframe(next)];
    const overlay = document.createElement("span");
    overlay.className = "py-swipe-highlight";
    overlay.inert = true;
    overlay.setAttribute("aria-hidden","true");
    for (const button of dock.children) {
      const label = document.createElement("span");
      label.className = "py-tab";
      // The wallet can also contain a separate notification badge.
      label.textContent = button.firstChild.textContent;
      overlay.append(label);
    }
    dock.append(overlay);
    const effect = overlay.animate(frames,{duration:1000,fill:"both"});
    effect.pause();
    return [effect];
  }

  // The moving pill lives in the scrollable strip, in the same coordinate
  // system as the buttons. Never measure its position during a frame.
  function highlight(active, next, dock, crossfade) {
    const on = getComputedStyle(active), off = getComputedStyle(next);
    const color = on.color, idle = off.color;
    const timing = {duration:1000, fill:"both"};
    const effects = [];
    if (crossfade) {
      const selected = {color, backgroundColor:on.backgroundColor};
      const normal = {color:idle, backgroundColor:off.backgroundColor};
      effects.push(active.animate([selected,normal], timing), next.animate([normal,selected], timing));
    } else {
      const pill = document.createElement("span");
      pill.className = "rd-swipe-pill";
      pill.setAttribute("aria-hidden","true");
      const x = active.offsetLeft, width = active.offsetWidth;
      const dx = next.offsetLeft - x;
      Object.assign(pill.style, {left:x+"px", top:active.offsetTop+"px", width:width+"px",
        height:active.offsetHeight+"px", backgroundColor:on.backgroundColor});
      // Scrub one shared timeline for the icon and the selected surface.
      const track = [{color,backgroundColor:on.backgroundColor},
        {color,backgroundColor:off.backgroundColor,offset:.001},{color:idle,backgroundColor:off.backgroundColor}];
      const scale = next.offsetWidth / width;
      dock.append(pill);
      effects.push(active.animate(track,timing), next.animate(track,{...timing,direction:"reverse"}),
        pill.animate([{transform:"none",opacity:0},{offset:.001,opacity:1},{offset:.999,opacity:1},
          {transform:"translate3d("+dx+"px,0,0) scaleX("+scale+")",opacity:0}],timing));
    }
    for (const effect of effects) effect.pause();
    return effects;
  }

  function mount(g) {
    const {screen, active, next, dock, rect, internal, payment} = g;
    const key = internal ? payment.key(next) : page(next);
    const outgoing = internal ? payment.outgoing :
      Array.from(screen.children).filter(el => !el.matches("nav") && visible(el));
    const refold = !internal && window.__rdMobileDock?.beginSwipe(dock);
    const folding = dock.hasAttribute("data-rd-motion");
    const start = dock.scrollLeft, end = folding || internal ? start : dockOffset(dock, next);
    const title = internal ? null : document.getElementById("appTitle");
    const heading = title && {title, from:title.textContent, key,
      to:next.getAttribute("aria-label") || next.lastElementChild?.textContent.trim() || next.textContent.trim()};
    let view = internal ? payment.preview(key) : dock.rdSwipePreview?.(key);
    // At different vertical scroll positions the two strips already travel
    // with their own pages. Keep the selection intact on each of them.
    const effects = internal ? (outgoing.includes(dock) ? [] : paymentHighlight(dock, active, next))
      : highlight(active, next, dock, folding);
    if (view?.node.id === "ordersArea") {
      const orders = window.__rdOrdersWorkspace?.preview();
      view = orders ? {...view, ...orders} : null;
    }
    const panel = document.createElement("div");
    panel.dataset.rdSwipePreview = key;
    if (view && !view.scrollTop) panel.dataset.rdSwipeTop = "";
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
    screen.dataset.rdSwiping = internal ? "payments" : "module";
    if (!internal && g.scroll === 0) screen.dataset.rdSwipeStart = "";
    dock.dataset.rdTracking = "";
    if (view?.mount) view.mount(panel);
    else screen.append(panel);
    view?.restore?.();
    if (view?.scrollTop) panel.scrollTop = view.scrollTop;
    // Measure a restored offset only once, after the browser has clamped it.
    const frost = window.__rdViewportScroll.swipeFrost(g.scroll, view?.scrollTop ? panel.scrollTop : 0);
    g.preview = {view, refold, folding, panel, outgoing, marker, effects, start, end, heading, frost};
  }

  function paint(g, progress) {
    g.progress = progress;
    const {panel, outgoing, effects, start, end, heading} = g.preview;
    // Scrolling can force layout. Do it before changing the heading or panels.
    if (start !== end) g.dock.scrollLeft = start + (end - start) * progress;
    g.preview.frost?.(progress);
    if (heading) {
      const text = progress >= .5 ? heading.to : heading.from;
      if (heading.title.textContent !== text) {
        heading.title.textContent = text;
        g.active.toggleAttribute("data-rd-deselected", progress >= .5);
        g.next.toggleAttribute("data-rd-selected", progress >= .5);
        heading.title.dataset.rdDestination = progress >= .5 ? heading.key : page(g.active);
      }
    }
    const distance = g.rect.width * g.direction;
    for (const el of outgoing) el.style.translate = -progress * distance + "px";
    panel.style.translate = (1-progress) * distance + "px";
    for (const effect of effects) effect.currentTime = progress * 1000;
  }

  function unmount(g, commit = false) {
    if (!g.preview) return;
    const {view, panel, outgoing, marker, start, end, heading} = g.preview;
    g.preview.frost?.(commit ? 1 : 0);
    if (start !== end) g.dock.scrollLeft = commit ? end : start;
    if (heading) {
      delete heading.title.dataset.rdDestination;
      delete g.active.dataset.rdDeselected;
      delete g.next.dataset.rdSelected;
      if (!commit && current(g.active) && heading.title.textContent === heading.to) heading.title.textContent = heading.from;
    }
    delete g.dock.dataset.rdTracking;
    g.dock.querySelector(".rd-swipe-pill,.py-swipe-highlight")?.remove();
    for (const el of outgoing) el.style.removeProperty("translate");
    if (marker.parentNode) marker.replaceWith(view.node);
    view?.cleanup?.();
    panel.remove();
    delete g.screen.dataset.rdSwipeStart;
    delete g.screen.dataset.rdSwiping;
    if (!commit && g.preview.refold) g.preview.refold();
    g.preview = null;
  }

  function releaseEffects(preview) {
    if (!preview) return;
    for (const effect of preview.effects) effect.cancel();
  }

  function finish(commit = false) {
    const g = gesture;
    if (!g) return;
    gesture = null;
    g.resume?.();
    cancelAnimationFrame(g.frame);

    const preview = g.preview;
    commit = commit && valid(g);
    unmount(g, commit);
    try {
      if (!commit) return;
      const view = preview?.view;
      if (g.internal) return g.payment.commit(g.payment.key(g.next), view);
      g.dock.rdSwipeFromScroll = g.scroll;
      g.dock.rdSwipeAligned = preview && !preview.folding;
      if (view) g.dock.rdSwipeCommit = view.node;
      g.next.click();
      if (current(g.next)) view?.restore?.();
      else if (preview) g.dock.scrollLeft = preview.start;
    } finally {
      if (commit && current(g.active)) preview?.frost?.(0);
      if (g.dock) {
        delete g.dock.rdSwipeFromScroll;
        delete g.dock.rdSwipeAligned;
        delete g.dock.rdSwipeCommit;
      }
      // Hand the colors back to CSS only after the dock has updated aria-current.
      releaseEffects(preview);
    }
  }

  // Every input updates the logical offset. The release flush is synchronous:
  // changedTouches can be the first (or the only) sample for this frame.
  function draw(g, now) {
    g.frame = 0;
    if (g !== gesture || !g.next || reduced.matches) return;
    if (!g.preview) {
      if (!valid(g)) return finish();
      mount(g);
    }
    if (g.pending !== g.progress) {
      paint(g, g.pending);
      g.paintedAt = now;
    }
  }

  function settle(commit, speed = 0) {
    const g = gesture;
    if (!g?.next || reduced.matches) return finish(commit);
    cancelAnimationFrame(g.frame);
    const lastFrame = g.paintedAt;
    const tail = Math.abs(g.pending - g.progress) * g.rect.width;
    draw(g);
    if (gesture !== g) return;
    g.settling = true;
    g.commit = commit;
    const from = g.progress, to = commit ? 1 : 0;
    const remaining = Math.abs(to - from) * g.rect.width;
    if (remaining < .5) return finish(commit);
    // Monotone cubic Hermite. Match release velocity where possible and
    // arrive at rest. Limit the initial tangent so it never overshoots.
    const velocity = Math.max(0, commit ? speed : -speed);
    const duration = Math.max(90, Math.min(150 + 135 * remaining / g.rect.width,
      3 * remaining / Math.max(velocity,.01)));
    // At 1.5 the cubic starts with zero acceleration. Fast releases decelerate
    // immediately. A release from rest can still ease into the return.
    const minimum = Math.min(1.5, .6 + velocity * 1.6);
    const tangent = Math.min(3, Math.max(minimum, velocity * duration / remaining));
    const initialSpeed = tangent * remaining / duration;
    let start;
    function tick(now) {
      if (gesture !== g || !g.settling) return;
      if (start === undefined) {
        // Continue from the last displayed frame. A final delta in touchend
        // has already covered part (or all) of this frame's distance. Never
        // advance a cold mount, a pause, or a long gap by a guessed frame.
        const dt = now - lastFrame;
        const advance = velocity && dt > 0 && dt < 35 ? Math.max(0, dt - tail / initialSpeed) : 0;
        start = now - advance;
      }
      const t = (now - start) / duration;
      if (t >= 1) return finish(commit);
      if (t > 0) paint(g, to + (from - to) * (1 - t) ** 2 * (1 + (2 - tangent) * t));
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
    const screen = event.target.closest?.("#appScreen,#helperScreen");
    if (event.touches.length !== 1) return finish();
    if (!screen || dismissingMenu || event.defaultPrevented) return;
    const {identifier, clientX:x, clientY:y} = event.touches[0];
    const payment = window.__rdPayments?.swipeContext?.(event.target);
    // Reserve both edges for native history gestures.
    if (x < 28 || x > innerWidth - 28 || reserved(event.target, screen, payment) || blocked()) return;
    const sample = {identifier, x, y, start:event.timeStamp, scroll:screen.scrollTop,
      lastX:x, lastTime:event.timeStamp, speed:0, locked:false};
    const g = gesture;
    if (g?.settling && g.screen === screen && valid(g)) {
      cancelAnimationFrame(g.frame);
      Object.assign(g, sample, {frame:0, settling:false, interrupted:true, paintedAt:undefined, pending:g.progress,
        origin:-g.direction * g.progress * g.rect.width});
      return;
    }
    finish();
    // Inside payments only measure the global dock if we cross a boundary.
    const global = payment ? null : moduleContext();
    if (global && (global.index < 0 || global.buttons.length < 2)) return;
    gesture = {...sample, screen, global,
      payment, scope:scope(), origin:0, frame:0};
  }, passive);

  function track(g, event, finger) {
    if (!finger || finger.identifier !== g.identifier || event.defaultPrevented ||
        !Number.isFinite(finger.clientX)) return false;
    const dx = finger.clientX - g.x, dy = Math.abs(finger.clientY - g.y);
    if (!g.locked) {
      if (Math.abs(g.screen.scrollTop - g.scroll) > 2 || dy >= 8 && Math.abs(dx) <= dy * 1.4) return false;
      if (Math.abs(dx) < 8) return true;
      g.locked = true;
      g.interrupted = false;
      g.rect ||= g.screen.getBoundingClientRect();
      window.__rdMobileDock?.stop();
    }
    const dt = event.timeStamp - g.lastTime, delta = finger.clientX - g.lastX;
    if (dt > 95) g.speed = 0;
    else if (dt > 0 && delta) {
      const velocity = delta / dt;
      // Filter jitter without carrying momentum through a reversal.
      const weight = event.type === "touchend" && dt < 30 ? .3 : .65;
      g.speed = velocity * g.speed > 0 ? g.speed + weight * (velocity - g.speed) : velocity;
    }
    if (delta) {
      g.lastX = finger.clientX;
      g.lastTime = event.timeStamp;
    }
    const offset = g.origin + dx;
    const direction = -Math.sign(offset);
    if (direction !== g.direction) {
      releaseEffects(g.preview);
      unmount(g);
      const p = g.payment;
      g.internal = !!(p && p.buttons[p.index + direction]);
      const {buttons,index,dock} = g.internal ? p : (g.global ||= moduleContext());
      Object.assign(g, {direction, index, dock, active:buttons[index],
        next:index >= 0 && direction && buttons[index + direction], progress:null, paintedAt:undefined});
    }
    g.pending = Math.min(1, Math.abs(offset) / g.rect.width);
    return true;
  }

  function abort(g) {
    if (g.interrupted) settle(g.commit);
    else finish();
  }

  document.addEventListener("touchmove", event => {
    const g = gesture;
    if (!g || g.settling || event.timeStamp < g.start) return;
    if (event.touches.length !== 1 || !track(g, event, event.touches[0])) return abort(g);
    if (!g.locked || !g.next) return;
    if (event.cancelable) event.preventDefault();
    if (!reduced.matches && !g.frame) g.frame = requestAnimationFrame(now => draw(g, now));
  }, {passive:false});

  document.addEventListener("touchend", event => {
    const g = gesture;
    if (!g || g.settling || event.timeStamp < g.start) return;
    const finger = event.changedTouches?.[0];
    if (event.touches.length || event.defaultPrevented) return abort(g);
    if (finger && Number.isFinite(finger.clientX)) {
      if (!track(g, event, finger)) return abort(g);
    } else if (event.timeStamp - g.lastTime > 95) g.speed = 0;
    if (g.interrupted && event.cancelable) event.preventDefault();
    if (!g.locked || !g.next) return abort(g);
    const distance = g.pending * g.rect.width, speed = -g.direction * g.speed;
    const commit = speed > -.45 && (g.pending >= .35 || (distance >= 28 && speed >= .55));
    if (event.cancelable) event.preventDefault();
    settle(commit, speed);
  }, {passive:false});
  document.addEventListener("touchcancel", () => {
    if (gesture && !gesture.settling) settle(false);
  }, passive);
  const cancel = () => finish();
  window.__rdModuleSwipeActive = () => !!gesture;
  window.__rdAfterSwipe = () => {
    const g = gesture;
    if (g?.locked || g?.interrupted) return g.done ||= new Promise(resolve => { g.resume = resolve; });
  };
  reduced.addEventListener("change", cancel);
  window.__rdCancelModuleSwipe = cancel;
  window.addEventListener("pagehide", cancel);
  window.addEventListener("resize", cancel);
  document.addEventListener("visibilitychange", cancel);
})();
