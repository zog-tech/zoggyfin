/**
 * How the video player sends audio to the device (Android, ExoPlayer).
 *
 * ExoPlayer on its own sends encoded audio (AC3, E-AC3, DTS) as it is
 * ("passthrough") when the device says it can take it. On a MediaTek Android
 * TV that went to a compressed offload output with an unreliable playback
 * position, and the TV's audioserver crashed on it once. So the patched player decodes
 * encoded audio to PCM (`pcm`), unless the user turns on "Send Dolby audio to
 * a receiver" for an AV receiver or a soundbar (`passthrough`). iOS, the web,
 * the Mac app and Android builds without the patch keep the player's own
 * choice (`system`). A change applies to the next player.
 *
 * The video engine must not load the settings store (tests load it with no
 * storage), so the app root passes the setting in (`setPassthroughCheck`), as
 * with `platform/lite-flag.ts`. Until then it is off.
 *
 * Pure, so it is unit-tested.
 */

export type AudioOutputMode = 'pcm' | 'passthrough' | 'system';

/** True where the "Send Dolby audio to a receiver" setting is shown: Android phones, tablets and TVs. */
export function offersAudioPassthrough(platform: string): boolean {
  return platform === 'android';
}

/**
 * The audio output of the next player. `applied` is true when the native
 * build took the setting (`setAudioPassthrough` in `native/zoggyfin-native`).
 */
export function audioOutputMode(platform: string, passthrough: boolean, applied: boolean): AudioOutputMode {
  if (!offersAudioPassthrough(platform) || !applied) return 'system';
  return passthrough ? 'passthrough' : 'pcm';
}

let check: () => boolean = () => false;

/** The app root passes in the "Send Dolby audio to a receiver" setting. */
export function setPassthroughCheck(next: () => boolean): void {
  check = next;
}

/** True when the user turned passthrough on. Off until the app root passes the check in. */
export function passthroughChoice(): boolean {
  try {
    return check();
  } catch {
    return false;
  }
}
