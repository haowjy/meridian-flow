import { Link } from "@tanstack/react-router";
import { LegalPage } from "./LegalPage";
import { OperatorName, SupportEmail } from "./operator";

export function PrivacyPolicy() {
  return (
    <LegalPage title="Privacy policy">
      <p>
        Meridian Flow is run by <OperatorName /> (“we”). This policy says what personal information
        we collect when you use Meridian Flow, how we use it and who we share it with. Contact:{" "}
        <SupportEmail />.
      </p>

      <h2>What we collect</h2>
      <ul>
        <li>
          <b>Account.</b> Your name, email address and profile picture, from your sign-in provider.
        </li>
        <li>
          <b>Content.</b> What you put into the app: projects, chapters, notes, AI chats, uploaded
          and imported files, Agents and settings.
        </li>
        <li>
          <b>Payments.</b> Your plan, purchases, balance and the cost of each AI request. Stripe
          collects your card details; we don’t receive them.
        </li>
        <li>
          <b>Connected services.</b> The address of each service you connect for the AI to use (an
          MCP server) and the access token you give for it.
        </li>
        <li>
          <b>Technical data.</b> Logs with your IP address, browser type and errors.
        </li>
        <li>
          <b>Usage data.</b> Basic product telemetry about which features you use and how they
          perform, without collecting your writing text. You can turn this off in Settings.
        </li>
        <li>
          <b>Messages.</b> What you send us when you contact us.
        </li>
      </ul>
      <p>
        We use cookies to keep you signed in. Your browser stores a copy of the documents you open
        so you can write offline, along with drafts and display settings. We don’t use advertising
        or analytics cookies, and we don’t respond to Do Not Track signals.
      </p>

      <h2>How we use it</h2>
      <p>
        To provide, operate, secure, improve and develop the service; to process your AI requests;
        to bill you; to communicate with you; and to comply with the law and enforce our{" "}
        <Link to="/terms">terms</Link>. Where data protection law asks for a legal basis, ours is
        performing our contract with you, our legitimate interest in running and improving the
        service, and legal obligations.
      </p>

      <h2>Who we share it with</h2>
      <ul>
        <li>WorkOS, which runs sign-in, and Stripe, which takes payments.</li>
        <li>
          AI model providers: Anthropic, OpenAI, Google and DeepInfra. When you use an AI feature,
          we send the provider your request and the parts of your content it needs, such as the chat
          so far and the documents it reads.
        </li>
        <li>
          Services you connect and web addresses you give the app, which receive what each request
          carries, possibly including parts of your content.
        </li>
        <li>Companies that host our servers, database and file storage.</li>
        <li>
          PostHog, which stores basic product telemetry (no writing text), and Sentry, which
          collects error and crash reports (no writing text).
        </li>
        <li>
          Others when the law requires it, to protect rights and safety, or as part of a sale or
          transfer of the service.
        </li>
      </ul>
      <p>
        We don’t sell your personal information or share it for targeted advertising. We and our
        providers process data in the United States and other countries.
      </p>

      <h2>How long we keep it</h2>
      <p>
        We keep your information while your account is open and afterwards as long as we need it for
        the purposes above, including legal, tax and accounting obligations and resolving disputes.
        You can export a project as a ZIP file from the app.
      </p>

      <h2>Your rights</h2>
      <p>
        Depending on where you live, including under the GDPR and California law, you may have the
        right to access, correct, delete or get a copy of your personal information, and to object
        to or restrict how we use it. To make a request, email <SupportEmail /> from the address you
        sign in with. We won’t treat you differently for using these rights. You may also complain
        to your data protection authority.
      </p>

      <h2>Children</h2>
      <p>
        Meridian Flow is not for children under 13. If we learn a child under 13 has an account, we
        delete it.
      </p>

      <h2>Changes</h2>
      <p>We may update this policy by posting a new version here with a new date.</p>
    </LegalPage>
  );
}
