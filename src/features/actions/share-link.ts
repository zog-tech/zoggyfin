/**
 * Sends one link through the share sheet. The item action sheet and the music
 * player's More sheet both use it, so the toasts match. Only the URL is the
 * message: a chat app then shows a clean link preview.
 */
import { shareText } from '@/invite/share';
import { toast } from '@/lib/toast';

export async function shareLink(url: string, title: string): Promise<void> {
  const result = await shareText(url, title);
  if (result === 'copied') toast('Copied the link', { icon: 'checkmark' });
  else if (result === 'failed') toast('Could not share the link', { icon: 'exclamationmark.triangle' });
}
