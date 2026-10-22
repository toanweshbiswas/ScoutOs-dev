"use client";

import NextLink from "next/link";
import { useRouter as useNextRouter } from "next/navigation";
import { createContext, useContext, useMemo, type ComponentProps } from "react";
import { macRoute } from "@/lib/mac-routes";

// Links and navigation that work in both apps. On the website (and the Mac app's server-drawn pages) they are
// Next's own. Inside the Mac app's single page (components/mac/app.tsx), screens it draws from the on-device
// copy are switched by changing the address in place (history.pushState, which Next's router follows), so moving
// between Home, People, a person, Notes, groups and Search never waits on the server, and works offline.

const MacNav = createContext(false);

export function MacNavProvider({ children }: { children: React.ReactNode }) {
  return <MacNav.Provider value>{children}</MacNav.Provider>;
}

export const useInMacApp = () => useContext(MacNav);

function go(how: "push" | "replace", href: string, scroll = true) {
  if (how === "push") window.history.pushState(null, "", href);
  else window.history.replaceState(null, "", href);
  if (scroll) {
    document.getElementById("main")?.scrollTo(0, 0);
    window.scrollTo(0, 0);
  }
}

type NextRouter = ReturnType<typeof useNextRouter>;

export function useRouter(): NextRouter {
  const next = useNextRouter();
  const mac = useContext(MacNav);
  return useMemo<NextRouter>(
    () =>
      mac
        ? {
            ...next,
            push: (href, o) => (macRoute(href) ? go("push", href, o?.scroll !== false) : next.push(href, o)),
            replace: (href, o) => (macRoute(href) ? go("replace", href, o?.scroll !== false) : next.replace(href, o)),
            // Screens drawn from the on-device copy redraw themselves when it changes; there's nothing to fetch.
            refresh: () => {},
            prefetch: (href, o) => (macRoute(href) ? undefined : next.prefetch(href, o)),
          }
        : next,
    [next, mac],
  );
}

export default function Link(props: ComponentProps<typeof NextLink>) {
  const mac = useContext(MacNav);
  const href = typeof props.href === "string" ? props.href : null;
  if (!mac || href === null || !macRoute(href)) return <NextLink {...props} />;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { href: _h, prefetch: _p, scroll, replace, onClick, onNavigate: _n, legacyBehavior: _l, passHref: _ph, shallow: _s, locale: _lo, as: _as, ...rest } = props;
  return (
    <a
      {...rest}
      href={href}
      onClick={(e) => {
        onClick?.(e);
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || rest.target === "_blank") return;
        e.preventDefault();
        go(replace ? "replace" : "push", href, scroll !== false);
      }}
    />
  );
}
