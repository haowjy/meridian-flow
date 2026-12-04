# Reload during document adoption

Use a draft Work. Hold the New file's adoption commit, then reload in that window; its stored local pointer must reopen rather than wedge on “Couldn't open this document.”

For the phone shell, launch with `AGENT_BROWSER_ARGS='--blink-settings=primaryPointerType=2'`, then set a 390×844 viewport. The Files + row doesn't auto-open on phone: go offline and create at desktop width first, confirm `meridianProjectSelection` in history while the URL is still `/editor`, then narrow and reload. Compare with an unapplied draft-only file and a regular manuscript file. The editor frame must not collapse to zero height.

Archive the Work with a pending review on a manuscript file. After the Works catalog is warm, count `GET /api/projects/<id>/works` in the page's own fetch wrapper, not the session-wide request log. Reopening review must not refresh the catalog each time. Unarchive in another tab; one refresh makes review editable.
