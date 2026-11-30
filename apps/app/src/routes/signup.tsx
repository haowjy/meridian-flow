import { createFileRoute, redirect } from "@tanstack/react-router";
import { getAuth, getSignUpUrl } from "@workos/authkit-tanstack-react-start";
import { originalBrowserSearch, stringifyBrowserSearch } from "@/router-search";

// WorkOS seals the return path into a cookie capped at 3800 bytes; sign-up throws past it.
const BOOK_MAX_CHARS = 150;

export const Route = createFileRoute("/signup")({
  preload: false,
  loader: async ({ location }) => {
    const typed = new URLSearchParams(originalBrowserSearch(location.search)).get("book")?.trim();
    const book = typed && [...typed].slice(0, BOOK_MAX_CHARS).join("");
    const { user } = await getAuth();
    if (user) throw redirect(book ? { to: "/projects/new", search: { book } } : { to: "/" });
    const returnPathname = book ? `/projects/new${stringifyBrowserSearch({ book })}` : "/";
    throw redirect({ href: await getSignUpUrl({ data: { returnPathname } }) });
  },
});
