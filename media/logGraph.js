(() => {
  'use strict';
  const step = 20;
  const ns = 'http://www.w3.org/2000/svg';
  const colors = ['var(--vscode-scmGraph-foreground1, #969941)', 'var(--vscode-scmGraph-foreground2, #a44699)',
    'var(--vscode-scmGraph-foreground3, #469e9a)', 'var(--vscode-scmGraph-foreground4, #a06599)', 'var(--vscode-scmGraph-foreground5, #a38140)',
    'var(--vscode-charts-red, #b34c58)', 'var(--vscode-charts-green, #56a079)', 'var(--vscode-charts-blue, #659ac3)'];
  const key = (commit, parent) => JSON.stringify([commit.repoId, parent]);

  function layout(all, visible) {
    const visibleKeys = new Set(visible.map(commit => commit.key));
    const ancestors = new Map();
    for (let index = all.length - 1; index >= 0; index--) {
      const commit = all[index];
      const parents = commit.parents.flatMap(parent => {
        const id = key(commit, parent);
        return visibleKeys.has(id) ? [id] : ancestors.get(id) ?? [id];
      });
      ancestors.set(commit.key, [...new Set(parents)]);
    }
    let lanes = [];
    let nextColor = 0;
    let width = 1;
    const rows = [];
    for (const commit of visible) {
      const incoming = lanes.findIndex(lane => lane.id === commit.key);
      const column = incoming < 0 ? 0 : incoming;
      const color = incoming < 0 ? nextColor++ : lanes[incoming].color;
      const next = lanes.filter(lane => lane.id !== commit.key);
      const edges = [];
      let insert = column;
      for (const [position, id] of ancestors.get(commit.key).entries()) {
        const existing = next.find(lane => lane.id === id);
        const lane = existing ?? { id, color: position === 0 ? color : nextColor++ };
        const boundary = !visibleKeys.has(id);
        if (!existing && !boundary) next.splice(insert++, 0, lane);
        edges.push({ lane, boundary });
      }
      const nodes = incoming < 0 ? [{ id: commit.key, color }, ...lanes] : lanes;
      const lines = [];
      for (const [index, lane] of nodes.entries()) {
        if (lane.id === commit.key) continue;
        lines.push({ from: index, to: next.findIndex(item => item.id === lane.id), color: lane.color });
      }
      for (const { lane, boundary } of edges) {
        lines.push({ from: column, to: boundary ? column : next.indexOf(lane), color: lane.color, boundary });
      }
      const row = { column, color, rightmost: column, edges: lines, head: commit.refs.split(', ').some(ref => ref === 'HEAD' || ref.startsWith('HEAD -> ')) };
      const previous = rows.at(-1);
      for (const edge of previous?.edges ?? []) {
        if (edge.boundary) continue;
        if (incoming < 0) edge.to++;
        const midpoint = (edge.from + edge.to) / 2;
        previous.rightmost = Math.max(previous.rightmost, edge.from, midpoint);
        row.rightmost = Math.max(row.rightmost, midpoint, edge.to);
      }
      rows.push(row);
      width = Math.max(width, nodes.length, next.length);
      lanes = next;
    }
    for (const row of rows) row.width = Math.max(row.rightmost + 1, Math.min(6, width)) * step;
    return { rows };
  }

  function draw(svg, rows, first, cells) {
    if (!cells.length) { svg.replaceChildren(); svg.setAttribute('height', 0); return; }
    const bounds = Array.from(cells, cell => cell.getBoundingClientRect());
    const frame = svg.parentElement.getBoundingClientRect();
    const scale = svg.getScreenCTM().a;
    const origin = bounds[0];
    const height = (bounds.at(-1).bottom - origin.top) / scale;
    const centers = bounds.map(box => (box.top - origin.top + box.height / 2) / scale);
    svg.style.left = `${(origin.left - frame.left) / scale}px`;
    svg.style.top = `${(origin.top - frame.top) / scale}px`;
    svg.setAttribute('width', origin.width / scale);
    svg.setAttribute('height', height);

    const paths = new Map();
    const fragment = document.createDocumentFragment();
    const x = column => step * (column + 0.5);
    for (let offset = first ? -1 : 0; offset < bounds.length; offset++) {
      const start = centers[offset] ?? -centers[0];
      for (const edge of rows[first + offset].edges) {
        if (offset < 0 && edge.boundary) continue;
        const end = edge.boundary ? (bounds[offset].bottom - origin.top) / scale - 1 : centers[offset + 1] ?? 2 * height - centers[offset];
        const lane = colors[edge.color % colors.length];
        const segments = paths.get(lane) ?? [];
        segments.push(`M${x(edge.from)},${start}L${x(edge.to)},${end}`);
        if (edge.boundary) segments.push(`M${x(edge.to) - 3},${end - 4}l3,4 3,-4`);
        paths.set(lane, segments);
      }
    }
    for (const [color, segments] of paths) {
      const path = document.createElementNS(ns, 'path');
      path.setAttribute('d', segments.join(' '));
      path.setAttribute('stroke', color);
      fragment.append(path);
    }
    centers.forEach((center, offset) => {
      const row = rows[first + offset];
      const color = colors[row.color % colors.length];
      const dot = document.createElementNS(ns, 'circle');
      dot.setAttribute('cx', x(row.column)); dot.setAttribute('cy', center);
      dot.setAttribute('r', row.head ? '5' : '4');
      dot.setAttribute('stroke', color);
      dot.setAttribute('fill', row.head ? 'var(--bg)' : color);
      dot.setAttribute('stroke-width', row.head ? '2' : '1');
      fragment.append(dot);
    });
    svg.replaceChildren(fragment);
  }
  window.ideaLogGraph = { layout, draw };
})();
