# Connect an app to Meridian Flow (`/mcp`)

Connect Claude Code (`claude`), Codex (`codex`), OpenCode (`opencode`), or other MCP apps directly to your Meridian Flow Spaces over Streamable HTTP MCP.

**Requirements:** a browser sign-in to Flow. Authentication uses WorkOS AuthKit OAuth: the CLI opens your browser once to sign in and caches the token.

## 1. Add the Flow MCP server

Replace `<flow-origin>` with your Meridian Flow host (for example, `app.meridianflow.ai`).

### Claude Code

```bash
claude mcp add --transport http meridian-flow https://<flow-origin>/mcp
```

Run `/mcp` inside Claude Code if it does not prompt for OAuth sign-in immediately.

### Codex

```bash
codex mcp add meridian-flow --url https://<flow-origin>/mcp
```

Then authenticate with:

```bash
codex mcp login meridian-flow
```

### OpenCode

Add Flow to your `opencode.json` (project or `~/.config/opencode/opencode.json`):

```json
{
  "mcp": {
    "meridian-flow": {
      "type": "remote",
      "url": "https://<flow-origin>/mcp"
    }
  }
}
```

OpenCode starts the OAuth flow the first time it connects.

## 2. Optional: pin a Space with `meridian.toml`

If you only have one Space, `space(command: "open")` picks it when your CLI omits the `space` argument. If you have multiple Spaces and keep a local folder or Git repo for a project, add a `meridian.toml` file in that folder:

```toml
[flow]
space_id = "<space-id-or-name>"
```

`space_id` accepts a Space's slug, ID, or exact name.

## 3. Drop-in CLI skill

Save this skill to `~/.claude/skills/meridian-flow/SKILL.md` (or your project's skills directory) so your local CLI checks `meridian.toml` first and only lists Spaces when needed:

````markdown
---
name: meridian-flow
description: Read and edit documents in Meridian Flow Spaces over the meridian-flow MCP server. Load when the user mentions a Flow Space, chapter, scene, draft, or Work.
---

# Meridian Flow MCP

1. Check for `meridian.toml` in the current directory (or parent repo root) and read `[flow] space_id` if present.
2. Call `space(command: "open")` once, passing that `space_id` as `space` (or, with several Spaces and no `space_id`, call `space(command: "list")` first and pick or ask the user). It returns the chat's handle, such as `ashen-vale/c14` (recorded for that chat so it keeps working even if the Space is renamed or its slug is taken over), and the guide for that Space.
3. Pass that `chat` on every other Flow tool call (`read`, `ls`, `grep`, `write`, `edit`, `work`, `comment`); only `space open` takes `space`. To work in another Space, open it too and use that chat's ID there.
4. Respect the writer's Draft / Auto-apply setting in Flow. Edits land in the connected-app chat that `space open` created, where the writer can review, apply, discard, or undo them.
````

## What happens in Meridian Flow

- Read-only calls (`read`, `ls`, `grep`, `work list`/`show`, `comment list`/`read`) run without adding noise to your chat list.
- Editing calls appear in the connected-app chat that `space open` created (one per open, not per Space), named after your app (or **Connected app** when no name is sent). From there you can switch the **Work** or **Draft / Auto-apply** mode, review drafts in the **Draft dock**, undo edits, or click **Continue in chat** to carry on inside Meridian Flow. Your app hears about a Work or mode switch, or an undo, in a `<system_update>` block on its next tool call.

## Waking your app when a message arrives

When another Flow chat, a subagent or the writer sends something to your app's chat, it waits
there and arrives in a `<system_update>` on the app's next Flow tool call. Apps that support MCP
Events can also be woken so they make that call themselves: Flow offers one event,
`flow.chat.inbox`, scoped to a chat handle.

- **Claude Code** (2.1.349 or later, `CLAUDE_CODE_EXPERIMENTAL_MCP_EVENTS=1`, interactive
  session): after `space open`, ask Claude to subscribe to `flow.chat.inbox` for that chat and
  approve the prompt. The subscription lasts as long as the session.
- **ChatGPT** (cloud conversations): can subscribe by webhook. Flow implements ChatGPT's webhook contract, but it has only been checked against a local test receiver, not a live ChatGPT conversation.
- Claude.ai, Claude Desktop chat and Cursor have no Events; they get messages on their next call.

The event says only who the item is from; the item itself still comes with the next call.

## Disconnect an app

Open **Settings → Connected apps** (or click **Manage** in the connected-app chat header) to view connected apps and disconnect any app from your account. Disconnected apps receive a `401` challenge on their next request and must sign in again to reconnect; their event subscriptions end with the grant.
