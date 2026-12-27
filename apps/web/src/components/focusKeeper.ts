/**
 * Keeps the keyboard and screen-reader focus on the screen when what had it goes away: a card
 * that was answered, a button that turned into another. The page notes where each piece was
 * when it is taken out, so the focus goes to what is there now, or to the nearest control, or
 * to the title of the screen. A screen that knows a better place just focuses it: this only
 * acts when the focus would be left on <body>.
 */

/** Where a piece of the page was when it was taken out. */
interface Place {
  parent: Node;
  prev: Node | null;
}

const places = new WeakMap<Node, Place>();

/** What a screen or a sheet is made of: a search for a neighbour never leaves it. */
const REGION =
  '[role="dialog"], [role="alertdialog"], .settings-page, .screen, main, .snacks, .app, body';
/**
 * Never a field (a phone would open its keyboard), what deletes (Enter may still be down) nor
 * the skip link (it shows while it has the focus, and covers what is under it).
 */
const NEAR = "button:not(.danger, .scrim), a[href]:not(.skip-link), summary";

/** Whether `el` can hold the focus now: on the page, shown, enabled and not behind a sheet. */
export function usable(el: HTMLElement | null | undefined): el is HTMLElement {
  if (!el?.isConnected || el === document.body) return false;
  if (el.matches(":disabled") || el.closest("[inert], [hidden]")) return false;
  return typeof el.checkVisibility !== "function" || el.checkVisibility();
}

const reachable = (el: HTMLElement) =>
  usable(el) && el.tabIndex >= 0 && !el.closest('[aria-hidden="true"]');

function rootOf(node: Node): Node {
  let top = node;
  while (top.parentNode) top = top.parentNode;
  return top;
}

/** The sibling before the place that is still there: several may have gone together. */
function stillBefore({ parent, prev }: Place): Node | null {
  let at = prev;
  while (at && at.parentNode !== parent) at = places.get(at)?.prev ?? null;
  return at;
}

/** Where `el` was, on what is still on the page. */
function placeOf(el: Node): Place | undefined {
  if (el.isConnected) {
    const covered = el instanceof Element ? (el.closest("[hidden], [inert]") ?? el) : el;
    return covered.parentNode ? { parent: covered.parentNode, prev: covered } : undefined;
  }
  let place = places.get(rootOf(el));
  while (place && !place.parent.isConnected) place = places.get(rootOf(place.parent));
  return place && { parent: place.parent, prev: stillBefore(place) };
}

/** The first control after `prev` inside `parent`, or the last one before it. */
function neighbour(parent: Element, prev: Node | null): HTMLElement | undefined {
  const all = [...parent.querySelectorAll<HTMLElement>(NEAR)].filter(reachable);
  const after = (el: HTMLElement) =>
    !prev ||
    (!prev.contains(el) &&
      (prev.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0);
  return all.find(after) ?? all.at(-1);
}

/** The title of the sheet or the screen `from` is in, or of the one in front; without one, itself. */
function title(from: Element | null): HTMLElement | null {
  const region = from?.closest(REGION);
  const root = region && !region.matches(".snacks, .app, body") ? region : document;
  const to =
    [...root.querySelectorAll<HTMLElement>("h1, h2")].find(usable) ??
    [...root.querySelectorAll<HTMLElement>('[role="dialog"], main')].findLast(usable);
  if (!to) return null;
  if (!to.hasAttribute("tabindex")) to.tabIndex = -1;
  return to;
}

/** What is now where `el` was: its replacement, the nearest control or the screen's title. */
export function nearTo(el: Node | null): HTMLElement | null {
  note(observer?.takeRecords() ?? []);
  const place = el ? placeOf(el) : undefined;
  let at = place?.parent instanceof Element ? place.parent : null;
  let prev = place?.prev ?? null;
  // Above a whole screen (the sign-in one gave way to the app) there are no neighbours.
  while (at && !at.matches(REGION) && !at.querySelector("main")) {
    const near = neighbour(at, prev);
    if (near) return near;
    prev = at;
    at = at.parentElement;
  }
  return title(at) ?? title(null);
}

function note(records: readonly MutationRecord[]) {
  for (const r of records) {
    for (const gone of r.removedNodes) {
      places.set(gone, { parent: r.target, prev: r.previousSibling });
    }
  }
}

/** The last thing that had the focus, until the person leaves it. */
let held: HTMLElement | null = null;
let frame = 0;

/** Gone, hidden or covered while it had the focus, and nothing else took it. */
function lost(): boolean {
  if (!held || (held.isConnected && !held.closest("[inert], [hidden]"))) return false;
  const active = document.activeElement;
  return active === null || active === document.body || active === held;
}

/** After what the screen itself does with the focus: only what nobody placed is placed here. */
function restore() {
  if (!lost()) return;
  const to = nearTo(held);
  held = null;
  to?.focus();
}

function check() {
  if (!lost()) return;
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(restore);
}

let observer: MutationObserver | null = null;
if (typeof document !== "undefined") {
  document.addEventListener("focusin", (e) => {
    held = e.target instanceof HTMLElement ? e.target : null;
  });
  document.addEventListener("focusout", (e) => {
    const from = e.target;
    // Told apart once the page is done changing: a control that goes may say so on its way out.
    queueMicrotask(() => {
      if (from !== held || document.activeElement === held) return;
      if (usable(held)) held = null;
      else check();
    });
  });
  observer = new MutationObserver((records) => {
    note(records);
    check();
  });
  observer.observe(document, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["hidden", "inert"],
  });
}
