import { focusScrollOffset, keyboardOverlap, rowScrollOffset } from '../focus-scroll';

// A 540 dp page with 2000 dp of content and an 80 dp margin.
const page = { viewport: 540, content: 2000, margin: 80 };

describe('focusScrollOffset', () => {
  it('stays put while the view shows with its margin', () => {
    expect(focusScrollOffset({ ...page, offset: 300, top: 500, bottom: 600 })).toBe(300);
  });

  it('moves down just enough to keep the margin under the view', () => {
    expect(focusScrollOffset({ ...page, offset: 300, top: 700, bottom: 800 })).toBe(800 - 540 + 80);
  });

  it('moves up just enough to keep the margin over the view', () => {
    expect(focusScrollOffset({ ...page, offset: 1000, top: 900, bottom: 1000 })).toBe(820);
  });

  it('goes back to the top near it, so the title above the first control shows', () => {
    expect(focusScrollOffset({ ...page, offset: 400, top: 340, bottom: 400 })).toBe(0);
  });

  it('goes back to the top for buttons low on the first screen (an item page banner)', () => {
    expect(focusScrollOffset({ ...page, offset: 400, top: 390, bottom: 450 })).toBe(0);
    // A view that does not fit on the first screen with its margin still moves up just enough.
    expect(focusScrollOffset({ ...page, offset: 400, top: 420, bottom: 470 })).toBe(340);
  });

  it('goes to the end near it, so text after the last control shows', () => {
    // max = 1460: the view at 1600 keeps its top margin there.
    expect(focusScrollOffset({ ...page, offset: 1100, top: 1600, bottom: 1700 })).toBe(1460);
  });

  it('never scrolls past the end of the content', () => {
    expect(focusScrollOffset({ ...page, offset: 1460, top: 1900, bottom: 2000 })).toBe(1460);
    expect(focusScrollOffset({ ...page, content: 400, offset: 0, top: 300, bottom: 390 })).toBe(0);
  });

  it('shows the top of a view taller than the page', () => {
    expect(focusScrollOffset({ ...page, offset: 0, top: 600, bottom: 1200 })).toBe(520);
  });
});

describe('rowScrollOffset', () => {
  const base = { viewport: 500, content: 3000, margin: 20 };
  it('brings a row to the top of the page', () => {
    expect(rowScrollOffset({ ...base, top: 800 })).toBe(780);
  });
  it('goes all the way up near the start', () => {
    expect(rowScrollOffset({ ...base, top: 120 })).toBe(0);
  });
  it('stops at the end of the content', () => {
    expect(rowScrollOffset({ ...base, top: 2900 })).toBe(2500);
  });
});

describe('keyboardOverlap', () => {
  it('is the part of the page under a keyboard that floats over it', () => {
    // A full-height TV page (1080 dp) and a keyboard from 600 dp down.
    expect(keyboardOverlap({ pageTop: 0, pageHeight: 1080, keyboardTop: 600 })).toBe(480);
    expect(keyboardOverlap({ pageTop: 100, pageHeight: 980, keyboardTop: 600.4 })).toBe(480);
  });

  it('is 0 with no keyboard, or when the window shrank above it', () => {
    expect(keyboardOverlap({ pageTop: 0, pageHeight: 1080, keyboardTop: null })).toBe(0);
    expect(keyboardOverlap({ pageTop: 0, pageHeight: 600, keyboardTop: 600 })).toBe(0);
    expect(keyboardOverlap({ pageTop: 0, pageHeight: 0, keyboardTop: 600 })).toBe(0);
  });

  it('never covers more than the whole page', () => {
    expect(keyboardOverlap({ pageTop: 700, pageHeight: 200, keyboardTop: 600 })).toBe(200);
  });
});
