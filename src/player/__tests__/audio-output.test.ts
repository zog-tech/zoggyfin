import { audioOutputMode, offersAudioPassthrough, passthroughChoice, setPassthroughCheck } from '../audio-output';

describe('offersAudioPassthrough', () => {
  it('shows the setting on Android only', () => {
    expect(offersAudioPassthrough('android')).toBe(true);
    expect(offersAudioPassthrough('ios')).toBe(false);
    expect(offersAudioPassthrough('web')).toBe(false);
  });
});

describe('audioOutputMode', () => {
  it('decodes to PCM on Android by default', () => {
    expect(audioOutputMode('android', false, true)).toBe('pcm');
  });

  it('sends encoded audio as it is when the user turns passthrough on', () => {
    expect(audioOutputMode('android', true, true)).toBe('passthrough');
  });

  it('keeps the player\'s own choice in a build without the native function', () => {
    expect(audioOutputMode('android', false, false)).toBe('system');
    expect(audioOutputMode('android', true, false)).toBe('system');
  });

  it('keeps the player\'s own choice off Android', () => {
    expect(audioOutputMode('ios', false, true)).toBe('system');
    expect(audioOutputMode('ios', true, false)).toBe('system');
    expect(audioOutputMode('web', true, true)).toBe('system');
  });
});

describe('passthroughChoice', () => {
  afterEach(() => setPassthroughCheck(() => false));

  it('is off until the app passes the setting in', () => {
    expect(passthroughChoice()).toBe(false);
  });

  it('follows the setting it was given and is off when the check throws', () => {
    let on = true;
    setPassthroughCheck(() => on);
    expect(passthroughChoice()).toBe(true);
    on = false;
    expect(passthroughChoice()).toBe(false);
    setPassthroughCheck(() => {
      throw new Error('no storage');
    });
    expect(passthroughChoice()).toBe(false);
  });
});
