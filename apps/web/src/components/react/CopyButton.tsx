import { useState } from "react";
import { track } from "../../lib/analytics";

/**
 * Copy-to-clipboard for the README badge snippet.
 *
 * Every embedded badge is a backlink from a listed repo to its listing, so the
 * friction between "I'd take that" and "it's in my README" is worth removing.
 * It was a <pre> you had to select by hand.
 */
export default function CopyButton({
  value,
  label,
  copiedLabel,
}: {
  value: string;
  label: string;
  copiedLabel: string;
}) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      // Insecure context or a browser that refuses the permission. Fall back to
      // selecting the text so the user can still hit Ctrl+C themselves.
      const node = document.getElementById("badge-snippet");
      if (node) {
        const range = document.createRange();
        range.selectNodeContents(node);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
      }
      return;
    }
    track("badge_copied");
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  return (
    <button
      type="button"
      onClick={() => void copy()}
      aria-live="polite"
      className="border-primary-200 text-primary-700 hover:bg-primary-50 cursor-pointer rounded-md border bg-white px-3 py-1.5 text-xs font-semibold transition-colors"
    >
      {copied ? copiedLabel : label}
    </button>
  );
}
