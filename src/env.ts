export interface Env {
  DB: D1Database;
  FILES: R2Bucket;
  DGCP_BASE_URL: string;
  /** Document AI OCR processor: projects/{project}/locations/{location}/processors/{id} */
  DOCAI_PROCESSOR?: string;
  /** Secret: the JSON key of the Google service account that may call the processor. */
  GOOGLE_SERVICE_ACCOUNT_JSON?: string;
}
