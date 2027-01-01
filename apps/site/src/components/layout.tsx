import { Link, useLocation } from "@prinpo/stack/react";
import { ArrowUpRight, Check, Copy, Search, TriangleAlert } from "lucide-react";
import { Suspense, lazy, useEffect, useRef, useState } from "react";

import { edition, guideLocation, notes, repository, version } from "../lib/guides";
import { Button } from "./ui/button";

const SearchDialog = lazy(() => import("./search"));
function Brand() {
  return (
    <Link to="/" className="brand">
      <img src="/prinpo.svg" alt="" width="31" height="31" />
      Stack
    </Link>
  );
}

export function Header() {
  const [open, setOpen] = useState(false);
  const docs = useLocation({ select: (l) => l.pathname.startsWith("/docs") });
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((prev) => !prev);
      }
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);
  return (
    <header className="mast">
      <nav aria-label="Main">
        <Brand />
        <Link to="/docs" className="mast-link" aria-current={docs ? "page" : undefined}>
          Docs
        </Link>
        <a href={notes} className="mast-link hidden sm:inline-flex">
          Releases
        </a>
        <div className="ml-auto">
          <Button
            variant="outline"
            aria-label="Search docs"
            aria-haspopup="dialog"
            aria-keyshortcuts="Control+k Meta+k"
            onClick={() => setOpen(true)}
          >
            <Search data-icon="inline-start" />
            <span className="hidden sm:inline">Search docs</span>
            <kbd className="hidden sm:inline">⌘ K</kbd>
          </Button>
        </div>
        <a href={repository} className="mast-link">
          GitHub
          <ArrowUpRight size={15} />
        </a>
        {open && (
          <Suspense>
            <SearchDialog close={() => setOpen(false)} />
          </Suspense>
        )}
      </nav>
    </header>
  );
}

export function Footer() {
  return (
    <footer>
      <div className="frame flex flex-wrap items-center gap-x-6 gap-y-4">
        <Brand />
        <span>by Prinpo</span>
        <Link {...guideLocation("/docs/upgrades")} className="sm:ml-auto">
          Upgrade guides
        </Link>
        <a href={notes}>v{version} release notes</a>
        <a href="/llms.txt" target="_blank" rel="noreferrer">
          llms.txt
        </a>
        <a href={repository}>GitHub</a>
        <small className="basis-full">{edition}</small>
      </div>
    </footer>
  );
}

export function CopyButton({ value, command = false }: { value: string; command?: boolean }) {
  const [state, setState] = useState<"idle" | "success" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setState("success");
    } catch {
      setState("failed");
    }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), 2400);
  }
  const Icon = state === "idle" ? Copy : state === "success" ? Check : TriangleAlert;
  const feedback =
    state === "idle" ? "" : state === "success" ? "Copied" : "Select and copy manually";
  return (
    <div className="copy-wrap">
      <Button
        variant={command ? "outline" : "ghost"}
        size={command ? "command" : "icon-sm"}
        onClick={copy}
        aria-label={command ? "Copy " + value : "Copy code"}
      >
        {command && (
          <>
            <span aria-hidden="true">$</span>
            <code>{value}</code>
          </>
        )}
        <Icon data-icon="inline-end" />
      </Button>
      <span role="status">{feedback}</span>
    </div>
  );
}
