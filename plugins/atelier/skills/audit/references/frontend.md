# Frontend architecture lens

Judge whether the frontend has clean state ownership, honest wire contracts and
low-maintenance UI structure against the global contract's "Cleanest solution"
and "Code" sections. Run whenever the audited repository ships a browser UI
(Svelte, TypeScript/JavaScript, CSS).

Hand-offs: depth.md, ownership.md, deadweight.md, runtime.md.

## Procedure

1. Inventory the frontend tree: entry points, routes/pages, stores/services,
   wire/API clients, generated vs hand-written types, and stylesheets. Note the
   largest files and any frontend entries in `quality/baseline.toml`.
2. Trace one primary user flow end-to-end (UI interaction -> state owner ->
   transport/wire -> server contract -> reactive update).
3. Check every item below against actual source lines; refute before reporting.

## Checklist

- **State ownership and god stores:** Each store or service owns one cohesive
  domain concern. Flag monolithic stores or player/session services that mix
  transport, timers, media/DOM listeners, business rules and UI overlay state,
  or mirror server truth in parallel client caches that can drift.
- **Wire contract honesty:** Types crossing the server boundary come from a
  single generated or shared schema where the stack supports it. Flag
  hand-written TypeScript interfaces restating backend shapes, untyped
  `Record<string, unknown>` / `any` payloads, or scattered literal event, route
  and status strings that duplicate backend enums.
- **Effects, listeners and lifecycle hygiene:** Reactive effects, WebSocket/DOM
  event listeners and timers have one clear owner and symmetrical teardown. Flag
  high-complexity listener hubs, cascading effects that synchronize derived
  state imperatively instead of deriving it, and DOM/timing workarounds.
- **Component depth and boundary leakage:** View components stay thin over
  their state owner. Flag components that reach directly into `fetch`,
  WebSockets, `localStorage`, URL parsing or domain branching that belongs in a
  shared client owner.
- **Styling and design-system reuse:** Check for monolithic stylesheets, copied
  CSS/tokens that duplicate the fleet `design` package, and dead selectors left
  behind after UI redesigns.

## Output

Emit finding records (`frontend/<check>`). Severity: `HIGH` state/wire drift
or lifecycle leaks that break user flows; `MEDIUM` god stores, hand-written
wire copies, monolithic CSS or leaky component boundaries that make future UI
changes costly.
