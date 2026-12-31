import { Check, Copy } from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/button";

export function CopyButton({ value, label }: { value: string; label: string }) {
  const [message, setMessage] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setMessage("Copied");
    } catch {
      setMessage("Select text to copy");
    }
    setTimeout(() => setMessage(""), 2000);
  }
  return (
    <Button variant="ghost" size="xs" onClick={copy} aria-label={"Copy " + label}>
      {message === "Copied" ? <Check /> : <Copy />}
      <span aria-live="polite">{message}</span>
    </Button>
  );
}

export function CodeBlock({ label, value }: { label: string; value: unknown }) {
  if (value === undefined) return null;
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return (
    <section className="code-block">
      <h3>
        {label}
        <CopyButton value={text} label={label} />
      </h3>
      <pre>{text}</pre>
    </section>
  );
}
