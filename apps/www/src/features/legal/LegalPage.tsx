import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { Fill, OPERATOR } from "./operator";

export function LegalPage({
  title,
  dated = true,
  children,
}: {
  title: string;
  dated?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="legal" data-ui-theme="dark">
      <header className="legal-bar">
        <Link className="word" to="/">
          Meridian Flow
        </Link>
      </header>
      <main className="legal-body">
        <h1>{title}</h1>
        {dated ? (
          <p className="legal-date">
            Effective <Fill value={OPERATOR.effectiveDate} blank="Effective date" />
          </p>
        ) : null}
        {children}
      </main>
    </div>
  );
}
