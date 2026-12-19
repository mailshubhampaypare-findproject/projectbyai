import { createElement, Fragment, type ReactNode } from "react";
import { parseSafeHtml, type SafeHtmlNode } from "@/lib/sanitize-html";

function renderNodes(nodes: SafeHtmlNode[], keyPrefix: string): ReactNode[] {
  return nodes.map((node, index) => {
    const key = `${keyPrefix}-${index}`;
    if (node.type === "text") {
      return createElement(Fragment, { key }, node.text || "");
    }
    const tag = node.tag || "span";
    const props: Record<string, any> = { key, ...(node.attrs || {}) };
    if (tag === "br" || tag === "hr" || tag === "img") {
      return createElement(tag, props);
    }
    return createElement(tag, props, renderNodes(node.children || [], key));
  });
}

export function SafeHtml({
  html,
  className,
}: {
  html?: string | null;
  className?: string;
}) {
  const nodes = parseSafeHtml(html || "");
  return <div className={className}>{renderNodes(nodes, "safe")}</div>;
}
