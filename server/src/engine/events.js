import { EventEmitter } from 'node:events';

export const bus = new EventEmitter();
bus.setMaxListeners(0);

// Very small Prometheus-style metrics registry.
const counters = new Map();
const gauges = new Map();
const hist = new Map();
const key = (name, labels) => `${name}${labels ? '{' + Object.entries(labels).map(([k, v]) => `${k}="${String(v).replace(/"/g, '')}"`).join(',') + '}' : ''}`;
export const metrics = {
  inc(name, labels, by = 1) { const k = key(name, labels); counters.set(k, (counters.get(k) || 0) + by); },
  gauge(name, v, labels) { gauges.set(key(name, labels), v); },
  observe(name, v, labels) {
    const k = key(name, labels); const h = hist.get(k) || { sum: 0, count: 0, buckets: [0.1, 0.5, 1, 5, 15, 60, 300].map((le) => ({ le, c: 0 })) };
    h.sum += v; h.count++; for (const b of h.buckets) if (v <= b.le) b.c++; hist.set(k, h);
  },
  render() {
    const lines = [];
    for (const [k, v] of counters) lines.push(`${k} ${v}`);
    for (const [k, v] of gauges) lines.push(`${k} ${v}`);
    for (const [k, h] of hist) {
      const [n, l] = k.includes('{') ? [k.slice(0, k.indexOf('{')), k.slice(k.indexOf('{') + 1, -1)] : [k, ''];
      for (const b of h.buckets) lines.push(`${n}_bucket{${l ? l + ',' : ''}le="${b.le}"} ${b.c}`);
      lines.push(`${n}_bucket{${l ? l + ',' : ''}le="+Inf"} ${h.count}`, `${n}_sum${l ? '{' + l + '}' : ''} ${h.sum}`, `${n}_count${l ? '{' + l + '}' : ''} ${h.count}`);
    }
    return lines.join('\n') + '\n';
  },
};
