/** Cross-feature notification that a chat was removed outside the chat workspace. */

const CHAT_REMOVED_EVENT = "agent-chat:chat-removed";

export function notifyChatRemoved(chatId: string): void {
  window.dispatchEvent(new CustomEvent<string>(CHAT_REMOVED_EVENT, { detail: chatId }));
}

export function onChatRemoved(handler: (chatId: string) => void): () => void {
  const listener = (event: Event) => handler((event as CustomEvent<string>).detail);
  window.addEventListener(CHAT_REMOVED_EVENT, listener);
  return () => window.removeEventListener(CHAT_REMOVED_EVENT, listener);
}
