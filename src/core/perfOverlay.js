// `?perf` overlay: live frame time, draw calls, triangles, shader programs and
// render resolution, each colored green/red against core/budget.js. Open the
// site on a phone with ?perf and walk around: everything should stay green.
// Also readable from the console as PW.engine.stats().
export function createPerfOverlay(stats) {
  const el = document.createElement('div');
  el.style.cssText = [
    'position:fixed', 'left:8px', 'bottom:8px', 'z-index:99999', 'pointer-events:none',
    'font:11px/1.45 ui-monospace,Consolas,monospace', 'color:#e8f0ff',
    'background:rgba(10,14,24,.78)', 'padding:6px 9px', 'border-radius:8px', 'white-space:pre',
  ].join(';');
  document.body.appendChild(el);

  const ok = (v, max) => `<span style="color:${v <= max ? '#7ee787' : '#ff7b72'}">`;
  const row = (label, v, max, fmt = (x) => x) => `${label.padEnd(9)}${ok(v, max)}${fmt(v)}</span>  / ${fmt(max)}`;
  const k = (n) => (n >= 1000 ? `${(n / 1000).toFixed(0)}k` : `${n}`);

  setInterval(() => {
    const s = stats();
    const b = s.budget;
    el.innerHTML = [
      `${s.device} · ${s.fps.toFixed(0)} fps · pr ${s.pixelRatio.toFixed(2)}${s.lowQuality ? ' · LOW' : ''}${s.bloom ? '' : ' · no bloom'}`,
      row('frame', s.p50, b.frameMs, (x) => `${x.toFixed(1)}ms`),
      row('p95', s.p95, b.frameP95Ms, (x) => `${x.toFixed(1)}ms`),
      row('calls', s.calls, b.calls),
      row('tris', s.triangles, b.triangles, k),
      row('programs', s.programs, b.programs),
    ].join('\n');
  }, 500);
}
