'use client';

import { useEffect, useRef, useState } from 'react';
import { Icon } from '@/components/Icon';
import type { GraphEdge, GraphEntry } from '@/lib/actions/graph';
import { styleOf } from '@/lib/knowledge';
import { plural } from '@/lib/plural';

type Core = import('cytoscape').Core;

/** Cytoscape can't read CSS variables: resolve `var(--x)` against the page. */
const resolve = (el: Element, v: string) => {
  const name = /^var\((--[\w-]+)\)$/.exec(v)?.[1];
  return name ? getComputedStyle(el).getPropertyValue(name).trim() || '#888' : v;
};

/**
 * Every loaded entry and the links between them (Cytoscape, force layout). Bigger dot = more connections.
 * Hover shows a dot's neighbourhood; click opens the entry. Pointer-only on purpose: the List view is the keyboard path.
 */
export function WorkspaceGraph({ entries, edges, selected, onOpen }: { entries: GraphEntry[]; edges: GraphEdge[]; selected: string | null; onOpen: (e: GraphEntry) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const cy = useRef<Core | undefined>(undefined);
  const open = useRef(onOpen);
  open.current = onOpen;
  const pick = useRef(selected);
  pick.current = selected;
  const [full, setFull] = useState(false);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let live = true;
    // ponytail: colours read once per load; a theme switch keeps the old ones until the data changes. Watch the theme if that bites.
    import('cytoscape').then(({ default: cytoscape }) => {
      if (!live) return;
      const byId = new Map(entries.map((e) => [e.id, e]));
      const links = edges.filter((e) => e.from !== e.to && byId.has(e.from) && byId.has(e.to));
      const deg = new Map<string, number>();
      for (const e of links) for (const id of [e.from, e.to]) deg.set(id, (deg.get(id) ?? 0) + 1);
      const top = Math.max(1, ...deg.values());
      const fg = resolve(el, 'var(--fg)');
      const muted = resolve(el, 'var(--muted)');
      const accent = resolve(el, 'var(--accent)');
      const bg = resolve(el, 'var(--surface)');
      const c = cytoscape({
        container: el,
        elements: [
          ...entries.map((n) => {
            const s = styleOf(n.kind);
            return { data: { id: n.id, label: n.title, deg: deg.get(n.id) ?? 0, stroke: resolve(el, s.stroke) } };
          }),
          ...links.map((e, i) => ({ data: { id: `e${i}`, source: e.from, target: e.to } })),
        ],
        style: [
          {
            selector: 'node',
            style: {
              'background-color': 'data(stroke)',
              'border-color': bg,
              'border-width': 2,
              width: `mapData(deg, 0, ${top}, 20, 60)`,
              height: `mapData(deg, 0, ${top}, 20, 60)`,
              label: 'data(label)',
              color: fg,
              'font-size': 16,
              'font-weight': 500,
              'text-valign': 'bottom',
              'text-margin-y': 5,
              'text-wrap': 'ellipsis',
              'text-max-width': '140px',
              'text-outline-color': bg,
              'text-outline-width': 3,
              'min-zoomed-font-size': 6,
              'transition-property': 'opacity, border-width',
              'transition-duration': 150,
            },
          },
          { selector: 'node.pick', style: { 'border-color': accent, 'border-width': 5, 'font-weight': 'bold', 'z-index': 10 } },
          { selector: 'edge', style: { width: 1.5, 'line-color': muted, opacity: 0.55, 'curve-style': 'haystack', 'transition-property': 'opacity', 'transition-duration': 150 } },
          { selector: '.dim', style: { opacity: 0.3 } },
          { selector: 'node.near', style: { 'min-zoomed-font-size': 0, 'z-index': 9 } },
          { selector: 'edge.near', style: { opacity: 0.9, width: 2, 'line-color': accent } },
        ],
        layout: { name: 'cose', animate: false, randomize: true, nodeDimensionsIncludeLabels: true, nodeRepulsion: () => 4500, idealEdgeLength: () => 50, gravity: 1, padding: 24 },
        minZoom: 0.15,
        maxZoom: 3,
        boxSelectionEnabled: false,
        autoungrabify: false,
      });
      const focus = (id: string | null) => {
        c.elements().removeClass('dim near');
        const n = id ? c.getElementById(id) : null;
        if (!n?.nonempty()) return;
        const hood = n.closedNeighborhood();
        c.elements().not(hood).addClass('dim');
        hood.addClass('near');
      };
      c.on('tap', 'node', (e) => {
        const entry = byId.get(e.target.id());
        if (entry) {
          setFull(false); // the detail panel opens under the full-screen overlay
          open.current(entry);
        }
      });
      c.on('mouseover', 'node', (e) => {
        el.style.cursor = 'pointer';
        focus(e.target.id());
      });
      c.on('mouseout', 'node', () => {
        el.style.cursor = '';
        focus(pick.current);
      });
      c.getElementById(pick.current ?? '').addClass('pick');
      focus(pick.current);
      cy.current = c;
    });
    return () => {
      live = false;
      cy.current?.destroy();
      cy.current = undefined;
    };
  }, [entries, edges]);

  // Selection changes restyle in place: no re-layout, the dots stay where the reader left them.
  useEffect(() => {
    const c = cy.current;
    if (!c) return;
    c.nodes().removeClass('pick');
    c.elements().removeClass('dim near');
    if (!selected) return;
    const n = c.getElementById(selected).addClass('pick');
    if (n.empty()) return;
    const hood = n.closedNeighborhood();
    c.elements().not(hood).addClass('dim');
    hood.addClass('near');
  }, [selected]);

  // Full screen changes the box size: tell Cytoscape and re-fit.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `full` is the trigger, not a value read.
  useEffect(() => {
    const c = cy.current;
    if (!c) return;
    c.resize();
    c.fit(undefined, 24);
  }, [full]);

  const zoom = (k: number) => {
    const c = cy.current;
    if (c) c.animate({ zoom: { level: c.zoom() * k, position: { x: c.width() / 2, y: c.height() / 2 } }, duration: 150 } as never);
  };
  const ctrl = 'grid size-10 place-items-center text-[var(--fg-soft)] hover:bg-[var(--subtle)] hover:text-[var(--fg)]';
  const svgProps = { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true } as const;

  return (
    <div className={full ? 'fixed inset-0 z-[60] flex flex-col overflow-hidden bg-[var(--surface)]' : 'card relative overflow-hidden !p-0'} onKeyDown={(e) => e.key === 'Escape' && full && setFull(false)}>
      <div ref={box} role="img" aria-label={`Knowledge graph, ${plural(entries.length, 'entry', 'entries')}`} className={full ? 'min-h-0 flex-1' : 'h-[min(70vh,640px)] w-full'} />
      <div className="absolute right-2 bottom-[max(0.5rem,env(safe-area-inset-bottom))] flex flex-col overflow-hidden rounded-[12px] border border-[var(--border)] bg-[var(--surface)] shadow-sm">
        <button type="button" aria-label="Zoom in" className={ctrl} onClick={() => zoom(1.25)}>
          <Icon name="plus" size={18} />
        </button>
        <button type="button" aria-label="Zoom out" className={ctrl} onClick={() => zoom(0.8)}>
          <svg {...svgProps}>
            <path d="M5 12h14" />
          </svg>
        </button>
        <button type="button" aria-label="Fit to screen" className={ctrl} onClick={() => cy.current?.animate({ fit: { eles: cy.current.elements(), padding: 24 }, duration: 200 } as never)}>
          <svg {...svgProps}>
            <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
          </svg>
        </button>
        <button type="button" aria-label={full ? 'Exit full screen' : 'Full screen'} aria-pressed={full} className={ctrl} onClick={() => setFull((f) => !f)}>
          {full ? (
            <Icon name="close" size={18} />
          ) : (
            <svg {...svgProps}>
              <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
            </svg>
          )}
        </button>
      </div>
    </div>
  );
}
