import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { hashlineView } from "@meridian/agent-edit";
import { editToolInputSchema } from "@meridian/agent-edit/integration";
import { effortLevels } from "@meridian-flow/mars-schema";
import { createGateway, type GenerateRequest, user } from "@meridian-flow/runtime/gateway";
import { expect, it } from "vitest";
import { WorkCommandSchema } from "../../domains/runtime/tools/core-tools.js";
import { modelToolSchema } from "../../domains/runtime/tools/model-tool-schema.js";

const skillTool = {
  type: "function" as const,
  name: "skill",
  description: "Load a skill",
};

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

it("projects the Work union for Anthropic without rewriting flat edit fields", async () => {
  {
    const inputSchema = modelToolSchema(WorkCommandSchema);
    const original = structuredClone(inputSchema);
    const request = {
      promptCacheRetention: "short" as const,
      tools: [{ ...skillTool, inputSchema }],
    };
    const tools = await wireTools(
      request,
      { id: "claude-sonnet-5-5", maxOutputTokens: 128_000 },
      "anthropic",
    );
    const advertised = tools[0];
    const branches = inputSchema.oneOf as Array<{
      description: string;
      required: string[];
      properties: Record<string, { const?: string; description?: string }>;
    }>;
    for (const branch of branches) {
      const command = branch.properties.command.const;
      const guidance = advertised.input_schema.properties.command.description;
      expect(guidance).toContain(`${command}: ${branch.description}`);
      expect(guidance).toContain(`Required fields: ${branch.required.join(", ")}.`);
      expect(guidance).toContain(`Allowed fields: ${Object.keys(branch.properties).join(", ")}.`);
      for (const [field, schema] of Object.entries(branch.properties)) {
        expect(advertised.input_schema.properties[field].description).toContain(`[${command}]`);
        if (schema.description)
          expect(advertised.input_schema.properties[field].description).toContain(
            schema.description,
          );
      }
    }
    expect(advertised.input_schema).not.toHaveProperty("oneOf");
    const { oneOf, ...root } = inputSchema;
    const anyOfRequest = {
      ...request,
      tools: [{ ...skillTool, inputSchema: { ...root, anyOf: oneOf } }],
    };
    const anyOfTools = await wireTools(
      anyOfRequest,
      { id: "claude-sonnet-5-5", maxOutputTokens: 128_000 },
      "anthropic",
    );
    expect(anyOfTools[0]).toHaveProperty("input_schema", advertised.input_schema);
    const deepseekTools = await wireTools(
      request,
      { id: "deepseek-flash", maxOutputTokens: 65_536 },
      "deepseek",
    );
    expect(deepseekTools[0]).toHaveProperty("input_schema", original);
    expect(inputSchema).toEqual(original);
  }

  const inputSchema = modelToolSchema(editToolInputSchema(hashlineView.descriptions));
  const request = {
    promptCacheRetention: "short" as const,
    tools: [{ ...skillTool, inputSchema }],
  };
  const tools = await wireTools(
    request,
    { id: "claude-sonnet-5-5", maxOutputTokens: 128_000 },
    "anthropic",
  );
  expect(tools[0]).toHaveProperty("input_schema", inputSchema);
  expect(Object.keys(tools[0].input_schema.properties)).toEqual(["path", "edits"]);
});
