'use client';

import { useEffect, useRef } from 'react';
import type { GraphNodeDetails } from '@/lib/actions/graph';
import { styleOf } from '@/lib/knowledge';

// Relation labels on the lines only while they stay readable: few edges, wide enough pane.
const MAX_EDGE_LABELS = 10;
const MIN_LABEL_WIDTH = 480;

/** Cytoscape can't read CSS variables: resolve `var(--x)` against the page. */
const resolve = (el: Element, v: string) => {
  const name = /^var\((--[\w-]+)\)$/.exec(v)?.[1];
  return name ? getComputedStyle(el).getPropertyValue(name).trim() || '#888' : v;
};

/**
 * The entry in the middle, what it's connected to around it (Cytoscape). Click a dot to open that entry.
 * Pointer-only on purpose: the Related list below has every neighbour as a keyboard-reachable link.
 */
export function NeighbourGraph({ details, onOpen }: { details: GraphNodeDetails; onOpen: (id: string) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const open = useRef(onOpen);
  open.current = onOpen;

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let cy: import('cytoscape').Core | undefined;
    let live = true;
    // ponytail: colours read once per entry; a theme switch while open keeps the old ones until the next entry. Watch the theme if that bites.
    import('cytoscape').then(({ default: cytoscape }) => {
      if (!live) return;
      const centre = details.node.id;
      const entries = [details.node, ...details.nodes.filter((n) => n.id !== centre)];
      const ids = new Set(entries.map((n) => n.id));
      const edges = details.edges.filter((e) => ids.has(e.from) && ids.has(e.to));
      const fg = resolve(el, 'var(--fg)');
      const muted = resolve(el, 'var(--muted)');
      cy = cytoscape({
        container: el,
        elements: [
          ...entries.map((n) => {
            const s = styleOf(n.kind);
            return { data: { id: n.id, label: n.title, fill: resolve(el, s.fill), stroke: resolve(el, s.stroke) }, classes: [n.id === centre ? 'centre' : '', n.replacedBy ? 'old' : ''].join(' ') };
          }),
          ...edges.map((e, i) => ({ data: { id: `e${i}`, source: e.from, target: e.to, label: edges.length <= MAX_EDGE_LABELS && el.clientWidth >= MIN_LABEL_WIDTH ? e.kind : '' } })),
        ],
        style: [
          { selector: 'node', style: { 'background-color': 'data(fill)', 'border-color': 'data(stroke)', 'border-width': 2, width: 18, height: 18, label: 'data(label)', color: fg, 'font-size': 11, 'text-valign': 'bottom', 'text-margin-y': 4, 'text-wrap': 'ellipsis', 'text-max-width': '120px' } },
          { selector: 'node.centre', style: { width: 28, height: 28, 'border-width': 3, 'font-weight': 'bold' } },
          { selector: 'node.old', style: { opacity: 0.45 } },
          { selector: 'node:active', style: { 'overlay-opacity': 0.1 } },
          { selector: 'edge', style: { width: 1.5, 'line-color': muted, 'target-arrow-color': muted, 'target-arrow-shape': 'triangle', 'arrow-scale': 0.7, 'curve-style': 'bezier', label: 'data(label)', 'font-size': 9, color: muted, 'text-rotation': 'autorotate', 'text-background-color': resolve(el, 'var(--bg)'), 'text-background-opacity': 1, 'text-background-padding': '1px' } },
        ],
        layout: { name: 'concentric', concentric: (n) => (n.id() === centre ? 2 : 1), levelWidth: () => 1, minNodeSpacing: 40, padding: 24, animate: false },
        minZoom: 0.4,
        maxZoom: 2.5,
        userPanningEnabled: true,
        boxSelectionEnabled: false,
        autoungrabify: true,
      });
      cy.on('tap', 'node', (e) => {
        const id = e.target.id();
        if (id !== centre) open.current(id);
      });
      cy.on('mouseover', 'node', () => (el.style.cursor = 'pointer'));
      cy.on('mouseout', 'node', () => (el.style.cursor = ''));
    });
    return () => {
      live = false;
      cy?.destroy();
    };
  }, [details]);

  const count = details.nodes.filter((n) => n.id !== details.node.id).length;
  return <div ref={box} role="img" aria-label={`Map of ${count} related ${count === 1 ? 'entry' : 'entries'}`} className="h-64 w-full rounded-[12px] border border-[var(--border)] bg-[var(--subtle)]" />;
}
