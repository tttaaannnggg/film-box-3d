// Views and the router, shared by both pages. A page is a set of views (screen states); exactly one is current.
//
// View interface (see docs/architecture.md):
//   id, depth                    kind of view; depth orders them (going deeper = inspecting: a new history entry)
//   enter(from, ctx), exit(to, ctx)   becoming / no longer the current view (load assets, controls ...)
//   items()                      the selectable items of the view (descriptors, see label.js and the docs)
//   focused()                    the item in focus
//   focus(item)                  the same view focused on another item (browse)
//   onSelect(item)               the view that selecting (tapping / Enter) `item` leads to, or null
//   parent()                     the view one level up (back), or null
//   url()                        URLSearchParams of this view
//   framing(item?)               world Box3 the camera keeps in view
//
// The router maps URL <-> view and keeps the history: going deeper pushes an entry (marked, so that back() can pop
// it instead of stacking a new one), everything else replaces the current one (also after the browser's
// back/forward, which go to resolve(location)). A transition runs from.exit(to) -> hooks.transition(from, to) ->
// to.enter(from) -> history -> hooks.after(from, to); ctx carries the caller's options ({ immediate, ... }).
export function createRouter({ resolve, key = 'view', keep = [], hooks = {} }) {
  const params = new URLSearchParams(location.search);
  const pushState = history.pushState.bind(history);
  let current = null;

  const href = (view) => {
    const q = view.url();
    for (const k of keep) if (params.has(k)) q.set(k, params.get(k));
    return `?${q}`;
  };

  const router = {
    get view() {
      return current;
    },
    // make `to` current; opts: { immediate, history: 'push' | 'replace' (default: push when going deeper), ... }
    go(to, opts = {}) {
      if (!to) return;
      const from = current;
      const ctx = { ...opts };
      from?.exit(to, ctx);
      hooks.transition?.(from, to, ctx);
      to.enter(from, ctx);
      current = to;
      const push = (opts.history ?? (from && to.depth > from.depth ? 'push' : 'replace')) === 'push';
      if (push) pushState({ [key]: true }, '', href(to));
      else history.replaceState(history.state, '', href(to));
      hooks.after?.(from, to, ctx);
    },
    // one level up: pops our own history entry if there is one, else replaces
    back() {
      const up = current?.parent();
      if (!up) return;
      if (history.state?.[key]) history.back();
      else router.go(up, { history: 'replace' });
    },
    // the URL (query) of the current view
    href: () => href(current),
    // the current view's state changed without a transition (a slider, the camera): the URL follows
    sync() {
      if (current) history.replaceState(history.state, '', href(current));
    },
    start(opts = {}) {
      router.go(resolve(location), { history: 'replace', ...opts });
    },
  };
  addEventListener('popstate', () => router.go(resolve(location), { history: 'replace' }));
  return router;
}
