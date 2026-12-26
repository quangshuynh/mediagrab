import { describe, expect, it } from 'vitest';
import { oneAtATime } from './serial';

describe('oneAtATime', () => {
  it('starts a run only when the one before has ended', async () => {
    const steps: string[] = [];
    let runs = 0;
    const run = oneAtATime(async () => {
      const name = ++runs;
      steps.push(`${name} starts`);
      await new Promise((done) => setTimeout(done, 1));
      steps.push(`${name} ends`);
    });
    await Promise.all([run(), run()]);
    expect(steps).toEqual(['1 starts', '1 ends', '2 starts', '2 ends']);
  });

  it('goes on after a run that failed, and reports it to who asked for it', async () => {
    let runs = 0;
    const run = oneAtATime(() =>
      ++runs === 1 ? Promise.reject(new Error('no')) : Promise.resolve(),
    );
    await expect(run()).rejects.toThrow('no');
    await expect(run()).resolves.toBeUndefined();
    expect(runs).toBe(2);
  });
});
