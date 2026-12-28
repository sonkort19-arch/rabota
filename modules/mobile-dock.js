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
  let last = 0, distance = 0, scroller = null, width = innerWidth;

  function stop() {
    cancelAnimationFrame(frame);
    frame = momentum = distance = 0;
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
    nav.removeAttribute("data-rd-motion");
    for (const key of ["slot", "x", "shift", "glyph"]) nav.style.removeProperty("--rd-fold-" + key);
    motion = null;
  }

  function reset() {
    stop();
    release();
  }

  function expand() {
    if (!motion?.compact) return;
    motion.compact = false;
    label(motion, false);
    motion.nav.removeAttribute("data-rd-compact");
    if (reduced.matches) release();
    else motion.timer = setTimeout(release, 340);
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
      motion = {screen, nav, button, observer, name, action};
      nav.style.setProperty("--rd-fold-slot", item.width + "px");
      nav.style.setProperty("--rd-fold-x", box.left + (box.width - box.height) / 2 + "px");
      nav.style.setProperty("--rd-fold-shift", box.left + box.height / 2 - center + "px");
      nav.style.setProperty("--rd-fold-glyph", center - icon.left - icon.width / 2 + "px");
      nav.setAttribute("data-rd-motion", "");
    }
    clearTimeout(motion.timer);
    motion.compact = true;
    label(motion, true);
    motion.nav.setAttribute("data-rd-compact", "");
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
    if (node !== scroller) {
      stop();
      scroller = node;
    }
    if (!momentum) last = Math.max(0, Math.min(node.scrollTop, node.scrollHeight - node.clientHeight));
  }

  document.addEventListener("touchstart", event => {
    const node = event.touches.length === 1 && workspace(event);
    if (!node) return stop();
    momentum = 0;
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
    if (performance.now() > momentum) momentum = 0;
    begin(node);
    momentum = performance.now() + 180;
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
    if (!finger) momentum = performance.now() + 180;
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
    if (!finger?.vertical && performance.now() > momentum) {
      if (event.target.scrollTop <= 1) expand();
      distance = 0;
      return;
    }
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
  window.__rdMobileDock = {reset, stop};
})();
