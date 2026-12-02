import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { pairNotes } from '../src/ui/scan-view.js';
import { syncTake } from '../src/analysis/scan-sync.js';
import { clicksOfPack, scanClicks } from '../src/analysis/scan-clicks.js';
import { bachTake, wrongPieceTake } from '../src/fixtures/take-fixture.js';

const ask = ({ heads, played }) => ({ heads, bridge: syncTake({ heads, played, pairing: pairNotes(heads, played) }) });
let clicksSoon;

describe('the times of a page, off the main thread', () => {
  beforeEach(async () => { vi.resetModules(); ({ clicksSoon } = await import('../src/ui/scan-times.js')); });
  afterEach(() => vi.unstubAllGlobals());

  it('asks a worker once for a take that two screens have paired', async () => {
    const asked = [];
    vi.stubGlobal('Worker', class {
      postMessage(pack) { asked.push(pack); setTimeout(() => this.onmessage({ data: { clicks: clicksOfPack(pack) } })); }

      terminate() { this.ended = true; }
    });
    const review = ask(bachTake());
    const reader = ask(bachTake());     // its own copies of both
    const [a, b] = await Promise.all([clicksSoon(review), clicksSoon(reader)]);
    expect(asked).toHaveLength(1);
    expect(a).toEqual(scanClicks(review));
    expect(b).toEqual(a);
    // another take is another question
    const { heads, played } = bachTake();
    await clicksSoon(ask({ heads, played: played.slice(0, 16) }));
    expect(asked).toHaveLength(2);
  });

  it('works it out here where a worker fails', async () => {
    vi.stubGlobal('Worker', class {
      postMessage() { setTimeout(() => this.onerror({ message: 'no' })); }

      terminate() {}
    });
    const review = ask(bachTake());
    expect(await clicksSoon(review)).toEqual(scanClicks(review));
  });

  it('answers a take that is nowhere on the page without asking', async () => {
    const Never = vi.fn();
    vi.stubGlobal('Worker', Never);
    const { heads, played } = wrongPieceTake();
    expect(await clicksSoon(ask({ heads, played }))).toEqual(heads.map(() => null));
    expect(Never).not.toHaveBeenCalled();
  });
});
