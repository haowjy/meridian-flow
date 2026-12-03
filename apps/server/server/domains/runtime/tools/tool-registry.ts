import type { ToolPolicy } from "@meridian/contracts/agents";
import type { Tool } from "@meridian-flow/runtime/gateway";
import type { ToolRegistration, ToolRegistry } from "./types.js";

export interface CreateToolRegistryOptions {
  registrations?: ToolRegistration[];
}

export function createToolRegistry(options: CreateToolRegistryOptions = {}): ToolRegistry {
  const registrations = new Map<string, ToolRegistration>();

  function addRegistration(registration: ToolRegistration): void {
    const name = registration.definition.name;
    if ("allOf" in registration.definition.inputSchema) {
      throw new Error(
        `Tool ${name}: root allOf is unsupported at registration; use an object or command union`,
      );
    }
    if (registrations.has(name)) {
      throw new Error(`Tool registration already exists for name: ${name}`);
    }
    registrations.set(name, registration);
  }

  for (const registration of options.registrations ?? []) {
    addRegistration(registration);
  }

  return {
    register(registration: ToolRegistration): void {
      addRegistration(registration);
    },

    getDefinitions(): Tool[] {
      return [...registrations.values()]
        .filter(
          (registration) =>
            registration.execution.type === "server" && registration.advertise !== false,
        )
        .map(({ definition }) => definition);
    },

    getRegistration(name: string): ToolRegistration | undefined {
      return registrations.get(name);
    },
  };
}

export function deferredToolDefinition(
  registry: ToolRegistry,
  policy: ToolPolicy | undefined,
  advertised: readonly Tool[],
  name: string,
): Tool | undefined {
  if (!policy?.has(name) || advertised.some((tool) => tool.name === name)) return undefined;
  const registration = registry.getRegistration(name);
  if (registration?.advertise === false && registration.execution.type === "server") {
    return registration.definition;
  }
}
