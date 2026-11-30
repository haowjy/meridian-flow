import { i18n } from "@lingui/core";
import { plural, t } from "@lingui/core/macro";
import {
  type FoldDigest,
  humanizeSkillSlug,
  type ReturnedWriteNotice,
} from "@meridian/thread-client";

export function returnedWriteNoticeCopy(why: ReturnedWriteNotice): string {
  switch (why) {
    case "work_archived":
      return t`Saved in the archived Work. Unarchive to see it.`;
    case "work_deleted":
      return t`Saved in the deleted Work. Restore it to see the change.`;
    case "chat_frozen":
      return t`Saved in the deleted chat. Restore it to see the change.`;
    case "purged":
      return t`Draft gone. Change not saved.`;
  }
}

export function thinkingDigest(digest: FoldDigest): string | null {
  if (digest.returnedWrite) return returnedWriteNoticeCopy(digest.returnedWrite);
  const clauses: string[] = [];

  if (digest.invokedSkills.length > 0) {
    const skills = new Intl.ListFormat(i18n.locale || undefined, {
      style: "long",
      type: "conjunction",
    }).format(digest.invokedSkills.map((slug) => `'${humanizeSkillSlug(slug)}'`));
    clauses.push(t`Invoked ${skills}`);
  }

  if (digest.readDocuments > 0) {
    clauses.push(
      plural(digest.readDocuments, {
        one: "read # document",
        other: "read # documents",
      }),
    );
  }
  const { steps } = digest;
  if (steps > 0) {
    clauses.push(
      plural(steps, {
        one: "# step",
        other: "# steps",
      }),
    );
  }

  const text = clauses.join(", ");
  return text ? capitalizeFirst(text) : null;
}

function capitalizeFirst(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}
