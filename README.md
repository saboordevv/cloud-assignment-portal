# Cloud Assignment Portal

A **Cloud Computing course project**: a web app where teachers publish assignments, students upload submission files to **cloud storage**, and teachers download, grade, and give feedback online.

The frontend is a static website (HTML/CSS/vanilla JavaScript, no build step). Backend services come from the cloud, in a small **multi-cloud** architecture:

| Need | Cloud service used |
|---|---|
| User accounts and login | Supabase Auth (email + password) |
| Structured data (users, assignments, marks) | Supabase PostgreSQL database |
| Submitted files (PDF/DOC/image) — **primary** | **AWS S3** — private bucket, presigned upload/download URLs (see `README-AWS-S3.md`) |
| Submitted files — fallback | Supabase Storage — private bucket `assignment-files` |
| Website hosting + serverless function | **Vercel** (static site + `api/presign.js`) for S3 mode; Netlify/GitHub Pages only work with the Supabase Storage fallback |

> **Start here for S3:** follow **`README-AWS-S3.md`** for the AWS account (Free plan), private bucket, CORS, IAM user, budget alert, Vercel environment variables, and end-to-end test. Nothing is deployed until you complete those steps with your own accounts.

> **Demo Mode:** While `config.js` still contains placeholder values, the app runs in a clearly labelled **Demo Mode** with sample data stored in the browser (`localStorage`) and one-click Demo Teacher / Demo Student entry. Demo uploads save file *details* only — the file itself is **not** uploaded to any cloud. As soon as you paste your real Supabase Project URL and anon/publishable key into `config.js`, the same app runs in **Cloud Mode** with real accounts and real cloud storage.

---

## Features

**Teacher**
- Create assignments (title, subject, description, deadline)
- See all student submissions with student name/email, file name/size, submission time, and late flag
- Download submitted files through a short-lived **presigned/signed URL** (the S3/Supabase bucket is private)
- Save marks (0–100), status (Submitted / Graded / Needs resubmission), and feedback

**Student**
- View/search/filter assignments (open, past deadline, submitted, pending)
- Upload a PDF, DOC, DOCX, or image file (validated in the browser, in the storage bucket, and in the database; maximum 10 MB)
- Resubmit to replace the previous file (old cloud file is deleted from S3/Supabase, marks/feedback reset)
- See own status, marks, and teacher feedback

**General**
- Email/password sign up, sign in, sign out, with student/teacher roles stored in a `profiles` table
- Responsive navy/cyan UI, accessible labels, loading/error/success messages, empty states
- Row Level Security (RLS) so students can only access their own submissions

## Files in this project

| File | Purpose |
|---|---|
| `index.html` | Page structure (auth view + dashboard) |
| `styles.css` | All styling (responsive, no external images) |
| `app.js` | All application logic (Demo Mode + Cloud Mode) |
| `config.js` | Public settings — Supabase URL + anon/publishable key, `STORAGE_PROVIDER` (`"s3"` primary or `"supabase"` fallback), presign API path. **No AWS secrets here.** |
| `api/presign.js` | Vercel serverless function that verifies the Supabase session/role and returns short-lived AWS S3 presigned URLs |
| `package.json` | AWS SDK v3 dependencies for the serverless function |
| `aws/iam-policy.json` | Least-privilege IAM policy template (Put/Get/Delete on `submissions/*` only) |
| `aws/bucket-cors.json` | S3 bucket CORS template (localhost + your Vercel domain placeholder) |
| `.env.example` | Names of the Vercel environment variables (placeholders only) |
| `vercel.json` | Vercel function configuration |
| `supabase-setup.sql` | Run once in Supabase to create tables (including `storage_provider`), RLS policies, and the fallback storage bucket |
| `supabase-s3-migration.sql` | Idempotent migration for databases created before S3 support |
| `README-AWS-S3.md` | Step-by-step AWS S3 + Vercel setup, testing, troubleshooting, viva notes |
| `README.md` | This guide (Supabase setup, architecture, demo script, viva) |

---

## Step-by-step setup (about 10–15 minutes)

### 1. Create a free Supabase project
1. Go to [supabase.com](https://supabase.com) and sign in (GitHub or email).
2. Click **New project**, choose your organization, and enter a project name (for example `cloud-assignment-portal`).
3. Set a **database password** and save it somewhere safe (you do not need it for this app, but keep it).
4. Choose the region closest to you and click **Create new project**. Wait until the project finishes setting up.

### 2. Create the database tables, security policies, and fallback storage bucket
1. In the left sidebar of your Supabase project, open **SQL Editor**.
2. Click **New query**.
3. Open `supabase-setup.sql` from this project, copy **the whole file**, and paste it into the editor.
4. Click **Run**. You should see a success message (no rows returned is normal).
5. Verify: open **Table Editor** — you should see `profiles`, `assignments`, and `submissions` (with a `storage_provider` column). Open **Storage** — you should see a private bucket named `assignment-files` (the fallback storage). If your tables already existed from an older setup, run `supabase-s3-migration.sql` once instead.

### 3. Turn off email confirmation (important for the class demo)
By default Supabase asks new users to confirm their email before signing in. For a classroom demo, turn that off **before** creating accounts:

1. In the left sidebar, open **Authentication**.
2. Open **Sign In / Providers** (in some dashboard versions this is under **Providers**).
3. Open the **Email** provider settings.
4. Turn **Confirm email** **OFF**.
5. Click **Save**.

> If you already created an account while confirmation was on and cannot sign in, either confirm it from the email inbox, or delete that user under **Authentication → Users** and sign up again after turning confirmation off.
>
> Note: turning off email confirmation is a demo convenience. A real production system should keep it on.

### 4. Copy your Project URL and anon/publishable key into `config.js`
1. In the Supabase dashboard, open **Project Settings** (gear icon) → **API Keys**.
   - Copy the **publishable** key (starts with `sb_publishable_...`), **or** the legacy **`anon` `public`** key if that is what your dashboard shows. Either one works in this app.
   - **Never** copy the `service_role` / secret key into this project. That key bypasses all security rules and must never be in browser code.
2. Find the **Project URL**. It looks like `https://YOUR_PROJECT_REF.supabase.co`. You can find it in the **Connect** dialog at the top of the dashboard, or under **Project Settings → Data API** / **General**. If the dashboard shows a URL ending in `/rest/v1/`, remove that part — the value must end at `.supabase.co`.
3. Open `config.js` in this project and replace both placeholders:

```js
window.APP_CONFIG = {
  SUPABASE_URL: "https://YOUR_PROJECT_REF.supabase.co",   // <- your Project URL
  SUPABASE_ANON_KEY: "YOUR_SUPABASE_ANON_KEY",            // <- your anon / publishable key
  STORAGE_PROVIDER: "s3",                                 // "s3" (primary) or "supabase" (fallback)
  PRESIGN_API_PATH: "/api/presign",
};
```

AWS credentials never go in `config.js`. They belong only in Vercel Environment Variables (see `README-AWS-S3.md` Step 6).

4. Save the file. The anon/publishable key is *designed* to be visible in browser code; the Row Level Security policies from `supabase-setup.sql` are what protect the data.

### 5. Set up AWS S3 + Vercel (primary storage), then create accounts
Follow **`README-AWS-S3.md`** now: create the AWS Free-plan account, private S3 bucket in `ap-southeast-2`, CORS rules, least-privilege IAM user/access key, $1 budget alert, deploy this project on Vercel, add the six environment variables, redeploy, and put your exact Vercel origin into the bucket CORS rules.

For local checking of the interface/Demo Mode, do not just double-click `index.html` — serve the folder with a tiny local server so browser security rules behave like a real website. Note that a plain local static server cannot run `api/presign.js`, so S3 uploads/downloads must be tested on the deployed Vercel URL (or with `vercel dev`); locally the app will show a clear error in S3 mode, or you can temporarily set `STORAGE_PROVIDER: "supabase"`.

```bash
cd cloud-assignment-portal
python3 -m http.server 8000
```

Then open `http://localhost:8000` in your browser for a local UI check, and open your **Vercel URL** for the real Cloud Mode + S3 test. The banner should say **Cloud Mode** and mention AWS S3.

Create two accounts (sign out between them):
1. **Teacher account:** created by the administrator only (single teacher login). New public sign-ups are always **Student** accounts; the database trigger forces student role for every email except the teacher email, and users cannot promote their own profile role.
2. **Student account:** Create account → a student name → role **Student** → a different email + password.

Quick end-to-end test (on the Vercel URL for S3 mode):
1. As teacher, publish an assignment with a deadline tomorrow.
2. Sign out, sign in as student, upload a small PDF.
3. In the AWS S3 console, confirm the object appears under `submissions/{student_id}/{assignment_id}/...` in your private bucket.
4. Sign out, sign in as teacher — the submission should be listed. Download the file, enter marks + feedback, and save.
5. Sign in as student again — marks and feedback should be visible.

### 6. Deploy free

**Primary option for S3 mode — Vercel.** Follow `README-AWS-S3.md` Step 6. Vercel serves the static site and runs `api/presign.js`; add the AWS/Supabase environment variables there and redeploy.

The static-only options below **cannot run the presign function**, so they work only with `STORAGE_PROVIDER: "supabase"` in `config.js` (Supabase Storage fallback) or Demo Mode.

**Option A — Netlify Drop (fastest, no Git needed; Supabase fallback only)**
1. Make sure `config.js` already contains your real Supabase values.
2. Go to [app.netlify.com/drop](https://app.netlify.com/drop) and sign in.
3. Drag the whole `cloud-assignment-portal` **folder** onto the page.
4. Netlify gives you a public URL like `https://random-name.netlify.app`. Open it and test sign-in.
5. To update later, drag the folder again onto your site's **Deploys** page.

**Option B — Vercel (required for S3 mode)**
1. Put this folder in a GitHub repository (see Option C, step 1), or install the Vercel CLI.
2. On [vercel.com](https://vercel.com), click **Add New → Project** and import the repository.
3. Framework preset: **Other**. Build command: leave empty. Output directory: leave as the project root.
4. Add the six environment variables from `README-AWS-S3.md` Step 6, click **Deploy**, then redeploy after any variable change and open the generated URL.

**Option C — GitHub Pages (Supabase fallback only)**
1. Create a new GitHub repository and upload all files from this folder to the repository root (`index.html` must be at the top level).
2. In the repository, open **Settings → Pages**.
3. Under **Build and deployment**, choose **Deploy from a branch**, branch `main`, folder `/ (root)`, and save.
4. Wait a minute, then open the Pages URL shown on that settings page.

> Internet is required during the presentation: the Supabase JavaScript library loads from a CDN, and Auth/Database/Storage are cloud services. Keep a backup plan — if the venue internet fails, restore the placeholders in a copy of `config.js` and present in Demo Mode, clearly saying it is the offline demo.

---

## Architecture

```
Student / Teacher browser
        |
        |  HTTPS
        v
Vercel hosting (static HTML/CSS/JS)              <- PaaS / CDN
        |
        |-- Supabase JS client (HTTPS) --------> Supabase (BaaS)
        |                                            |-- Auth: accounts + roles
        |                                            '-- PostgreSQL: assignments,
        |                                                submissions metadata, marks,
        |                                                storage_provider + file key
        |
        '-- POST /api/presign + login token ---> Vercel serverless function
                                                     | verifies Supabase JWT + role
                                                     | holds AWS keys (env vars only)
                                                     v
                                                 presigned URL (minutes)
Browser uploads/downloads file bytes directly <-> AWS S3 private bucket
                                                     submissions/{student}/{assignment}/...

Fallback: STORAGE_PROVIDER="supabase" sends files to the private
Supabase Storage bucket "assignment-files" instead of S3.
```

There is **no server that we manage**: no virtual machine to patch, no database server to maintain. The only server-side code is one small Vercel serverless function that checks the user's Supabase session/role and signs short-lived S3 URLs. File bytes travel directly between the browser and S3, and security rules (RLS, private bucket, least-privilege IAM) are enforced by the cloud services.

### Why files and metadata are stored separately
- The **file itself** (binary, up to 10 MB) goes to **object storage**, which is built for large files, cheap storage, and direct download links.
- The **information about the file** (who submitted, for which assignment, marks, feedback, status) goes to the **relational database**, which is built for searching, filtering, joins, and constraints (for example: *unique* one submission per student per assignment).
- The database row stores the file's **path** in the bucket, linking the two together.

### Cloud concepts demonstrated
- **SaaS (Software as a Service):** Supabase dashboard and Netlify/Vercel/GitHub Pages are ready-to-use software over the internet.
- **BaaS (Backend as a Service):** Supabase provides auth and database APIs, so we did not build or host a backend server.
- **PaaS / serverless:** Vercel serves the static site and runs `api/presign.js` on demand; scaling and HTTPS certificates are handled for us.
- **Multi-cloud:** Vercel (hosting + function), Supabase (Auth + PostgreSQL), and AWS S3 (object storage) each do one job well.
- **Presigned URLs:** temporary signed permission for one operation on one private S3 object (upload 300 seconds, download 120 seconds), issued only after server-side role checks.
- **Object storage vs database:** explained above.
- **Scalability:** the frontend is stateless static files (easy to serve from a CDN to many users); the database and storage scale independently in the cloud; we pay/upgrade only for what grows.
- **Security:** private S3 bucket with Block Public Access, presigned URLs that expire in minutes, AWS keys only in Vercel environment variables, least-privilege IAM policy (`submissions/*` only), RLS policies (students see only their own submissions; only teachers create assignments and grade), a database trigger that stops students from setting their own marks, and file type/size validation in the browser, presign function, and database.
- **Shared responsibility:** the cloud provider secures the infrastructure; we are responsible for our policies, keys, and who gets a teacher account.

---

## Presentation demo script (3–4 minutes)

1. **Problem (30s):** "Assignments are often collected on paper, USB, or chat apps. Files get lost and marks are hard to track. Our portal moves the whole process to the cloud."
2. **Architecture (45s):** Show the diagram above. Point out: static frontend + serverless function on Vercel, Supabase Auth for accounts, PostgreSQL for data, private AWS S3 bucket for files, presigned URLs + RLS + least-privilege IAM for security. "We manage no server."
3. **Teacher flow (45s):** Sign in as teacher, create an assignment live (title, subject, deadline tomorrow), show it appears instantly.
4. **Student flow (60s):** Sign out, sign in as student, search for the assignment, upload a PDF, show the status change to *Submitted*. Mention the browser first got a presigned URL from the Vercel function, then uploaded the file directly to the private S3 bucket; only metadata went to PostgreSQL. Optionally show the object in the S3 console.
5. **Grading flow (45s):** Sign in as teacher, download the submitted file (mention the private bucket + 120-second presigned URL, issued only after the server verifies the teacher role), enter marks and feedback, save.
6. **Result + concepts (30s):** Sign in as student to show marks/feedback. Close with the cloud concepts: BaaS, object storage vs database, scalability, RLS security, and one limitation + future work.

**Before the presentation:** create the teacher/student accounts in advance, publish one sample assignment, keep one small PDF ready to upload, test the deployed URL on the presentation device/network, and keep the Demo Mode copy as an offline backup.

---

## Viva questions and short answers

**Q1. What cloud services does your project use?**
Supabase Auth for accounts, Supabase PostgreSQL for structured data, AWS S3 (private object storage) for files, and Vercel for website hosting plus the serverless presign function. Supabase Storage remains a fallback provider.

**Q2. Is this IaaS, PaaS, or SaaS?**
Mainly BaaS/PaaS/serverless in a multi-cloud setup: Supabase is BaaS, Vercel hosting + function is PaaS/serverless, and S3 is managed object storage. We do not manage any virtual machine, so it is not IaaS. The dashboards we use are SaaS.

**Q3. Why not store files inside the database?**
Databases are optimized for structured, queryable data. Large binary files bloat the database and slow backups/queries. Object storage is cheaper and designed for files; the database stores only the file path and metadata.

**Q4. How is a student's file protected from other students?**
The S3 bucket is private with Block Public Access. The Vercel function verifies the Supabase login token and role, then issues a presigned download URL (120 seconds) only to the owning student or a teacher, resolving the object key from the database. Upload keys are forced under the student's own prefix. RLS similarly restricts submission rows. In fallback mode, Supabase Storage policies enforce the same owner/teacher rule.

**Q5. What is Row Level Security?**
A PostgreSQL feature where policies decide, per row, who can select/insert/update/delete. Our policies check `auth.uid()` (the signed-in user) and the user's role, so even direct API calls cannot bypass them.

**Q6. Can a student give themselves full marks?**
No. RLS lets students update only their own submission row, and a database trigger resets marks/feedback/status whenever a non-teacher writes, so grading fields can only be set by a teacher.

**Q7. What happens on resubmission?**
The new file is uploaded to S3 (or Supabase Storage in fallback mode), the single submission row (unique per student + assignment) is updated with the new key and `storage_provider`, marks/feedback reset, and the old file is deleted from whichever provider held it.

**Q8. How does it scale if 10,000 students use it?**
The static frontend can be served from a CDN; the presign function is stateless serverless, file bytes go directly to S3, and auth/database/storage scale independently. We would upgrade plans and add indexes/caching as needed, without redesigning the app.

**Q9. Why is the anon key visible in the browser? Is that safe?**
Yes — it only identifies the project. Actual access is controlled by RLS tied to the signed-in user. The dangerous keys are Supabase `service_role` and the AWS secret access key; neither is ever put in frontend code — AWS keys live only in Vercel environment variables.

**Q10. What are the limitations?**
Role is self-selected at sign-up (anyone could register as teacher), all assignments are visible to all signed-in users (no classes/courses), no email notifications, no plagiarism or virus checking, late submissions are allowed but flagged, and an internet connection is required.

**Q11. What is Demo Mode?**
An offline fallback with sample data in `localStorage` for presentation backup. It is clearly labelled and does not upload files; Cloud Mode is the real system.

**Q12. How would you improve it in the future?**
Admin-approved teacher accounts, classes/courses with enrolment, email/push notifications, realtime updates, plagiarism checking, file virus scanning with cloud functions, analytics for teachers, and a mobile app/PWA.

---

## Honest limitations and demo-level simplifications

- **Single teacher account:** public sign-up creates student accounts only. The database forces student role for all emails except the administrator-created teacher email, and a trigger prevents users from changing their own role. A larger real system would use admin approval or invite codes for multiple teachers.
- **Profiles are readable by any signed-in user** (so teachers can see student names/emails). A production system would restrict this further.
- **All assignments are visible to all signed-in users** — there are no classes, courses, or enrolment yet.
- **Email confirmation is turned off** for the demo, so email ownership is not verified.
- **Late submissions are allowed** and flagged as late, instead of being blocked.
- **No notifications, plagiarism detection, or virus scanning.** File validation checks type and size only.
- **Free-tier limits apply** on Supabase and the hosting platform, and an internet connection is required in Cloud Mode.
- **Demo Mode data** lives in one browser's `localStorage`; it is sample data only and must not be presented as cloud storage.

## Future work
Admin approval for teacher accounts · classes/courses and enrolment · email and push notifications · realtime submission updates · plagiarism and virus scanning via cloud functions · teacher analytics dashboard · PWA/mobile app · audit log of grading changes.

## Troubleshooting

| Problem | Fix |
|---|---|
| Banner says **Demo Mode** | `config.js` still has placeholders, or the Supabase CDN could not load (check internet). Paste real URL + key and hard-refresh (Ctrl+F5). |
| "Email not confirmed" / cannot sign in after sign-up | Turn off **Confirm email** (Step 3), then delete the unconfirmed user under **Authentication → Users** and sign up again, or confirm from the inbox. |
| Sign-in works but dashboard fails to load | `supabase-setup.sql` was probably not run, or was run in a different project. Run it in the SQL Editor of the same project whose URL/key are in `config.js`. |
| Upload fails with a policy/RLS error | Check you are signed in as a **student** (teachers cannot upload submissions). For S3 mode see the CORS/403 rows in `README-AWS-S3.md`; for Supabase fallback check the bucket `assignment-files` exists and re-run `supabase-setup.sql` to restore policies. |
| "S3 presign API is not available" | S3 mode needs Vercel so `api/presign.js` can run. Deploy on Vercel, or set `STORAGE_PROVIDER: "supabase"` for static-only hosting. |
| S3 CORS / 403 / signature error | Follow the troubleshooting table in `README-AWS-S3.md` (exact Vercel origin in bucket CORS, `ap-southeast-2` region match, IAM policy bucket name, redeploy after env-var changes). |
| Upload rejected for file type/size | Only PDF, DOC, DOCX, PNG, JPG, JPEG, WEBP, GIF up to 10 MB are allowed. |
| Teacher sees no submissions | Make sure the student submitted in Cloud Mode (not Demo Mode) to the same Supabase project, then click **Refresh**. |
| Deployed site shows old version | Redeploy the folder after editing `config.js`, then hard-refresh the page. |
