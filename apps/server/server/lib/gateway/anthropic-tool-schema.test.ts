import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { numberedView } from "@meridian/agent-edit";
import { editToolInputSchema } from "@meridian/agent-edit/integration";
import { effortLevels } from "@meridian-flow/mars-schema";
import { createGateway, type GenerateRequest, user } from "@meridian-flow/runtime/gateway";
import { expect, it } from "vitest";
import { WorkCommandSchema } from "../../domains/runtime/tools/core-tools.js";
import { modelToolSchema } from "../../domains/runtime/tools/model-tool-schema.js";

type WireTool = { input_schema: { properties: Record<string, { description: string }> } };

async function wireTools(
  request: Omit<GenerateRequest, "model" | "messages">,
  model: { id: string; maxOutputTokens: number },
  providerId: string,
): Promise<WireTool[]> {
  const bodies: { tools: WireTool[] }[] = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      bodies.push(JSON.parse(raw));
      res.statusCode = 400;
      res.end('{"error":{"message":"captured"}}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const reasoning =
      providerId === "deepseek"
        ? {
            efforts: ["none", "low", "high", "max"] as const,
            thinksByDefault: true as const,
          }
        : { efforts: ["low", "medium", "high", "max"] as const };
    const gateway = createGateway({
      reasoningLevels: effortLevels(),
      providers: [
        {
          id: providerId,
          adapter: "anthropic",
          baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
          models: [
            {
              ...model,
              provider: providerId,
              tokenizer: "anthropic",
              displayName: model.id,
              contextWindow: 200_000,
              ...(providerId === "anthropic" ? { projectToolSchema: true as const } : {}),
              reasoning,
              promptCache:
                providerId === "deepseek"
                  ? { kind: "automatic" as const, shortTtlSeconds: null, longTtlSeconds: null }
                  : { kind: "explicit" as const, shortTtlSeconds: 300, longTtlSeconds: 3600 },
              inputModalities: ["text"],
            },
          ],
        },
      ],
      defaultModel: model.id,
    });
    for await (const _ of gateway.stream({
      ...request,
      model: model.id,
      messages: [user("Hello")],
    }));
    return bodies[0].tools;
  } finally {
    server.close();
  }
}

it("projects a frozen Work union but sends flat schemas unchanged", async () => {
  const branches = [
    {
      type: "object",
      additionalProperties: false,
      description: "List Works.",
      required: ["command"],
      properties: { command: { const: "list" }, archived: { type: "boolean" } },
    },
    {
      type: "object",
      additionalProperties: false,
      description: "Show one Work.",
      required: ["command", "work"],
      properties: {
        command: { const: "show" },
        work: { type: "string", description: "Work handle." },
      },
    },
  ];
  const work = {
    type: "function" as const,
    name: "work",
    description: "Manage Works",
    inputSchema: modelToolSchema(WorkCommandSchema),
  };
  const edit = {
    type: "function" as const,
    name: "edit",
    description: "Edit a document",
    inputSchema: modelToolSchema(editToolInputSchema(numberedView.descriptions)),
  };
  const request = {
    promptCacheRetention: "short" as const,
    tools: [{ ...work, name: "old_work", inputSchema: { oneOf: branches } }, work, edit],
  };
  const model = { id: "claude-sonnet-5-5", maxOutputTokens: 128_000 };
  const [frozen, flatWork, flatEdit] = await wireTools(request, model, "anthropic");
  const guidance = frozen.input_schema.properties.command.description;
  expect(guidance).toContain("list: List Works.");
  expect(guidance).toContain("show: Show one Work.");
  expect(guidance).toContain("Required fields: command, work.");
  expect(guidance).toContain("Allowed fields: command, archived.");
  expect(frozen.input_schema.properties.work.description).toContain("[show]");
  expect(frozen.input_schema.properties.work.description).toContain("Work handle.");
  expect(frozen.input_schema).not.toHaveProperty("oneOf");
  expect(flatWork.input_schema).toEqual(work.inputSchema);
  expect(flatWork.input_schema).not.toHaveProperty("oneOf");
  expect(flatEdit.input_schema).toEqual(edit.inputSchema);

  const anyOfTools = await wireTools(
    { ...request, tools: [{ ...work, inputSchema: { anyOf: branches } }] },
    model,
    "anthropic",
  );
  expect(anyOfTools[0].input_schema).toEqual(frozen.input_schema);
  const deepseekTools = await wireTools(
    request,
    { id: "deepseek-flash", maxOutputTokens: 65_536 },
    "deepseek",
  );
  expect(deepseekTools.map((tool) => tool.input_schema)).toEqual(
    request.tools.map((tool) => tool.inputSchema),
  );
});
