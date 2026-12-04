# Phone project shell

## Start here

- [phone shell](MobileProject.tsx)
- [sidebar navigation](NavigationDrawer.tsx)
- [keyboard geometry](MobileKeyboardAware.tsx)
- [chat host](MobileChatHost.tsx)

Use typed navigation, the shared DocumentHost and its session registry.
Phone hosts may mount by destination; don't graft that lifecycle onto
desktop or add a phone-only response to tree replay. The side sheet is
overlay state, not a new route.

[Phone contracts](.context/CONTEXT.md)
