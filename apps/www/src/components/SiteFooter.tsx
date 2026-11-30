import { Link } from "@tanstack/react-router";

export function SiteFooter() {
  return (
    <footer className="site-foot" data-ui-theme="dark">
      <span>Meridian Flow</span>
      <nav aria-label="Site">
        <Link to="/support">Support</Link>
        <Link to="/privacy">Privacy</Link>
        <Link to="/terms">Terms</Link>
      </nav>
    </footer>
  );
}
