import {
  type AgentPermission,
  projectToolPolicy,
  type ResolvedAgentConfiguration,
  toolsBeyond,
} from "@meridian/contracts/agents";
import type { ThreadId } from "@meridian/contracts/runtime";
import type { Thread } from "@meridian/contracts/threads";
import { describe as __mergedSuite, expect, it } from "vitest";
import type { AgentRevisionBinding } from "../../packages/index.js";
import { actionPolicy } from "./permissions/action-policy.js";
import { type AgentChain, chainPermission, readAgentChain } from "./permissions/agent-chain.js";

__mergedSuite("action-policy.test.ts", () => {
  function chain(...permissions: AgentPermission[]): AgentChain {
    return permissions.map((permission, index) => ({
      threadId: `thread-${index}` as ThreadId,
      permission,
    }));
  }

  __mergedSuite("actionPolicy", () => {
    it("denies Work changes to a default-edit child under a read parent", () => {
      expect(actionPolicy(chainPermission(chain("edit", "read")), "work.archive")).toBe("deny");
      expect(actionPolicy(chainPermission(chain("edit", "read")), "work.switch")).toBe("deny");
      expect(actionPolicy(chainPermission(chain("edit", "read")), "work.write_mode")).toBe("deny");
      expect(actionPolicy(chainPermission(chain("edit", "read")), "work.show")).toBe("allow");
      expect(actionPolicy("edit", "work.switch")).toBe("allow");
      expect(actionPolicy("edit", "work.write_mode")).toBe("allow");
    });
  });
});

__mergedSuite("agent-chain.test.ts", () => {
  function config(input: Partial<ResolvedAgentConfiguration> = {}): ResolvedAgentConfiguration {
    return {
      model: "m",
      skills: { load: [], available: [] },
      namedTargets: [],
      agents: {},
      permission: "edit",
      ...input,
    };
  }

  __mergedSuite("readAgentChain", () => {
    it("returns each link's own permission up to the root, read fresh per call", async () => {
      const threads = new Map([
        [
          "parent",
          { id: "parent", projectId: "project", rootThreadId: "parent", parentThreadId: null },
        ],
        [
          "child",
          { id: "child", projectId: "project", rootThreadId: "parent", parentThreadId: "parent" },
        ],
      ]);
      const permissions = new Map<string, AgentPermission>([
        ["parent", "read"],
        ["child", "edit"],
      ]);
      const deps = {
        threads: {
          findByIdIncludingDeleted: async (id: ThreadId) => {
            const thread = threads.get(id) as Thread | undefined;
            return thread ? { ...thread, project: null } : null;
          },
        },
        agentRevisions: {
          readThreadBinding: async (id: string) => {
            const permission = permissions.get(id);
            return permission
              ? ({ configuration: config({ permission }) } as AgentRevisionBinding)
              : undefined;
          },
        },
      };
      expect(await readAgentChain(deps, "child" as ThreadId)).toEqual([
        {
          threadId: "child",
          permission: "edit",
        },
        {
          threadId: "parent",
          permission: "read",
        },
      ]);
      permissions.set("parent", "edit");
      expect((await readAgentChain(deps, "child" as ThreadId))[1]?.permission).toBe("edit");
    });
  });
});

__mergedSuite("tool-policy.test.ts", () => {
  const PRIMARY_DEFAULT = [
    "ask_user",
    "bash",
    "comment",
    "delete",
    "edit",
    "move",
    "undo",
    "ls",
    "mcp_call",
    "mcp_run",
    "mcp_describe",
    "read",
    "grep",
    "save_agents",
    "skill",
    "spawn",
    "standing",
    "thread_history",
    "thread_ls",
    "thread_message",
    "thread_report",
    "web_fetch",
    "web_search",
    "work",
    "write",
  ];

  const names = (...args: Parameters<typeof projectToolPolicy>) =>
    [...projectToolPolicy(...args)].sort();

  __mergedSuite("projectToolPolicy", () => {
    it.each([
      ["an empty allow-list keeps standing", { tools: [] }, "primary", ["standing"]],
      [
        "return_result on a primary",
        { tools: ["read", "return_result"] },
        "primary",
        ["read", "standing"],
      ],
      [
        "a child honors an explicit denial of return_result",
        { "disallowed-tools": ["return_result"] },
        "subagent",
        PRIMARY_DEFAULT.filter((n) => n !== "ask_user").sort(),
      ],
      [
        "denying write also removes save_agents from the allow-list",
        { tools: ["read", "write", "save_agents"], "disallowed-tools": ["write"] },
        "primary",
        ["read", "standing"],
      ],
    ] as const)("%s", (_label, configuration, kind, expected) => {
      expect(
        names(
          configuration as unknown as Parameters<typeof projectToolPolicy>[0],
          kind as Parameters<typeof projectToolPolicy>[1],
        ),
      ).toEqual(expected);
    });
  });

  function config(input: Partial<ResolvedAgentConfiguration> = {}): ResolvedAgentConfiguration {
    return {
      model: "m",
      skills: { load: [], available: [] },
      namedTargets: [],
      agents: {},
      permission: "edit",
      ...input,
    };
  }

  __mergedSuite("toolsBeyondParent", () => {
    it("names the child's tools its parent lacks, never return_result", () => {
      const parent = config({ "disallowed-tools": ["write", "spawn"] });
      expect(toolsBeyond(parent, config())).toEqual([
        "edit",
        "write",
        "move",
        "delete",
        "undo",
        "save_agents",
        "spawn",
      ]);
      expect(toolsBeyond(parent, config({ tools: ["read", "return_result"] }))).toEqual([]);
    });
  });
});
