import { LegalPage } from "./LegalPage";
import { SupportEmail } from "./operator";

export function SupportPage() {
  return (
    <LegalPage title="Support" dated={false}>
      <p className="legal-lead">
        Email <SupportEmail /> with any question about Meridian Flow.
      </p>

      <h2>Something isn’t working</h2>
      <p>
        Say what you did, what you expected, and what happened instead. The project and chapter
        names help us find it. A screenshot helps more.
      </p>

      <h2>Billing</h2>
      <p>
        Your plan, credits and recent payments are on the billing page in the app.{" "}
        <b>Manage or cancel plan</b> there opens Stripe, where you can update your card or cancel.
        For a charge you don’t recognise, email us from the address you sign in with.
      </p>

      <h2>Deleting your account</h2>
      <p>
        Email us from the address you sign in with and we delete your account. The privacy policy
        says what we may keep afterwards. Export any project you want to keep first: the app saves
        it as a ZIP file.
      </p>
    </LegalPage>
  );
}
