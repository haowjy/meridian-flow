export const OPERATOR = {
  name: "Jimmy Jinghao Yao",
  email: "help@meridian-flow.com",
  // The owner fills this before launch; until then it shows as a marked blank on the page.
  effectiveDate: null as string | null,
};

export function Fill({ value, blank }: { value: string | null; blank: string }) {
  return value ?? <mark className="blank">[{blank}]</mark>;
}

export function OperatorName() {
  return <>{OPERATOR.name}, doing business as Meridian Flow</>;
}

export function SupportEmail() {
  return <a href={`mailto:${OPERATOR.email}`}>{OPERATOR.email}</a>;
}
