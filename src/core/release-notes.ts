/**
 * GitHub release notes reach electron-updater as HTML (rendered Markdown).
 * Convert them to readable plain text for the in-app update banner.
 */
export function releaseNotesToText(notes: string | Array<{ note?: string | null }> | null | undefined): string | null {
  if (!notes) return null;
  const raw = typeof notes === "string"
    ? notes
    : notes.map((entry) => entry.note ?? "").filter(Boolean).join("\n");
  const text = htmlToText(raw);
  return text || null;
}

export function htmlToText(html: string): string {
  return html
    .replace(/<\s*(script|style)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, "")
    .replace(/<\s*br\s*\/?\s*>/gi, "\n")
    .replace(/<\s*li[^>]*>/gi, "\n• ")
    .replace(/<\s*\/\s*(p|div|h[1-6]|ul|ol|tr|blockquote|pre)\s*>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_match, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]+(?!•)/g, "\n")
    .replace(/\n+(?=• )/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
