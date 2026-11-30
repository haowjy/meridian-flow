import { Link } from "@tanstack/react-router";
import { LegalPage } from "./LegalPage";
import { OperatorName, SupportEmail } from "./operator";

export function TermsOfService() {
  return (
    <LegalPage title="Terms of service">
      <p>
        These terms are an agreement between you and <OperatorName /> (“we”, “us”) for the Meridian
        Flow website, app and related services (the “service”). By creating an account or using the
        service, you accept these terms and our <Link to="/privacy">privacy policy</Link>.
      </p>

      <h2>Your account</h2>
      <p>
        You must be at least 13 years old, and old enough in your country to agree to these terms,
        to use the service. If you are under the age of majority where you live, a parent or
        guardian must agree to them for you. You are responsible for your account and everything
        done in it.
      </p>

      <h2>Your content</h2>
      <p>
        Your content is everything you put into the service, and what the AI writes for you. You own
        it. You give us a worldwide, non-exclusive, royalty-free license to host, store, copy,
        process, transmit, display and adapt your content, and to let our service providers do the
        same, to operate, provide, improve and develop the service. You confirm you have the rights
        needed to give us this license. We may remove content we believe breaks these terms or the
        law. If you send us feedback, we may use it freely.
      </p>
      <p>
        AI output can be wrong or similar to existing text. You are responsible for how you use it,
        and your requests must follow the usage policies of the AI model providers. Services you
        connect, and web addresses you give the app, are run by others under their own terms; we are
        not responsible for them.
      </p>

      <h2>Acceptable use</h2>
      <p>
        Don’t use the service to break the law or infringe anyone’s rights; harass or defraud
        anyone; access other people’s accounts or data; get around security, limits or payment;
        attack, overload or disrupt the service; or copy, scrape, reverse engineer or resell it.
      </p>

      <h2>Plans and payment</h2>
      <p>
        Paid plans are billed monthly in advance through Stripe and{" "}
        <b>renew automatically each month at the current price until you cancel</b>. You authorize
        us to charge your payment method each month. You can cancel at any time with{" "}
        <b>Manage or cancel plan</b> on the billing page in the app, which stops future renewals. A
        plan’s monthly credits are for its month and don’t carry over. Extra credits you buy never
        expire. Each AI request uses credits according to the model’s price. Prices don’t include
        taxes unless stated.{" "}
        <b>Payments are non-refundable, except where the law requires a refund.</b>
      </p>
      <p>
        We may change the service, its features, plans, prices and credit allowances, or suspend or
        discontinue any part of it, at any time, with or without notice.
      </p>

      <h2>Termination</h2>
      <p>
        We may suspend or terminate your account or access at any time, for any reason, with or
        without notice. You may stop using the service at any time and ask us to delete your account
        at <SupportEmail />. Terms that by their nature should survive termination do.
      </p>

      <h2>Disclaimers and liability</h2>
      <p>
        <b>
          The service, including AI output, is provided “as is” and “as available”, without
          warranties of any kind, express or implied, including merchantability, fitness for a
          particular purpose and non-infringement. We don’t promise that it will be uninterrupted,
          secure or error-free, or that your content won’t be lost.
        </b>
      </p>
      <p>
        <b>
          To the fullest extent the law allows, we are not liable for any indirect, incidental,
          special, consequential or punitive damages, or for lost profits, revenue or data, and our
          total liability for all claims related to the service is limited to the greater of what
          you paid us in the 12 months before the claim and 100 US dollars.
        </b>
      </p>
      <p>
        You will indemnify us against third-party claims, losses and costs, including reasonable
        legal fees, arising from your content, your use of the service or your breach of these
        terms.
      </p>

      <h2>Copyright complaints</h2>
      <p>
        Send copyright complaints to <SupportEmail /> with the information 17 U.S.C. § 512(c)(3)
        requires. We may remove the material and terminate repeat infringers’ accounts.
      </p>

      <h2>Law</h2>
      <p>
        These terms are governed by the laws of the State of New York, USA, without regard to its
        conflict-of-law rules. Disputes go to the state and federal courts in Monroe County, New
        York.
      </p>

      <h2>Changes and general terms</h2>
      <p>
        We may change these terms at any time by posting a new version here; changes take effect
        when posted, and using the service after that means you accept them. These terms and the
        privacy policy are the entire agreement between you and us about the service. If part of
        them is unenforceable, the rest stays in effect. Not enforcing a term doesn’t waive it. You
        may not transfer these terms without our written permission; we may transfer them. We aren’t
        liable for failures caused by events beyond our reasonable control. Questions go to{" "}
        <SupportEmail />.
      </p>
    </LegalPage>
  );
}
