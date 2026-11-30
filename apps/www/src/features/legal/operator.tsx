type Operator = {
  name: string | null;
  email: string | null;
  governingLaw: string | null;
  effectiveDate: string | null;
};

// The owner fills these before launch; until then each shows as a marked blank on the page.
export const OPERATOR: Operator = {
  name: null,
  email: null,
  governingLaw: null,
  effectiveDate: null,
};

export function Fill({ value, blank }: { value: string | null; blank: string }) {
  return value ?? <mark className="blank">[{blank}]</mark>;
}

export function OperatorName() {
  return <Fill value={OPERATOR.name} blank="Operator's legal name" />;
}

export function SupportEmail() {
  return OPERATOR.email ? (
    <a href={`mailto:${OPERATOR.email}`}>{OPERATOR.email}</a>
  ) : (
    <Fill value={null} blank="Support email" />
  );
}
