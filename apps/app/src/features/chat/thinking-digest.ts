import { i18n } from "@lingui/core";
import { plural, t } from "@lingui/core/macro";
import { type FoldDigest, humanizeSkillSlug } from "@meridian/thread-client";
import { returnedWriteNoticeCopy } from "@/client/query/owner-fate-copy";

export function thinkingDigest(digest: FoldDigest): string | null {
  if (digest.returnedWrite) return returnedWriteNoticeCopy(digest.returnedWrite);
  const clauses: string[] = [];

  if (digest.invokedSkills.length > 0) {
    const skills = new Intl.ListFormat(i18n.locale, {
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
  const { steps, failed } = digest;
  if (steps > 0 && failed > 0) {
    clauses.push(
      plural(steps + failed, {
        one: "# step",
        other: "# steps",
      }),
    );
    clauses.push(t`${failed} failed`);
  } else if (failed > 0) {
    clauses.push(
      plural(failed, {
        one: "# step failed",
        other: "# steps failed",
      }),
    );
  } else if (steps > 0) {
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
