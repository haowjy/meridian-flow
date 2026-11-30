type Operator = {
  name: string | null;
  email: string;
  effectiveDate: string | null;
};

// The owner fills these before launch; until then each shows as a marked blank on the page.
export const OPERATOR: Operator = {
  name: null,
  email: "help@meridian-flow.com",
  effectiveDate: null,
};

export function Fill({ value, blank }: { value: string | null; blank: string }) {
  return value ?? <mark className="blank">[{blank}]</mark>;
}

export function OperatorName() {
  return (
    <>
      <Fill value={OPERATOR.name} blank="Operator's legal name" />, doing business as Meridian Flow
    </>
  );
}

export function SupportEmail() {
  return <a href={`mailto:${OPERATOR.email}`}>{OPERATOR.email}</a>;
}
