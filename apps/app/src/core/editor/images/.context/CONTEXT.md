# Image lifecycle contracts

## Start here

- [ingress boundary](../ImageIngressExtension.ts)
- [upload lifecycle](../image-workflow.ts)
- [pending anchors](../pending-images.ts)
- [stored image rendering](../ImageNodeView.tsx)

Run the orphan sweep after the view update, not inside plugin update. A move
keeps its token and isn't orphaning. A fenced session can report retryable
failure but must not land a write.

Missing ephemeral presence is not proof of abandonment. The
[upload store](../../../uploads/.context/state-machines.md) owns that verdict;
an editable peer may land a server-finalized token without a history step
when the original sender is gone. A normal CORS refusal creates no document
write. Import replaces a pasted data image's link only after the bytes belong
to the project; refusal keeps the link.

**Remote pictures never load on their own:** fetching a web URL on open leaks
reading activity and lets prompt-injected image URLs exfiltrate text
([Editor Images](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/editor/images.md#remote-images)).
Render a web source through RemoteImagePlaceholder; a click uses the proxy, not
a direct request. Apply that policy to Markdown, pasted HTML and figures as well
as image nodes. Clipboard and drag HTML carry the URL in data-remote-src, not
src, because an img src can fetch outside the app's renderer. The app's image
CSP backs up the boundary; signed asset URLs are render-time values, not stored
content.

## Size, cap and states

Cap tall pictures so they don't push the surrounding text out of view. The
frame reserves the measured ratio even for small icons; failure states give up
the reserved box so the message and controls fit. Resolve the cap at the prose
root: cqh read inside a size-contained image frame would use that frame.
Contain table-cell paragraphs so the column limits the picture. On touch,
a height-only change during editor focus can be the keyboard; retain the cap
instead of resizing the picture as the writer types.
