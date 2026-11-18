import { describe, expect, it } from 'vitest';
import { formatReport, runEval } from '../../../eval/offline.js';

describe('offline eval on the demo scenario (regression gate)', () => {
  it('meets the matcher targets', async () => {
    const r = await runEval();
    expect(r.targets).toEqual({ exactPrecision: true, probablePrecision: true, probableRecall: true });
    const refunds = r.corrections.find((c) => c.label === 'refunds')!;
    expect(refunds.claim).toEqual({ oldValue: 'dur:P30D', newValue: 'dur:P14D', subject: 'full refund' });
    expect(refunds.wrongSinceVersion).toBe(2);
    expect(refunds.falseAlarms).toEqual([]);
    expect(formatReport(r)).toContain('Targets:');
  });
});
