/** System health and public config contracts (mirrors backend /api/health & /api/config). */

export type HealthSnapshot = {
  ok: boolean;
  db?: string;
  graph?: string;
  checkpointer?: string;
  model?: string;
};

export type HomeGreeting = {
  title: string;
  subtitle: string;
  source?: string;
};

export type PublicConfig = {
  message_max_length: number;
  search_query_max_length: number;
  chat_title_max_length: number;
  folder_name_max_length: number;
  signup_enabled: boolean;
  generation_poll_interval_ms?: number;
  model_name?: string;
  model_context_window?: number;
  upload_max_file_bytes?: number;
  upload_max_files_per_chat?: number;
  upload_allowed_extensions?: string[];
  upload_allowed_image_extensions?: string[];
  upload_max_image_bytes?: number;
  vision_max_images_per_turn?: number;
  document_context_max_tokens?: number;
};
