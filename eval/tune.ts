/**
 * Grid-search the tier thresholds on the eval set.
 * Objective: maximise Probable F1 subject to Exact precision 1.0, Probable precision >= 0.9 and
 * no false alarms in Possible; ties prefer the stricter (higher) thresholds.
 *
 *   npx tsx eval/tune.ts
 */
import { runEval } from './offline.js';
import type { Thresholds } from '../packages/engine/src/index.js';

const grid: Thresholds[] = [];
for (let t1 = 0.1; t1 <= 0.8001; t1 += 0.05) for (let t2 = 0.3; t2 <= 0.9001; t2 += 0.05) for (const k of [2, 4, 6, 8, 10, 12]) {
  grid.push({ theta1: Number(t1.toFixed(2)), theta2: Number(t2.toFixed(2)), k });
}

let best: { th: Thresholds; f1: number; possibleRecall: number } | null = null;
for (const th of grid) {
  const r = await runEval(th);
  if (!r.targets.exactPrecision || !r.targets.probablePrecision) continue;
  if (r.corrections.some((c) => c.falseAlarms.length > 0)) continue;
  const sum = (t: 'probable' | 'possible', f: 'predicted' | 'correct' | 'labelled') => r.corrections.reduce((a, c) => a + c.tiers[t][f], 0);
  const p = sum('probable', 'correct') / Math.max(1, sum('probable', 'predicted'));
  const rec = sum('probable', 'correct') / Math.max(1, sum('probable', 'labelled'));
  const f1 = p + rec ? (2 * p * rec) / (p + rec) : 0;
  const possibleRecall = sum('possible', 'correct') / Math.max(1, sum('possible', 'labelled'));
  const better = !best || f1 > best.f1 + 1e-9 || (Math.abs(f1 - best.f1) < 1e-9 && (possibleRecall > best.possibleRecall + 1e-9 ||
    (Math.abs(possibleRecall - best.possibleRecall) < 1e-9 && th.theta1 + th.theta2 - th.k / 100 > best.th.theta1 + best.th.theta2 - best.th.k / 100)));
  if (better) best = { th, f1, possibleRecall };
}
console.log(best ? `Best: ${JSON.stringify(best.th)}  Probable F1 ${best.f1.toFixed(3)}  Possible recall ${best.possibleRecall.toFixed(3)}` : 'No thresholds satisfy the constraints.');
