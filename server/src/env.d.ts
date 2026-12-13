// The Worker's environment as the checked source files see it: wrangler.jsonc's vars and bindings, which
// worker-configuration.d.ts declares as Env, and what wrangler types can't know about. The secrets come from
// `wrangler secret put` or .dev.vars, and the files bucket is commented out in wrangler.jsonc (README.md).
type ServerEnv = Env & {
  PEPPER: string;
  INVITE_CODES?: string;
  RESEND_API_KEY?: string;
  WORKSPACE_FILES_S3_ACCESS_KEY_ID?: string;
  WORKSPACE_FILES_S3_SECRET_ACCESS_KEY?: string;
  WORKSPACE_FILES?: R2Bucket;
};
