/* One gesture state for the visible mobile dock. The actual buttons remain
   in their role-specific order, including when a module swipe is in progress. */
"use strict";
(() => {
  const mobile = matchMedia("(max-width:790px), (pointer:coarse) and (orientation:landscape) and (max-height:500px)");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const docks = "#rdMobileNav,#mwMasterNav,.rd-helper-nav";
  const screens = "#appScreen,#helperScreen";
  const passive = {passive:true, capture:true};
  const down = 40, up = 20;
  let motion = null, finger = null, frame = 0, momentum = 0;
  let awaitingScroll = false;
  let last = 0, distance = 0, scroller = null, width = innerWidth;

  function stop() {
    cancelAnimationFrame(frame);
    frame = momentum = distance = 0;
    awaitingScroll = false;
    finger = scroller = null;
  }

  function label({button, name, action}, compact) {
    if (compact) {
      button.setAttribute("aria-label", action);
    } else if (button.getAttribute("aria-label") === action) {
      if (name === null) button.removeAttribute("aria-label");
      else button.setAttribute("aria-label", name);
    }
  }

  function release() {
    if (!motion) return;
    const {nav, timer, observer} = motion;
    clearTimeout(timer);
    observer.disconnect();
    label(motion, false);
    nav.removeAttribute("data-rd-compact");
    nav.removeAttribute("data-rd-circle");
    nav.removeAttribute("data-rd-motion");
    for (const key of ["slot", "x", "shift", "glyph", "return"]) nav.style.removeProperty("--rd-fold-" + key);
    motion = null;
  }

  function reset() {
    stop();
    release();
  }

  function animate(compact) {
    const state = motion;
    const {nav, reveal} = state;
    clearTimeout(state.timer);
    // Prime the mask only at rest. Mid-flight reversals start from the exact
    // interpolated frame, without resetting any running transition.
    if (state.compact == null || nav.hasAttribute("data-rd-circle")) {
      nav.removeAttribute("data-rd-circle");
      if (!reduced.matches) void nav.offsetWidth;
    }
    if (!compact && reveal) nav.style.setProperty("--rd-fold-return", reveal.shift + "px");
    state.compact = compact;
    label(state, compact);
    nav.toggleAttribute("data-rd-compact", compact);

    function finish() {
      if (motion !== state || state.compact !== compact) return;
      clearTimeout(state.timer);
      if (compact) nav.setAttribute("data-rd-circle", "");
      else {
        release();
        if (reveal) nav.scrollTo({left:reveal.left, behavior:"instant"});
      }
    }
    if (reduced.matches) return finish();
    // A canceled transition belongs to the previous direction.
    const slide = nav.getAnimations?.().find(a => a.transitionProperty === "transform");
    state.timer = setTimeout(finish, 360);
    slide?.finished.then(finish, () => {});
  }

  function expand() {
    if (motion?.compact) animate(false);
  }

  // A horizontal drag takes over from vertical momentum. Reveal the strip
  // using its current mask, and fold it back if the transition is cancelled.
  function beginSwipe(nav) {
    stop();
    if (!motion?.compact || motion.nav !== nav) return;
    const {screen,button} = motion;
    expand();
    return () => {
      if (!screen.hidden && button.isConnected && button.getAttribute("aria-current") === "page" &&
          !document.documentElement.hasAttribute("data-rd-keyboard-open")) collapse(screen);
    };
  }

  function collapse(screen) {
    if (motion?.compact) return;
    if (!motion) {
      const nav = screen.id === "helperScreen" ? screen.querySelector(".rd-helper-nav") :
        document.getElementById(document.body.dataset.rdRole === "master" ? "mwMasterNav" : "rdMobileNav");
      const button = nav?.querySelector('button[aria-current="page"]:not([hidden]):not(:disabled)');
      if (!button) return;
      // Stop any in-flight horizontal alignment before taking the snapshot.
      nav.scrollTo({left:nav.scrollLeft, behavior:"instant"});
      // Read once on entering motion. Freeze the track size so that changing
      // the glass surface cannot reflow the buttons or resize their SVGs.
      const box = nav.getBoundingClientRect(), item = button.getBoundingClientRect();
      if (!item.width || !box.width) return;
      const icon = button.firstElementChild.getBoundingClientRect();
      const center = item.left + item.width / 2;
      // Preserve a manually scrolled strip unless it hides the selection.
      // Animate to its snap point and commit scrollLeft only after opening.
      let reveal;
      if (item.left < box.left || item.right > box.right) {
        const left = Math.max(0, Math.min(nav.scrollWidth - nav.clientWidth,
          nav.scrollLeft + center - box.left - box.width / 2));
        reveal = {left, shift:nav.scrollLeft - left};
      }
      const name = button.getAttribute("aria-label");
      const action = "Раскрыть меню · " + (name || button.lastElementChild.textContent.trim());
      const observer = new MutationObserver(records => {
        if (!nav.isConnected || nav.hidden || button.hidden || button.disabled ||
            button.getAttribute("aria-current") !== "page" || !nav.contains(button) ||
            (motion.compact && button.getAttribute("aria-label") !== action) ||
            records.some(r => r.target === nav && r.type === "childList" ||
              r.target.parentNode === nav && r.attributeName === "hidden" && r.target.hidden !== (r.oldValue !== null))) reset();
      });
      observer.observe(nav, {subtree:true, childList:true, attributeOldValue:true,
        attributeFilter:["hidden","disabled","aria-current","aria-label"]});
      motion = {screen, nav, button, observer, name, action, reveal};
      nav.style.setProperty("--rd-fold-slot", item.width + "px");
      nav.style.setProperty("--rd-fold-x", box.left + (box.width - box.height) / 2 + "px");
      nav.style.setProperty("--rd-fold-shift", box.left + box.height / 2 - center + "px");
      nav.style.setProperty("--rd-fold-glyph", center - icon.left - icon.width / 2 + "px");
      nav.setAttribute("data-rd-motion", "");
    }
    animate(true);
  }

  // Scroll events alone cannot distinguish restoration from finger momentum.
  // Arm only on a vertical gesture on the workspace, never on a nested panel.
  function workspace(event) {
    if (!mobile.matches || document.documentElement.hasAttribute("data-rd-keyboard-open") ||
        Math.abs((window.visualViewport?.scale ?? 1) - 1) > .01 ||
        event.target.closest?.("nav,dialog,[role=dialog],input,textarea,select,[contenteditable]")) return null;
    return event.target.closest?.(screens);
  }

  function begin(node) {
    stop();
    scroller = node;
    last = Math.max(0, Math.min(node.scrollTop, node.scrollHeight - node.clientHeight));
  }

  document.addEventListener("touchstart", event => {
    const node = event.touches.length === 1 && workspace(event);
    if (!node) return stop();
    begin(node);
    const {clientX:x, clientY:y} = event.touches[0];
    finger = {x, y};
  }, passive);
  document.addEventListener("touchmove", event => {
    if (!finger) return;
    if (event.touches.length !== 1) return stop();
    if (finger.vertical) return;
    const point = event.touches[0];
    const dx = Math.abs(point.clientX - finger.x), dy = Math.abs(point.clientY - finger.y);
    if (Math.max(dx,dy) < 5) return;
    if (dx >= dy) return stop();
    finger.vertical = true;
    awaitingScroll = true;
  }, passive);
  function lift() {
    if (finger?.vertical) momentum = performance.now() + 220;
    finger = null;
  }
  document.addEventListener("touchend", lift, passive);
  document.addEventListener("touchcancel", lift, passive);
  document.addEventListener("wheel", event => {
    const node = workspace(event);
    if (!node || event.ctrlKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return stop();
    if (node !== scroller || finger || performance.now() > momentum) begin(node);
    awaitingScroll = true;
    momentum = performance.now() + 300;
  }, passive);

  function sample() {
    frame = 0;
    const node = scroller;
    if (!node || node.hidden || node.hasAttribute("data-rd-swiping") ||
        document.documentElement.hasAttribute("data-rd-keyboard-open")) return stop();
    // Clamp elastic offsets at both boundaries before accumulating distance.
    const y = Math.max(0, Math.min(node.scrollTop, node.scrollHeight - node.clientHeight));
    const delta = y - last;
    last = y;
    if (y <= 1) {
      distance = 0;
      return expand();
    }
    if (!delta) return;
    if (!finger) momentum = Math.max(momentum, performance.now() + 180);
    if (delta * distance < 0) distance = 0;
    distance += delta;
    if (distance >= down || distance <= -up) {
      if (distance >= down) collapse(node);
      else expand();
      distance = 0;
    }
  }

  function scroll(event) {
    if (event.target !== scroller) {
      if (motion?.screen === event.target && event.target.scrollTop <= 1) expand();
      return;
    }
    // A busy browser can dispatch the first scroll long after the input.
    // The inertia timeout only applies once that first event was consumed.
    if (!awaitingScroll && !finger?.vertical && performance.now() > momentum) {
      if (event.target.scrollTop <= 1) expand();
      distance = 0;
      return;
    }
    awaitingScroll = false;
    if (!frame) frame = requestAnimationFrame(sample);
  }

  for (const node of document.querySelectorAll(screens))
    node.addEventListener("scroll", scroll, {passive:true});

  document.addEventListener("click", event => {
    if (!motion?.compact || event.target.closest?.(docks) !== motion.nav) return;
    // A module swipe commits through a synthetic click on the adjacent button.
    const target = event.target.closest("button");
    if (!event.isTrusted && target && target !== motion.button) return;
    event.preventDefault();
    event.stopPropagation();
    stop();
    expand();
  }, true);
  document.addEventListener("focusin", event => {
    if (event.target.closest?.("input,textarea,select,[contenteditable],dialog,[role=dialog]")) reset();
  }, passive);
  // Safari hides the address bar during a vertical gesture, changing only height.
  window.addEventListener("resize", () => {
    if (width !== innerWidth) reset();
    width = innerWidth;
  });
  window.addEventListener("pagehide", reset);
  document.addEventListener("visibilitychange", reset);
  mobile.addEventListener("change", reset);
  reduced.addEventListener("change", reset);
  window.__rdMobileDock = {reset, stop, beginSwipe};
})();
