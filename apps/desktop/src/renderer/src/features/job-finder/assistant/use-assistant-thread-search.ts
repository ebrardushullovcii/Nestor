import { useEffect, useMemo, useRef, useState } from "react";

import type { AssistantConversationState } from "./assistant-conversation-state";

export function useThreadSearchFields() {
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findIndex, setFindIndex] = useState(0);
  const findRef = useRef<HTMLInputElement>(null);

  return {
    findOpen,
    setFindOpen,
    findQuery,
    setFindQuery,
    findIndex,
    setFindIndex,
    findRef,
  };
}
export function useThreadMatches(
  fields: ReturnType<typeof useThreadSearchFields>,
  messages: AssistantConversationState["messages"],
) {
  const { findOpen, findQuery, findIndex } = fields;
  const findMatches = useMemo(() => {
    const query = findQuery.trim().toLowerCase();
    if (!findOpen || !query) return [] as string[];
    return messages
      .filter(
        (message) => !(message.role === "user" && message.origin === "host"),
      )
      .filter((message) =>
        message.parts.some(
          (part) =>
            part.type === "text" && part.text.toLowerCase().includes(query),
        ),
      )
      .map((message) => message.id);
  }, [findOpen, findQuery, messages]);
  useEffect(() => {
    const id = findMatches[findIndex];
    if (!id) return;
    document
      .querySelector(`[data-assistant-message="${CSS.escape(id)}"]`)
      ?.scrollIntoView({ block: "center" });
  }, [findIndex, findMatches]);

  return findMatches;
}
