import { Link } from "@tanstack/react-router";
import { LegalPage } from "./LegalPage";
import { OperatorName, SupportEmail } from "./operator";

export function TermsOfService() {
  return (
    <LegalPage title="Terms of service">
      <p>
        These terms are the agreement between you and <OperatorName /> (“we”) for using Meridian
        Flow. By creating an account you accept them. The <Link to="/privacy">privacy policy</Link>{" "}
        says how we handle your information.
      </p>

      <h2>Your account</h2>
      <p>
        You need to be at least 13, or the age your country sets for agreeing to these terms, to use
        Meridian Flow. Keep your sign-in secure: what happens in your account is your
        responsibility.
      </p>

      <h2>Your writing is yours</h2>
      <p>
        You own what you write in Meridian Flow. Whatever rights we have in what the AI writes for
        you, we assign to you. You give us permission to store it, process it, and send it to AI
        model providers, only so we can run the app for you. That permission ends when you delete
        the writing or your account.
      </p>

      <h2>AI output</h2>
      <p>
        AI can be wrong, inconsistent with your story, or close to text that already exists. Read
        what it writes before you publish it. You decide what to publish and are responsible for it.
      </p>

      <h2>Plans and payment</h2>
      <p>
        You can use Meridian Flow for free: the free plan includes a monthly amount of AI usage.
        Paid plans renew monthly and include more. A plan’s usage is for its month, and what is left
        at the end of the month doesn’t carry over. You can also buy extra usage, which doesn’t
        expire. Each AI request uses part of your usage, according to the model’s price. Stripe
        handles payment. You can cancel your plan at any time from the billing page. Payments are
        not refunded except where the law requires it; if something went wrong, email{" "}
        <SupportEmail /> and we will look at it.
      </p>

      <h2>Fair use</h2>
      <p>
        Don’t use Meridian Flow to break the law, to attack or overload the service, to get around
        what you paid for, or to resell access. The AI model providers have their own usage
        policies, and your requests must follow them too. We may suspend an account that breaks
        these rules; we will tell you why and, where we can, give you time to export your work.
      </p>

      <h2>The service</h2>
      <p>
        We keep improving Meridian Flow, so features change. We try to keep it running and your work
        safe, but the service is provided as it is, without warranties beyond those the law
        requires. Keep your own copies of work that matters: you can export any project as a ZIP
        file.
      </p>

      <h2>Liability</h2>
      <p>
        As far as the law allows, we are not liable for indirect or consequential losses, such as
        lost profits, and our total liability to you is limited to what you paid us in the 12 months
        before the claim. Nothing here limits rights that the law says can’t be limited.
      </p>

      <h2>Ending</h2>
      <p>
        You can stop using Meridian Flow at any time and ask us to delete your account. We may end
        the service for everyone with at least 30 days’ notice, and give you time to export your
        work.
      </p>

      <h2>Law</h2>
      <p>
        These terms are governed by the laws of the State of New York, USA. Disputes go to the state
        and federal courts in Monroe County, New York.
      </p>

      <h2>Changes</h2>
      <p>
        When these terms change, we update them here and change the date above. For a change that
        matters to you, we tell you before it takes effect. Questions go to <SupportEmail />.
      </p>
    </LegalPage>
  );
}
