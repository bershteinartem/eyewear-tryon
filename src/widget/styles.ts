/**
 * Widget styles (Shadow DOM). Host sites theme it with a few custom properties set on
 * the <eyewear-tryon> element or :root:
 *   --eyewear-accent, --eyewear-accent-ink, --eyewear-font, --eyewear-radius, --eyewear-z
 */
export const STYLES = /* css */ `
:host { all: initial; }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
button { font: inherit; color: inherit; }

.trigger {
  font-family: var(--eyewear-font, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif);
  display: inline-flex; align-items: center; gap: 0.5rem;
  min-height: 44px; padding: 0 1.125rem;
  border: 1px solid var(--ewt-accent); border-radius: 999px;
  background: var(--ewt-surface); color: var(--ewt-accent);
  font-size: 0.9375rem; font-weight: 600; cursor: pointer;
  transition: transform 160ms var(--ease-out), background-color 160ms ease;
}
.trigger:active { transform: scale(0.97); }
@media (hover: hover) and (pointer: fine) { .trigger:hover { background: var(--ewt-accent-soft); } }
.trigger svg { width: 1.25rem; height: 1.25rem; }

:host, .root {
  --ewt-accent: var(--eyewear-accent, oklch(0.48 0.13 130));
  --ewt-accent-ink: var(--eyewear-accent-ink, oklch(0.99 0 0));
  --ewt-accent-soft: color-mix(in oklch, var(--ewt-accent) 10%, white);
  --ewt-surface: oklch(1 0 0);
  --ewt-surface-2: oklch(0.965 0.004 130);
  --ewt-line: oklch(0.9 0.005 130);
  --ewt-ink: oklch(0.21 0.01 130);
  --ewt-muted: oklch(0.44 0.012 130);
  --ewt-scrim: oklch(0.17 0.008 130 / 0.66);
  --ewt-on-scrim: oklch(0.99 0 0);
  --ewt-danger: oklch(0.52 0.17 27);
  --ewt-radius: var(--eyewear-radius, 14px);
  --ease-out: cubic-bezier(0.23, 1, 0.32, 1);
  --ease-drawer: cubic-bezier(0.32, 0.72, 0, 1);
}

.root {
  position: fixed; inset: 0; z-index: var(--eyewear-z, 2147483000);
  display: grid; place-items: center;
  background: oklch(0.12 0.005 130 / 0.72);
  font-family: var(--eyewear-font, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif);
  color: var(--ewt-ink); font-size: 0.9375rem; line-height: 1.45;
  -webkit-font-smoothing: antialiased; -webkit-tap-highlight-color: transparent;
  opacity: 1; transition: opacity 200ms var(--ease-out);
}
.root[hidden] { display: none; }
.root.closing { opacity: 0; }
@starting-style { .root { opacity: 0; } }

.app {
  position: relative; display: flex; flex-direction: column; overflow: hidden;
  width: 100%; height: 100%; background: oklch(0.14 0.005 130);
}
@media (min-width: 900px) {
  .app { width: min(1180px, 94%); height: min(820px, 92%); border-radius: var(--ewt-radius); flex-direction: row; }
}

/* stage: camera + 3D */
.stage { position: relative; flex: 1 1 auto; min-height: 0; overflow: hidden; background: oklch(0.14 0.005 130); }
.stage canvas.gl { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
.stage.mirror canvas.gl { transform: scaleX(-1); }
.stage .shade { position: absolute; inset: 0; pointer-events: none; }

.topbar {
  position: absolute; z-index: 3; left: 0; right: 0; top: 0;
  display: flex; align-items: center; justify-content: space-between; gap: 0.5rem;
  padding: max(0.75rem, env(safe-area-inset-top)) 0.75rem 0.75rem;
  pointer-events: none;
}
.topbar > * { pointer-events: auto; }
.topbar .group { display: flex; gap: 0.5rem; }

.icon-btn {
  display: inline-grid; place-items: center; width: 44px; height: 44px;
  border: 0; border-radius: 999px; background: var(--ewt-scrim); color: var(--ewt-on-scrim);
  cursor: pointer; transition: transform 160ms var(--ease-out), background-color 160ms ease;
}
.icon-btn svg { width: 1.25rem; height: 1.25rem; }
.icon-btn:active { transform: scale(0.94); }
.icon-btn:focus-visible, .btn:focus-visible, .chip:focus-visible, .frame:focus-visible, .swatch:focus-visible, .pill:focus-visible {
  outline: 2px solid var(--ewt-accent); outline-offset: 2px;
}
.icon-btn[aria-pressed="true"] { background: var(--ewt-surface); color: var(--ewt-ink); }

.pill {
  display: inline-flex; align-items: center; gap: 0.375rem; min-height: 36px; padding: 0 0.875rem;
  border: 0; border-radius: 999px; background: var(--ewt-scrim); color: var(--ewt-on-scrim);
  font-size: 0.8125rem; font-weight: 600; cursor: pointer;
}

/* calibration guide */
.guide { position: absolute; inset: 0; z-index: 2; pointer-events: none; display: grid; place-items: center; }
.guide svg { width: min(62%, 300px); height: auto; overflow: visible; }
.guide .track { fill: none; stroke: oklch(1 0 0 / 0.55); stroke-width: 2; stroke-dasharray: 3 6; }
.guide .progress { fill: none; stroke: var(--ewt-accent); stroke-width: 4; stroke-linecap: round;
  stroke-dasharray: 0 100; transition: stroke-dasharray 200ms linear; }
.hint {
  position: absolute; z-index: 3; left: 50%; bottom: 1.25rem; transform: translateX(-50%);
  max-width: calc(100% - 2rem); padding: 0.625rem 1rem; border-radius: 999px;
  background: var(--ewt-scrim); color: var(--ewt-on-scrim); font-size: 0.9375rem; font-weight: 600;
  text-align: center; text-wrap: balance;
}

/* panel / dock */
.dock {
  position: relative; z-index: 4; flex: 0 0 auto; display: flex; flex-direction: column; gap: 0.75rem;
  padding: 0.875rem 0 max(0.875rem, env(safe-area-inset-bottom));
  background: var(--ewt-surface); border-radius: var(--ewt-radius) var(--ewt-radius) 0 0;
}
@media (min-width: 900px) {
  .dock { width: 380px; border-radius: 0; padding: 1.25rem 0; overflow: auto; }
}
.row { display: flex; flex-wrap: wrap; align-items: center; gap: 0.375rem 0.75rem; padding: 0 1rem; }
.row.between { justify-content: space-between; }
.row.between:has(> :not([hidden]):not(:empty)) { min-height: 36px; }
.row.between:not(:has(> .face-chip:not([hidden]))):not(:has(> .size-note:not(:empty))) { display: none; }

.face-chip {
  display: inline-flex; align-items: center; gap: 0.5rem; min-height: 36px; padding: 0 0.75rem;
  border: 1px solid var(--ewt-line); border-radius: 999px; background: var(--ewt-surface);
  font-size: 0.8125rem; font-weight: 600; color: var(--ewt-ink); cursor: pointer; white-space: nowrap;
}
.face-chip .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--ewt-accent); }
.size-note { font-size: 0.8125rem; color: var(--ewt-muted); white-space: nowrap; font-variant-numeric: tabular-nums; }

.strip {
  display: flex; gap: 0.5rem; overflow-x: auto; scroll-snap-type: x mandatory; padding: 0.125rem 1rem 0.25rem;
  scrollbar-width: none; overscroll-behavior-x: contain;
}
.strip::-webkit-scrollbar { display: none; }
.strip-search {
  margin: 0 1rem; min-height: 40px; padding: 0 0.875rem; border-radius: 10px; border: 1px solid var(--ewt-line);
  background: var(--ewt-surface); color: var(--ewt-ink); font: inherit; font-size: 0.875rem;
}
.strip-search[hidden] { display: none; }
.strip-search:focus-visible { outline: 2px solid var(--ewt-accent); outline-offset: 1px; }
.strip-more { flex: 0 0 1px; width: 1px; min-height: 1px; }
.strip-empty { padding: 0.75rem 0; font-size: 0.8125rem; color: var(--ewt-muted); }
@media (min-width: 900px) { .strip { flex-wrap: wrap; overflow: visible; } }
.frame {
  position: relative; flex: 0 0 auto; scroll-snap-align: start;
  display: flex; flex-direction: column; align-items: center; gap: 0.25rem;
  width: 112px; padding: 0.5rem 0.375rem 0.4375rem; border: 1px solid var(--ewt-line); border-radius: 12px;
  background: var(--ewt-surface-2); cursor: pointer; text-align: center;
  transition: transform 160ms var(--ease-out), border-color 160ms ease, background-color 160ms ease;
}
@media (min-width: 900px) { .frame { width: calc(50% - 0.25rem); } }
.frame:active { transform: scale(0.97); }
.frame img { width: 100%; height: 40px; object-fit: contain; }
.frame .name { font-size: 0.75rem; font-weight: 600; color: var(--ewt-ink); }
.frame[aria-pressed="true"] { border-color: var(--ewt-accent); background: var(--ewt-accent-soft); }
.frame .fit {
  position: absolute; top: 0.3125rem; right: 0.3125rem; padding: 0.0625rem 0.375rem; border-radius: 999px;
  background: var(--ewt-accent); color: var(--ewt-accent-ink); font-size: 0.625rem; font-weight: 700; letter-spacing: 0.01em;
}

.variants { display: flex; align-items: center; gap: 0.625rem; padding: 0 1rem; min-height: 32px; }
.swatch {
  width: 28px; height: 28px; border-radius: 50%; border: 2px solid var(--ewt-surface);
  box-shadow: 0 0 0 1px var(--ewt-line); cursor: pointer; padding: 0;
  transition: box-shadow 160ms ease, transform 160ms var(--ease-out);
}
.swatch:active { transform: scale(0.94); }
.swatch[aria-pressed="true"] { box-shadow: 0 0 0 2px var(--ewt-accent); }
.variant-name { font-size: 0.8125rem; color: var(--ewt-muted); margin-left: 0.25rem; }

.actions { display: flex; gap: 0.5rem; padding: 0 1rem; }
.btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 0.5rem;
  min-height: 48px; padding: 0 1.125rem; border-radius: 12px; border: 1px solid transparent;
  font-size: 0.9375rem; font-weight: 650; cursor: pointer;
  transition: transform 160ms var(--ease-out), background-color 160ms ease, opacity 160ms ease;
}
.btn:active { transform: scale(0.97); }
.btn svg { width: 1.125rem; height: 1.125rem; }
.btn.primary { flex: 1; background: var(--ewt-accent); color: var(--ewt-accent-ink); }
.btn.secondary { background: var(--ewt-surface-2); color: var(--ewt-ink); border-color: var(--ewt-line); }
.btn.ghost { background: transparent; color: var(--ewt-ink); }
.btn[disabled] { opacity: 0.5; cursor: default; }
.disclaimer { padding: 0 1rem; font-size: 0.75rem; color: var(--ewt-muted); }
.fit-note { margin-bottom: 0.25rem; }
.fit-note + .disclaimer { margin-top: 0; }

/* full-panel screens: intro, loading, errors */
.screen {
  position: absolute; z-index: 5; inset: 0; display: flex; flex-direction: column; justify-content: flex-end;
  background: linear-gradient(to top, oklch(0.14 0.005 130 / 0.92), oklch(0.14 0.005 130 / 0.35));
  color: var(--ewt-on-scrim);
}
.screen[hidden] { display: none; }
.screen .card {
  margin: 0 auto; width: min(100%, 520px); padding: 1.5rem 1.25rem max(1.25rem, env(safe-area-inset-bottom));
  background: var(--ewt-surface); color: var(--ewt-ink); border-radius: var(--ewt-radius) var(--ewt-radius) 0 0;
  transform: translateY(0); transition: transform 320ms var(--ease-drawer);
}
@starting-style { .screen .card { transform: translateY(24px); } }
@media (min-width: 900px) { .screen { justify-content: center; } .screen .card { border-radius: var(--ewt-radius); } }
.card h2 { margin: 0 0 0.375rem; font-size: 1.375rem; line-height: 1.2; font-weight: 700; text-wrap: balance; }
.card p { margin: 0 0 0.75rem; color: var(--ewt-muted); max-width: 60ch; text-wrap: pretty; }
.card ul { margin: 0.25rem 0 1rem; padding: 0; list-style: none; display: grid; gap: 0.5rem; }
.card li { display: flex; gap: 0.625rem; align-items: flex-start; }
.card li svg { flex: 0 0 auto; width: 1.25rem; height: 1.25rem; color: var(--ewt-accent); margin-top: 0.0625rem; }
.card .stack { display: grid; gap: 0.5rem; margin-top: 0.75rem; }
.card .stack .btn { width: 100%; }
.privacy { display: flex; gap: 0.5rem; align-items: flex-start; padding: 0.75rem; border-radius: 10px;
  background: var(--ewt-surface-2); font-size: 0.8125rem; color: var(--ewt-muted); }
.privacy svg { flex: 0 0 auto; width: 1rem; height: 1rem; margin-top: 0.125rem; color: var(--ewt-ink); }

.bar { height: 4px; border-radius: 4px; background: var(--ewt-surface-2); overflow: hidden; margin: 0.75rem 0 0.25rem; }
.bar i { display: block; height: 100%; width: 0; background: var(--ewt-accent); transition: width 300ms var(--ease-out); }
.loading-step { font-size: 0.8125rem; color: var(--ewt-muted); }

/* face analysis sheet */
.sheet-wrap { position: absolute; z-index: 6; inset: 0; display: flex; align-items: flex-end; justify-content: center;
  background: oklch(0.12 0.005 130 / 0.35); opacity: 1; transition: opacity 200ms var(--ease-out); }
.sheet-wrap[hidden] { display: none; }
@starting-style { .sheet-wrap { opacity: 0; } }
.sheet {
  width: min(100%, 560px); max-height: 82%; overflow: auto; padding: 0.625rem 1.25rem max(1.25rem, env(safe-area-inset-bottom));
  background: var(--ewt-surface); border-radius: var(--ewt-radius) var(--ewt-radius) 0 0;
  transform: translateY(0); transition: transform 320ms var(--ease-drawer);
}
@starting-style { .sheet { transform: translateY(100%); } }
@media (min-width: 900px) { .sheet-wrap { align-items: center; } .sheet { border-radius: var(--ewt-radius); } }
.grabber { width: 36px; height: 4px; border-radius: 4px; background: var(--ewt-line); margin: 0 auto 0.875rem; }
.sheet h3 { margin: 0; font-size: 0.8125rem; font-weight: 600; color: var(--ewt-muted); }
.sheet .big { margin: 0.125rem 0 0.5rem; font-size: 1.625rem; font-weight: 700; line-height: 1.15; text-wrap: balance; }
.sheet p { margin: 0 0 0.75rem; color: var(--ewt-ink); max-width: 62ch; text-wrap: pretty; }
.sheet .muted { color: var(--ewt-muted); font-size: 0.8125rem; }
.sheet section { padding: 0.875rem 0; border-top: 1px solid var(--ewt-line); }
.sheet section:first-of-type { border-top: 0; padding-top: 0; }
.dist { display: grid; gap: 0.375rem; margin: 0.5rem 0 0.25rem; }
.dist div { display: grid; grid-template-columns: 7.5rem 1fr 2.5rem; align-items: center; gap: 0.5rem; font-size: 0.8125rem; }
.dist b { height: 6px; border-radius: 6px; background: var(--ewt-surface-2); position: relative; overflow: hidden; }
.dist b i { position: absolute; inset: 0 auto 0 0; background: var(--ewt-accent); border-radius: 6px; }
.dist span:last-child { text-align: right; color: var(--ewt-muted); font-variant-numeric: tabular-nums; }
.facts { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 0.75rem 1rem; margin: 0.5rem 0; }
.facts dt { font-size: 0.75rem; color: var(--ewt-muted); }
.facts dd { margin: 0; font-size: 1.0625rem; font-weight: 650; font-variant-numeric: tabular-nums; }
.chips { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-top: 0.5rem; }
.chip { min-height: 36px; padding: 0 0.875rem; border-radius: 999px; border: 1px solid var(--ewt-line);
  background: var(--ewt-surface); font-size: 0.8125rem; font-weight: 600; cursor: pointer; }
.chip:active { transform: scale(0.97); }

.toast { position: absolute; z-index: 7; left: 50%; top: max(4.25rem, calc(env(safe-area-inset-top) + 3.5rem));
  transform: translate(-50%, 0); padding: 0.625rem 1rem; border-radius: 999px; background: var(--ewt-ink); color: var(--ewt-surface);
  font-size: 0.875rem; font-weight: 600; opacity: 1; transition: opacity 200ms ease, transform 200ms var(--ease-out); }
.toast[hidden] { display: none; }
@starting-style { .toast { opacity: 0; transform: translate(-50%, -8px); } }

.camera-feed { position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none; left: 0; top: 0; }
.hud { position: absolute; z-index: 5; left: 0.75rem; top: calc(max(0.75rem, env(safe-area-inset-top)) + 52px); max-width: calc(100% - 1.5rem);
  display: grid; gap: 0.375rem; justify-items: start; }
.hud pre { margin: 0; padding: 0.5rem 0.625rem; border-radius: 8px; background: oklch(0.12 0 0 / 0.72); color: oklch(0.95 0 0);
  font: 11px/1.35 ui-monospace, Menlo, monospace; white-space: pre; }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { transition-duration: 0.01ms !important; }
  .screen .card, .sheet { transform: none !important; }
}
`;
