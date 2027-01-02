import { IconButton } from '@bot-2ch/ui/icon-button';
import { ShareIcon } from '@bot-2ch/ui/icons';
import { type Ref, useCallback } from 'react';
import { useReportLink } from '../link-notice';
import { browserLinkDeps, copyLink, threadURL } from '../share';

/** The thread's link for a reader without a URL bar, always to the clipboard. */
export const ShareButton = ({ buttonRef }: { readonly buttonRef?: Ref<HTMLButtonElement> }) => {
  const report = useReportLink();
  // Nothing is awaited before writeText: it needs the press's user activation.
  const handlePress = useCallback(async () => {
    report(await copyLink(browserLinkDeps(), threadURL(window.location)));
  }, [report]);
  return (
    <IconButton ref={buttonRef} size="lg" aria-label="共有" tooltip="共有" onPress={handlePress}>
      <ShareIcon />
    </IconButton>
  );
};
