/** Chat domain types and API contracts (mirrors backend/app/schemas/chat.py). */

export type DocumentWarning = {
  code: string;
  message: string;
  pages: number[];
};

export type DocumentImagePublic = {
  id: string;
  filename: string;
  mime_type: string;
  width?: number | null;
  height?: number | null;
  page?: number | null;
  alt: string;
  url: string;
};

export type DocumentKind = "document" | "image";

export type DocumentPublic = {
  id: string;
  chat_id: string;
  message_seq: number | null;
  original_filename: string;
  ext: string;
  mime_type: string;
  size_bytes: number;
  status: "ready" | "parsing" | "failed";
  kind?: DocumentKind;
  width?: number | null;
  height?: number | null;
  char_count: number;
  token_estimate: number;
  page_count: number | null;
  image_count: number;
  warnings: DocumentWarning[];
  created_at: string;
  deleted_at?: string | null;
};

export type DocumentDetail = DocumentPublic & {
  parsed_markdown: string;
  images: DocumentImagePublic[];
};

export type ChatMessagePublic = {
  id: string;
  role: "user" | "bot";
  text: string;
  seq?: number | null;
  attachments?: DocumentPublic[];
};

export type ChatMsg = ChatMessagePublic & {
  pending?: boolean;
  streaming?: boolean;
  error?: string;
  createdAt?: number;
};

export type ChatSearchHit = {
  chat_id: string;
  title: string;
  message_id: string | null;
  message_seq: number | null;
  role: "user" | "bot" | null;
  text: string;
  snippet: string;
  created_at: string;
};

export type ChatSendRequest = {
  message: string;
  chat_id: string;
  document_ids?: string[];
};

export type ChatUpdateRequest = {
  title?: string;
  pinned?: boolean;
  folder_id?: string | null;
};

export type ChatPublic = {
  id: string;
  title: string;
  pinned: boolean;
  folder_id: string | null;
  created_at: string;
  updated_at: string;
};

export type FolderPublic = {
  id: string;
  name: string;
  created_at: string;
};

export type ChatDetail = ChatPublic & {
  messages: ChatMessagePublic[];
  generating: boolean;
  last_prompt_tokens?: number | null;
  last_completion_tokens?: number | null;
  last_total_tokens?: number | null;
  context_tokens?: number | null;
  next_message_cursor?: number | null;
  documents?: DocumentPublic[];
};

export type HistoryItem = {
  id: string;
  title: string;
  savedAt: number;
  pinned?: boolean;
  folderId?: string | null;
};

export type HistoryFolder = {
  id: string;
  name: string;
  createdAt: number;
};
