import { nextSlotCheck, SLOT_POLL_MS, SLOT_WAIT_MS, slotGaveUpText, slotWaitFor, slotWaitText } from '../slot-wait';

describe('slot wait', () => {
  it('keeps the wait of the same title, so a failed restart does not move the deadline', () => {
    const w = slotWaitFor(null, 'live:p:1', 1000);
    expect(slotWaitFor(w, 'live:p:1', 1000 + SLOT_WAIT_MS - 1)).toBe(w);
  });

  it('starts a new wait for another title, or when the last one is over', () => {
    const w = slotWaitFor(null, 'live:p:1', 1000);
    expect(slotWaitFor(w, 'live:p:2', 2000)).toEqual({ key: 'live:p:2', since: 2000 });
    expect(slotWaitFor(w, 'live:p:1', 1000 + SLOT_WAIT_MS)).toEqual({ key: 'live:p:1', since: 1000 + SLOT_WAIT_MS });
  });

  it('asks every poll period until the deadline, then stops', () => {
    const w = { key: 'k', since: 0 };
    expect(nextSlotCheck(w, 0)).toBe(SLOT_POLL_MS);
    expect(nextSlotCheck(w, SLOT_WAIT_MS - 3000)).toBe(3000);
    expect(nextSlotCheck(w, SLOT_WAIT_MS)).toBeNull();
  });

  it('says what happens next', () => {
    const reason = 'This provider allows 1 stream at a time, and it is in use.';
    expect(slotWaitText(reason)).toBe(`${reason} It starts here as soon as a stream is free.`);
    expect(slotGaveUpText(reason)).toBe(`${reason} Stop it on the other device, then try again.`);
  });
});
