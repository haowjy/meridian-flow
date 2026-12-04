# Signed-out redirects

Set `DEV_AUTH_BYPASS=0` in your worktree's `.env.local` and restart with `pnpm dev --www` (only that launch sets `MERIDIAN_WWW_ORIGIN`). From a signed-out project deep link, sign in and check that WorkOS returns to that project. Go through signup with text in “What will you write?”; the dialog must keep the text. Log out: the landing page must not loop through the app. WorkOS's default page instead of the landing page means its Redirects → Sign-out redirects registration is missing.
