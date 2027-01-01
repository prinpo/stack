import type { ReactNode } from "react";

import { Link } from "@prinpo/stack/react";
import { ArrowLeft, ArrowRight, FileText, Hash, Menu } from "lucide-react";
import { createElement, useEffect, useRef, useState } from "react";

import type { Article, Guide, Node, Section } from "../lib/model";

import { edition, guideLocation, guides } from "../lib/guides";
import { CopyButton } from "./layout";
import { Button } from "./ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "./ui/sheet";

function source(node: Node): string {
  return typeof node === "string" ? node : node.children.map(source).join("");
}

function render(node: Node, key: number): ReactNode {
  if (typeof node === "string") return node;
  const { tag, children, id, href, className, start } = node;
  const body = children.map(render);
  if (tag === "pre")
    return (
      <div className="snippet" key={key}>
        <CopyButton value={source(node).trimEnd()} />
        <pre tabIndex={0}>{body}</pre>
      </div>
    );
  if (tag === "table")
    return (
      <div className="table-scroll" key={key} tabIndex={0}>
        <table>{body}</table>
      </div>
    );
  if (tag === "a" && href?.startsWith("/docs")) {
    const [path, hash] = href.split("#");
    return (
      <Link key={key} {...guideLocation(path)} hash={hash}>
        {body}
      </Link>
    );
  }
  if (id)
    return createElement(
      tag,
      { key, id, tabIndex: -1 },
      body,
      <a className="permalink" aria-label={"Link to " + source(node)} href={"#" + id}>
        <Hash size={17} />
      </a>,
    );
  if (tag === "br" || tag === "hr") return createElement(tag, { key });
  return createElement(tag, { key, className, start, href }, body);
}

function Navigation({ guide, close }: { guide: Guide; close?: () => void }) {
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    const current = nav.current?.querySelector("[aria-current]");
    const rail = nav.current?.parentElement;
    if (!current || !rail) return;
    const top = current.getBoundingClientRect().top - rail.getBoundingClientRect().top;
    if (top < 0 || top + current.clientHeight > rail.clientHeight)
      rail.scrollTop += top - rail.clientHeight / 2;
  }, [guide.path]);
  return (
    <nav ref={nav} aria-label="Guides" className="side-nav">
      {Object.entries(Object.groupBy(guides, (g) => g.group)).map(([group, items]) => (
        <section key={group}>
          <h2>{group}</h2>
          {items?.map((item) => (
            <Link
              key={item.path}
              activeOptions={{ exact: true }}
              onClick={close}
              {...guideLocation(item.path)}
              aria-current={item.path === guide.path ? "page" : undefined}
            >
              {item.label}
            </Link>
          ))}
        </section>
      ))}
    </nav>
  );
}

function Contents({ sections }: { sections: Section[] }) {
  const [active, setActive] = useState("");
  useEffect(() => {
    const major = sections;
    const elements = major.map((h) => document.getElementById(h.id));
    function update() {
      const index = elements.findLastIndex((el) => el && el.getBoundingClientRect().top <= 150);
      setActive(major[index]?.id ?? "");
    }
    update();
    window.addEventListener("scroll", update, { passive: true });
    return () => window.removeEventListener("scroll", update);
  }, [sections]);
  return (
    <nav className="contents" aria-label="On this page">
      <h2>On this page</h2>
      {sections.map((h) => (
        <a key={h.id} href={"#" + h.id} aria-current={active === h.id ? "location" : undefined}>
          {h.title}
        </a>
      ))}
    </nav>
  );
}

export function Reader({ article, guide }: { article: Article; guide: Guide }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    // The local variable fonts can change line wrapping after the initial hash scroll.
    if (!location.hash) return;
    const target = document.getElementById(location.hash.slice(1));
    if (!target) return;
    let cancelled = false;
    void document.fonts.ready.then(() => {
      if (cancelled) return;
      const top = target.getBoundingClientRect().top;
      if (top >= 0 && top < 120) target.scrollIntoView();
    });
    return () => {
      cancelled = true;
    };
  }, [guide.path]);
  const sections = article.headings.filter((h) => h.depth === 2);
  const index = guides.findIndex((g) => g.path === guide.path);
  const prev = guides[index - 1],
    next = guides[index + 1];
  return (
    <div className="reader">
      <aside className="rail left">
        <Navigation guide={guide} />
      </aside>
      <main id="main">
        <span className="edition">{edition}</span>
        <div className="reader-top">
          <div className="lg:hidden">
            <Sheet open={open} onOpenChange={setOpen}>
              <SheetTrigger render={<Button variant="outline" />}>
                <Menu data-icon="inline-start" />
                Guides
              </SheetTrigger>
              <SheetContent side="left">
                <SheetHeader>
                  <SheetTitle>Stack docs</SheetTitle>
                </SheetHeader>
                <div className="overflow-y-auto px-5 pb-8">
                  <Navigation guide={guide} close={() => setOpen(false)} />
                </div>
              </SheetContent>
            </Sheet>
          </div>
          <span className="hidden sm:inline">
            {guide.group} / {guide.label}
          </span>
          <a href={guide.raw} className="ml-auto">
            <FileText size={15} />
            View Markdown
          </a>
        </div>
        {sections.length > 0 && (
          <details className="section-menu">
            <summary>On this page</summary>
            <nav aria-label="Sections">
              {sections.map((h) => (
                <a
                  key={h.id}
                  href={"#" + h.id}
                  onClick={(event) =>
                    event.currentTarget.closest("details")?.removeAttribute("open")
                  }
                >
                  {h.title}
                </a>
              ))}
            </nav>
          </details>
        )}
        <article className="prose">{article.body.map(render)}</article>
        <section className="related">
          <h2>{guide.related.title}</h2>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            {guide.related.links.map((path) => (
              <Link key={path} {...guideLocation(path)}>
                {guides.find((g) => g.path === path)?.label}
              </Link>
            ))}
          </div>
        </section>
        <nav className="pager" aria-label="Adjacent guides">
          {prev && (
            <Link {...guideLocation(prev.path)}>
              <small>Previous</small>
              <span>
                <ArrowLeft size={16} />
                {prev.label}
              </span>
            </Link>
          )}
          {next && (
            <Link className="ml-auto text-right" {...guideLocation(next.path)}>
              <small>Next</small>
              <span>
                {next.label}
                <ArrowRight size={16} />
              </span>
            </Link>
          )}
        </nav>
      </main>
      <aside className="rail right">
        {sections.length > 0 && <Contents sections={sections} />}
        <a className="agent" href="/llms.txt">
          llms.txt <ArrowRight size={15} />
        </a>
      </aside>
    </div>
  );
}
