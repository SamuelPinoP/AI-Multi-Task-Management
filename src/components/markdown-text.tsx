"use client";

import { ImageIcon } from "lucide-react";
import { Children, createContext, useContext, type ReactNode } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { cn } from "@/lib/cn";

/** The line in the Markdown of the checklist item being drawn, for its box; null outside one. */
const ChecklistLine = createContext<number | null>(null);

type CheckHandler = (line: number, checked: boolean) => void;
const CheckContext = createContext<{ onCheck?: CheckHandler; disabled: boolean }>({ disabled: true });

/** Whether what's drawn is inside a link, where another one can't go. */
const InLink = createContext(false);

/** A picture as a link to it, named by its description, so nothing loads from its address until someone opens it. */
function PictureLink({ src, alt }: { src: string | undefined; alt: string | undefined }) {
  const inLink = useContext(InLink);
  const name = (
    <>
      <ImageIcon aria-hidden="true" className="mr-1 inline h-[1em] w-[1em] align-[-0.125em]" />
      {alt?.trim() || "Image"}
    </>
  );
  return inLink || !src ? <span>{name}</span> : <NewTabLink href={src}>{name}</NewTabLink>;
}

function NewTabLink({ href, children, ...props }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer nofollow" {...props}>
      <InLink.Provider value>{children}</InLink.Provider>
    </a>
  );
}

function ChecklistBox({ checked }: { checked: boolean }) {
  const line = useContext(ChecklistLine);
  const { onCheck, disabled } = useContext(CheckContext);
  const editable = line !== null && onCheck !== undefined && !disabled;
  return (
    <input
      type="checkbox"
      checked={checked}
      disabled={!editable}
      onChange={(event) => (editable ? onCheck(line, event.target.checked) : undefined)}
      className="mt-[0.3em] h-4 w-4 shrink-0 accent-accent disabled:opacity-100"
    />
  );
}

const COMPONENTS: Components = {
  // A checklist item: its box and text in one label, so the text names the box and ticks it.
  li({ node, children, className, ...props }) {
    if (!className?.includes("task-list-item")) {
      return (
        <li className={className} {...props}>
          {children}
        </li>
      );
    }
    const [box, ...rest] = Children.toArray(children);
    const checked = node?.children.some((child) => child.type === "element" && child.tagName === "input" && child.properties.checked === true) ?? false;
    return (
      <ChecklistLine.Provider value={node?.position?.start.line ?? null}>
        <li className={className} {...props}>
          <label className={cn("flex items-start gap-2", checked && "[&>span]:text-muted [&>span]:line-through")}>
            {box}
            <span className="min-w-0 [overflow-wrap:anywhere]">{rest}</span>
          </label>
        </li>
      </ChecklistLine.Provider>
    );
  },
  input({ node, checked, type, ...props }) {
    void node; // Kept off the element.
    if (type === "checkbox") return <ChecklistBox checked={checked === true} />;
    return <input type={type} checked={checked} {...props} />;
  },
  // Links written in a description go to other sites, in a new tab. One whose address could run
  // code arrives without it, and stays text.
  a({ node, href, children, ...props }) {
    void node; // Kept off the element.
    if (!href) return <span>{children}</span>;
    return (
      <NewTabLink href={href} {...props}>
        {children}
      </NewTabLink>
    );
  },
  // A wide table or block of code scrolls sideways, so the keyboard can reach it to scroll it.
  table({ node, ...props }) {
    void node; // Kept off the element.
    return <table tabIndex={0} {...props} />;
  },
  pre({ node, ...props }) {
    void node; // Kept off the element.
    return <pre tabIndex={0} {...props} />;
  },
};

const WITH_PICTURE_LINKS: Components = {
  ...COMPONENTS,
  img: ({ src, alt }) => <PictureLink src={typeof src === "string" ? src : undefined} alt={alt} />,
};

/**
 * Markdown as the app shows it (#433): headings, lists, checklists, links, tables and code. Raw
 * HTML shows as the text it is, and links that could run code are removed. With `onCheck`, the
 * checklist boxes tick and untick; it gets the item's line in `text` (1-based). `pictures="links"` is
 * for a stranger's words, such as an issue's on a public repository (#488): showing a picture would
 * tell its address who reads the page, and when.
 */
export function MarkdownText({
  text,
  onCheck,
  disabled = false,
  pictures = "shown",
  className,
}: {
  text: string;
  onCheck?: CheckHandler;
  disabled?: boolean;
  pictures?: "shown" | "links";
  className?: string;
}): ReactNode {
  return (
    <CheckContext.Provider value={{ onCheck, disabled }}>
      <div className={cn("markdown", className)}>
        <Markdown remarkPlugins={[remarkGfm]} components={pictures === "links" ? WITH_PICTURE_LINKS : COMPONENTS}>
          {text}
        </Markdown>
      </div>
    </CheckContext.Provider>
  );
}
