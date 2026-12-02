import { bodyOf, readSkill } from "./mars.js";

export interface SkillListing {
  slug: string;
  name: string;
  description: string;
  body: string;
  userInvocable: boolean;
  modelInvocable: boolean;
}

export function skillListingFromMarkdown(
  raw: string,
  fileSlug: string,
  slug = fileSlug,
): SkillListing {
  const reading = readSkill(fileSlug, raw);
  const { fields } = reading;
  if (!fields) {
    return {
      slug,
      name: slug,
      description: "",
      body: raw,
      userInvocable: true,
      modelInvocable: true,
    };
  }
  return {
    slug,
    name: fields.name ?? slug,
    description: fields.description ?? "",
    body: bodyOf(reading),
    userInvocable: fields["user-invocable"],
    modelInvocable: fields["model-invocable"],
  };
}
