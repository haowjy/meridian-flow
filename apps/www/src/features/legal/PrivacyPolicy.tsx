import { Link } from "@tanstack/react-router";
import { LegalPage } from "./LegalPage";
import { OperatorName, SupportEmail } from "./operator";

export function PrivacyPolicy() {
  return (
    <LegalPage title="Privacy policy">
      <p>
        Meridian Flow is a writing app for fiction. It is run by <OperatorName /> (“we”). This page
        says what we collect when you use it, why, who else handles it, and how to have it deleted.
        Questions go to <SupportEmail />.
      </p>

      <h2>What we collect</h2>
      <ul>
        <li>
          <b>Your account.</b> Your name, email address and profile picture, which your sign-in
          provider passes to us when you sign up.
        </li>
        <li>
          <b>Your writing.</b> Everything you put in the app: projects, chapters, notes, chats with
          the AI, files you upload or import, and the Agents and settings you save.
        </li>
        <li>
          <b>Payments.</b> Your plan, what you bought and when, your balance, and how much each AI
          request cost. Stripe takes your card details; we never see or store them.
        </li>
        <li>
          <b>Services you connect.</b> The address of each service you connect for the AI to use (an
          MCP server), and the access token you give for it, which we store encrypted.
        </li>
        <li>
          <b>Technical records.</b> Server logs with your IP address, browser type, and errors,
          which we use to keep the service running and fix bugs.
        </li>
      </ul>
      <p>
        We use a cookie to keep you signed in, and a short-lived one while you sign in. Your browser
        keeps a copy of the documents you open so you can keep writing offline, along with drafts
        and display settings; the document copies are deleted when you sign out. We use no
        advertising or analytics cookies.
      </p>

      <h2>How we use it</h2>
      <p>
        To run the app for you: store and sync your writing, answer your AI requests, bill you for
        them, and help when you contact support. We also use it to keep the service secure and to
        find and fix problems. We don’t sell your information and don’t show ads.
      </p>

      <h2>AI requests</h2>
      <p>
        When you chat with the AI or an Agent works on your project, we send your request to the AI
        model provider that runs the chosen model, along with the parts of your project the request
        needs: the chat so far, the documents it reads, and your notes. Those providers are
        Anthropic, OpenAI, Google and DeepInfra, which runs open models such as DeepSeek’s on its
        own servers. Each processes the request to produce a reply and handles it under its own API
        terms. Meridian Flow does not train AI models on your writing.
      </p>
      <p>
        When the AI uses a service you connected, we send that service what the AI asks of it, which
        can include parts of your project.
      </p>

      <h2>Who else handles your information</h2>
      <ul>
        <li>WorkOS, which runs sign-in.</li>
        <li>Stripe, which takes payments and manages subscriptions.</li>
        <li>The AI model providers named above.</li>
        <li>
          Services you connect for the AI to use, and the web addresses you give the app, such as an
          image’s address: we contact them for you, and each receives what that request carries.
        </li>
        <li>The companies that host our servers, database and file storage.</li>
      </ul>
      <p>
        Each gets only what its job needs. We also disclose information when the law requires it.
        These companies may process data in other countries, including the United States.
      </p>

      <h2>How long we keep it</h2>
      <p>
        We keep your account and writing while your account is open. You can export a project as a
        ZIP file from the app at any time. To delete your account and everything in it, email{" "}
        <SupportEmail /> from the address you sign in with. We delete it within 30 days. Payment
        records we must keep for tax and accounting stay for as long as the law requires, and copies
        in backups are removed as those backups expire.
      </p>

      <h2>Your rights</h2>
      <p>
        You can ask to see the information we hold about you, correct it, get a copy, or have it
        deleted. Email <SupportEmail />. Depending on where you live, you may also have the right to
        complain to your data protection authority.
      </p>

      <h2>Children</h2>
      <p>
        Meridian Flow is not for children under 13, or under the age your country sets for agreeing
        to data processing. If a child has signed up, email us and we will delete the account.
      </p>

      <h2>Changes</h2>
      <p>
        When this policy changes, we update it here and change the date above. If a change affects
        how we use information you already gave us, we tell you before it takes effect. The{" "}
        <Link to="/terms">terms of service</Link> cover the rest of your agreement with us.
      </p>
    </LegalPage>
  );
}
