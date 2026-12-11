import { useCallback, useRef, useState } from "react";

export function useSignedImage(
  drawUrl: string | null | undefined,
  refresh: () => Promise<string | undefined>,
): { src: string | null; onLoad: () => void; onError: () => void } {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const refreshUsed = useRef(false);

  const onLoad = useCallback(() => {
    refreshUsed.current = false;
  }, []);

  const onError = useCallback(() => {
    const failed = drawUrl ?? null;
    if (!failed) return;
    if (refreshUsed.current) {
      setFailedUrl(failed);
      return;
    }
    refreshUsed.current = true;
    // Signing is deterministic to the second, so a refresh often returns the URL that just
    // failed; React then sets no new `src` and no second `onError` would come.
    void refresh().then((fresh) => {
      if (fresh === undefined || fresh === failed) setFailedUrl(failed);
    });
  }, [drawUrl, refresh]);

  return {
    src: !drawUrl || failedUrl === drawUrl ? null : drawUrl,
    onLoad,
    onError,
  };
}
