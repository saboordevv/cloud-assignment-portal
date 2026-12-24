// ============================================================
//  PUBLIC APP CONFIGURATION — EDIT THE SUPABASE VALUES
// ============================================================
// 1. Create a free project at https://supabase.com
// 2. Run supabase-setup.sql in the Supabase SQL Editor.
//    (If the tables already exist, run supabase-s3-migration.sql.)
// 3. In the Supabase dashboard, open Project Settings -> API Keys
//    (older dashboards: Project Settings -> API).
// 4. Copy the Project URL and the anon / publishable key below.
//
// STORAGE_PROVIDER:
//   "s3"       = primary option. Files go to a private AWS S3 bucket
//                through presigned URLs from the Vercel serverless
//                function in api/presign.js. See README-AWS-S3.md.
//   "supabase" = fallback option. Files go to the private Supabase
//                Storage bucket "assignment-files".
//
// The anon / publishable key is designed to be used in a browser.
// Row Level Security (RLS) in supabase-setup.sql protects the data.
// NEVER put the Supabase service_role / secret key in this file.
// NEVER put AWS access keys in this file either — AWS credentials
// belong only in Vercel Environment Variables (server-side).
//
// While the Supabase placeholders below are unchanged, the app runs
// in a clearly labelled Demo Mode (localStorage only, no cloud
// storage), whatever STORAGE_PROVIDER says.
// ============================================================

window.APP_CONFIG = {
  SUPABASE_URL: "https://phruposcomwxoxeaamag.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_7fVhOwcJ_JawoxfjRKjExw_ZHq3_3lI",
  STORAGE_PROVIDER: "s3",
  PRESIGN_API_PATH: "/api/presign",
};
