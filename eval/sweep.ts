/** Print how the eval moves as theta1 varies with theta2 and k fixed: shows the margin around the default. */
import { runEval } from './offline.js';
for (const t of [0.1, 0.2, 0.3, 0.4, 0.5, 0.55, 0.6, 0.7]) {
  const r = await runEval({ theta1: t, theta2: 0.5, k: 8 });
  const s = (tier: 'probable' | 'possible', f: 'correct' | 'labelled' | 'predicted') => r.corrections.reduce((a, c) => a + c.tiers[tier][f], 0);
  console.log(`theta1=${t}  probable ${s('probable', 'correct')}/${s('probable', 'labelled')} (predicted ${s('probable', 'predicted')})  false alarms: ${r.corrections.flatMap((c) => c.falseAlarms).join(',') || 'none'}`);
}
