# Phone project shell

Terms: [Flow glossary](../../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [phone shell](../MobileProject.tsx)
- [sidebar navigation](../NavigationDrawer.tsx)
- [keyboard geometry](../MobileKeyboardAware.tsx)
- [chat host](../MobileChatHost.tsx)

Only a coarse-pointer, phone-sized viewport uses this shell. A narrow desktop
window remains desktop; a short landscape phone remains mobile. Use the shared
address and session owners even though phone mounts only the visible items.
The drawer reads the sidebar's choices; opening a document doesn't rescope it.

A phone review uses the ordinary editable room and its existing Work/access
fences; it does not have a separate read-only review body.

The side is a sheet, not a history entry. Back can dismiss it without
traversing main. Opening at another history position closes it; a same-entry
rename repair doesn't. A pending side-chat create can open the sheet on mount.

Keep phone-only chrome in mobile, not in the desktop layout; share document
hosts, bodies and models. Breadcrumbs use the parsed address. Don't add a
root theme-color meta tag: Safari's tinted bars around the locked 100svh
shell wash out the notch on iPhones. The manifest still themes installed PWAs.
