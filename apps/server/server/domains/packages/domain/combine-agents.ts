import type { AgentsLevel } from "@meridian/contracts/agents";

export interface LevelItems<T> {
  level: AgentsLevel;
  root: Array<{ name: string; value: T }>;
  imports: Array<{ package: string; items: Array<{ name: string; value: T }> }>;
}

export interface Combined<T> {
  slug: string;
  level: AgentsLevel;
  shadows: AgentsLevel[];
  value: T | null;
  clash?: string;
  contenders?: T[];
}

type Entry<T> = Pick<Combined<T>, "value" | "clash" | "contenders">;

function withinLevel<T>(level: LevelItems<T>): {
  active: Map<string, Entry<T>>;
  hidden: Array<{ slug: string; value: T }>;
} {
  const names = new Map<string, Entry<T>>();
  for (const { name, value } of level.root) names.set(name, { value });

  const hidden: Array<{ slug: string; value: T }> = [];
  const bringers = new Map<string, Array<{ package: string; value: T }>>();
  for (const pkg of level.imports) {
    for (const { name, value } of pkg.items) {
      if (names.has(name)) {
        hidden.push({ slug: name, value });
        continue;
      }
      bringers.set(name, [...(bringers.get(name) ?? []), { package: pkg.package, value }]);
    }
  }
  const renamed: Array<[string, Array<{ package: string; value: T }>]> = [];
  for (const [name, list] of bringers) {
    if (list.length === 1) names.set(name, { value: list[0].value });
    else renamed.push([name, list]);
  }
  for (const [name, list] of renamed) {
    const choices = list.map((item) => `${name}__${item.package}`);
    names.set(name, {
      value: null,
      contenders: list.map(({ value }) => value),
      clash: `Two packages bring ${name}: choose ${choices.join(" or ")}`,
    });
  }
  for (const [name, list] of renamed) {
    for (const { package: pkg, value } of list) {
      const slug = `${name}__${pkg}`;
      const taken = names.get(slug);
      names.set(
        slug,
        taken
          ? { value: null, clash: `${slug} is both a renamed ${name} and another Agent` }
          : { value },
      );
    }
  }
  return { active: names, hidden };
}

export interface Layered<T> extends Combined<T> {
  hiddenBy: AgentsLevel | null;
}

export function layerByName<T>(levels: LevelItems<T>[]): Layered<T>[] {
  const all: Layered<T>[] = [];
  const top = new Map<string, Layered<T>>();
  for (const level of levels) {
    const { active, hidden } = withinLevel(level);
    for (const { slug, value } of hidden) {
      all.push({ slug, level: level.level, shadows: [], value, hiddenBy: level.level });
    }
    for (const [slug, entry] of active) {
      const below = top.get(slug);
      if (below) below.hiddenBy = level.level;
      const layered: Layered<T> = {
        slug,
        level: level.level,
        shadows: below ? [below.level, ...below.shadows] : [],
        ...entry,
        hiddenBy: null,
      };
      top.set(slug, layered);
      all.push(layered);
    }
  }
  return all;
}
