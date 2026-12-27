/**
 * How many milliseconds of processor time `work` takes, for a test that limits how much work a text can make. The clock would
 * also count the time that the test waits for its turn on a busy computer (#840). Only what `work` does before it returns
 * counts, so it can't be async.
 *
 * Leave a limit room on both sides: Windows counts in steps of 16 ms, and on a busy computer the same work can count for half
 * or twice as much.
 */
export function processorTime(work: () => unknown) {
  const before = process.threadCpuUsage();
  work();
  const { user, system } = process.threadCpuUsage(before);
  return (user + system) / 1_000;
}
