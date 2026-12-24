# AWS S3 setup guide — Cloud Assignment Portal

This guide adds **Amazon S3** as the primary file storage for the portal:

- **Vercel** hosts the static website and runs one small serverless function, `api/presign.js`.
- **Supabase** still handles accounts/login (Auth) and structured data (PostgreSQL).
- **AWS S3** stores the actual submitted files in a **private** bucket.
- **Supabase Storage** remains available as a fallback (set `STORAGE_PROVIDER: "supabase"` in `config.js`).

> **Nothing is deployed yet.** This project is not live until you complete the steps below with your own AWS, Supabase, and Vercel accounts and test the public URL yourself.

## How the upload/download flow works

```
Student browser ──1. "I want to upload" + Supabase login token──▶ Vercel function api/presign.js
                                                                      │ verifies token + student role
                                                                      │ with Supabase, checks file
                                                                      ▼
Student browser ◀─2. presigned PUT URL (expires in 300 seconds)── function
Student browser ──3. file bytes go DIRECTLY to private S3 bucket──▶ AWS S3
Student browser ──4. saves file metadata (S3 key)────────────────▶ Supabase PostgreSQL

Teacher browser ──1. "Download submission X" + login token───────▶ Vercel function
                                                                      │ verifies teacher role,
                                                                      │ reads S3 key from database
Teacher browser ◀─2. presigned GET URL (expires in 120 seconds)── function
Teacher browser ──3. downloads file directly from S3─────────────▶ AWS S3
```

The bucket is **never public**. A presigned URL is a temporary, signed permission for **one exact operation on one exact file** (upload this key, or download that key) that expires in minutes. AWS secret keys exist only inside the Vercel function's environment variables — never in browser code.

Object keys look like:

```
submissions/{student_user_id}/{assignment_id}/{timestamp}-{file_name}
```

---

## Before you start

You need, in this order:

1. A **Supabase** project with `supabase-setup.sql` already run (see `README.md` Steps 1–4). If you ran an older version of that SQL before S3 support, also run `supabase-s3-migration.sql` once in the SQL Editor.
2. An **AWS** account (Step 1 below).
3. A **Vercel** account (Step 6 below) — free, sign in with GitHub or email.

Keep a notes file for: bucket name, region, Vercel domain. **Never** write the AWS secret access key in notes, chat, GitHub, or screenshots.

---

## Step 1 — Create the AWS account (choose the Free plan)

1. Go to [aws.amazon.com](https://aws.amazon.com) and choose **Create an AWS Account** / sign up.
2. Sign up with your email (or Google/GitHub if offered).
3. When AWS offers a plan choice, choose the **Free plan** — **not** the Paid plan.
   - New customers currently receive Free Tier credits (about $100 at sign-up, up to $100 more for exploring services) for up to 6 months, and on the Free plan you are not charged unless you convert to a Paid plan. Always confirm the current offer on the AWS Free Tier page during sign-up, because AWS can change it.
   - Most new customers are not asked for a credit card to start. If AWS asks for payment-method verification, it may place a temporary $1 hold for a few days; that is a verification hold, not a charge, while you stay on the Free plan.
4. Finish sign-up and open the **AWS Management Console**.

> Our project uses a tiny amount of S3 (a few MB of files), so its cost is a few cents at most and is covered by the free credits. Still, Step 5 adds a $1 budget alert so you are warned about any unexpected usage.

## Step 2 — Choose the region and create the private bucket

Use region **Asia Pacific (Sydney) `ap-southeast-2`** — this is the region assigned to the GitHub-based AWS Free plan project used for this build; Mumbai required a Paid plan upgrade.

1. In the AWS Console top bar, open the **Region** selector and choose **Asia Pacific (Sydney) ap-southeast-2**. Remember this region; you will enter it again in Vercel as `AWS_REGION=ap-southeast-2`. A region mismatch is a common cause of 403/signature errors.
2. Search for **S3** in the console search bar and open it.
3. Click **Create bucket**.
4. **Bucket name:** bucket names are globally unique across all of AWS. Use a pattern like:

   ```
   cloud-assignment-portal-YOURNAME-2026
   ```

   Replace `YOURNAME` with your name or roll number, lowercase letters/numbers/hyphens only. Example pattern only — do not copy someone else's exact name. Write your final bucket name in your notes.
5. **Object Ownership:** keep the default **ACLs disabled (recommended)**.
6. **Block Public Access settings:** keep **Block all public access** **ON** (all four checkboxes ticked). This is important — our files must stay private and are reached only through presigned URLs.
7. **Bucket Versioning:** **Disable** (keeps storage simple and avoids paying for old file versions).
8. **Default encryption:** **Server-side encryption with Amazon S3 managed keys (SSE-S3)**.
9. Leave other settings at their defaults and click **Create bucket**.

## Step 3 — Add the bucket CORS rules

Browsers block a website from uploading to a different domain (S3) unless the bucket's CORS rules allow that website's origin. Our project includes a ready file: `aws/bucket-cors.json`.

1. Open your bucket in the S3 console → **Permissions** tab.
2. Scroll to **Cross-origin resource sharing (CORS)** → **Edit**.
3. Paste the contents of `aws/bucket-cors.json`. It already allows:
   - `http://localhost:8000` and `http://localhost:3000` (local testing)
   - `https://YOUR-VERCEL-DOMAIN.vercel.app` — **replace this placeholder** with your real Vercel domain once you know it in Step 6 (for example `https://cloud-assignment-portal-abc.vercel.app`). An origin is scheme + domain only, no trailing path.
4. Save. You will come back and update the Vercel origin after the first deployment if you deploy before editing this.

> CORS is not what makes files private — Block Public Access + presigned URLs do that. CORS only tells the browser which websites may talk to the bucket.

## Step 4 — Create a least-privilege IAM user and access key

The Vercel function needs AWS credentials that can do **only three things** — put, get, and delete objects under `submissions/` in **your one bucket**. It must not have administrator access.

1. In the AWS Console, search for **IAM** and open it.
2. Go to **Policies** → **Create policy** → **JSON** tab.
3. Paste `aws/iam-policy.json` (it already contains the bucket name `saboordevv-cloud-assignment-portal`; change it only if your bucket name is different). The policy allows only:
   - `s3:PutObject`, `s3:GetObject`, `s3:DeleteObject`
   - on `arn:aws:s3:::saboordevv-cloud-assignment-portal/submissions/*`
4. Name the policy something like `cloud-assignment-portal-s3` and create it.
5. Go to **Users** → **Create user**. Name it `cloud-assignment-portal-app`.
   - Do **not** give it AWS Management Console access; it is only for the app.
   - Attach the policy you just created (**Attach policies directly** → select `cloud-assignment-portal-s3`).
6. Open the new user → **Security credentials** tab → **Create access key**.
   - Choose the use case for an application running outside AWS (wording may vary), continue, and create the key.
   - AWS shows the **Access key ID** and **Secret access key** once. Copy both directly into Vercel in Step 6. **Do not** paste the secret into chat, GitHub, `config.js`, or a screenshot. If you lose it, delete the key and create a new one.

## Step 5 — Set a $1 AWS Budget alert

1. In the AWS Console, search for **Billing and Cost Management** → **Budgets** → **Create budget**.
2. Choose a **monthly cost budget** (template wording may vary).
3. Set the budgeted amount to **1 USD**.
4. Add an email alert at **80%** (and/or 100%) of the budget to your email.
5. Save. If anything unexpected starts using AWS resources, you get an email early instead of a surprise later.

## Step 6 — Deploy on Vercel and add environment variables

S3 mode **must** run on Vercel (or another host that can run `api/presign.js`), because the presign function is server-side code. Opening `index.html` as a file, or hosting only static files on GitHub Pages/Netlify Drop, cannot run it — the app will show a clear error telling you this, and you can switch `STORAGE_PROVIDER` to `"supabase"` for those hosts.

1. First finish the Supabase side from `README.md`: run the SQL, turn off **Confirm email** for the class demo, and paste your Supabase Project URL + anon/publishable key into `config.js`. Confirm `STORAGE_PROVIDER: "s3"` in `config.js`.
2. Put this project folder in a GitHub repository (the `.gitignore` already excludes `.env*` and `node_modules/`). Check that no real secret is in any file before pushing.
3. On [vercel.com](https://vercel.com): **Add New → Project** → import the repository.
   - Framework preset: **Other**
   - Build command: leave empty (Vercel installs `package.json` dependencies automatically)
   - Output directory: project root (default)
4. Before or right after the first deploy, open the Vercel project → **Settings → Environment Variables** and add these six variables (Production, and Preview if you use it):

   | Name | Value |
   |---|---|
   | `AWS_REGION` | `ap-southeast-2` |
   | `AWS_ACCESS_KEY_ID` | access key ID from Step 4 |
   | `AWS_SECRET_ACCESS_KEY` | secret access key from Step 4 — **only here** |
   | `S3_BUCKET_NAME` | your exact bucket name |
   | `SUPABASE_URL` | `https://YOUR_PROJECT_REF.supabase.co` |
   | `SUPABASE_ANON_KEY` | your Supabase anon/publishable key |

   `.env.example` in this project lists the same names with placeholders.
5. **Redeploy** after adding/changing environment variables (Deployments → ⋯ → Redeploy), because running functions do not pick up new variables automatically.
6. Note your Vercel domain, go back to **Step 3**, and make sure the bucket CORS `AllowedOrigins` contains your exact `https://...vercel.app` origin. Save the CORS change.

## Step 7 — End-to-end test (do this before presenting)

1. Open your Vercel URL. The banner should say **Cloud Mode** and mention AWS S3.
2. Create/sign in as the **Teacher** account and publish an assignment.
3. Sign out, sign in as a **Student**, and upload a small PDF. You should see a success message.
4. In the AWS Console → S3 → your bucket → **Objects**, open the `submissions/` folder. You should see the uploaded object under `submissions/{student_id}/{assignment_id}/...`. This proves the file really is in S3.
5. Sign in as Teacher, download the submission, and confirm the file opens. Enter marks/feedback and save.
6. Sign in as Student and confirm marks/feedback are visible. Download your own file once.
7. Resubmit a different file as Student and confirm in the S3 console that the old object was replaced (old key deleted, new key present).
8. Optional security check: copy an S3 object URL from the console and open it in a private/incognito window without the presigned query string — it must be denied, because the bucket is private.

If all of that works, take screenshots for your report: Vercel deployment, S3 bucket objects, and the app dashboard. Do not screenshot access keys or environment variable values.

---

## Troubleshooting

| Problem | Likely cause and fix |
|---|---|
| "The S3 presign API is not available here" | The site is not running on Vercel (file://, GitHub Pages, Netlify Drop, or plain static server), so `api/presign.js` cannot run. Deploy on Vercel, or set `STORAGE_PROVIDER: "supabase"` in `config.js`. |
| Upload fails in browser, console shows CORS error | Bucket CORS does not contain your exact website origin. In S3 → bucket → Permissions → CORS, add your exact `https://...vercel.app` origin (and `http://localhost:8000` for local tests), then retry. Origins must match exactly — scheme, domain, and port. |
| S3 returns **403 Forbidden** on upload/download | Check: IAM policy bucket name is your real bucket; the access key belongs to the IAM user with that policy; `AWS_REGION` in Vercel matches the bucket region (`ap-southeast-2`); bucket name in `S3_BUCKET_NAME` is exact; system clock is correct (presigned URLs are time-sensitive). |
| SignatureDoesNotMatch | Usually a wrong/extra-space secret key in Vercel, wrong region, or the browser changed the `Content-Type` after signing. Re-copy the secret carefully into Vercel, confirm `ap-southeast-2`, redeploy, and retry. |
| "Server is not configured. Missing environment variables: …" | Add the named variables in Vercel → Settings → Environment Variables, then **redeploy**. The message names variables only, never values. |
| 401 / session expired from the API | Sign out and sign in again. Also confirm `SUPABASE_URL`/`SUPABASE_ANON_KEY` in Vercel match the same Supabase project as `config.js`. |
| Download says the submission is in Supabase Storage | That row was uploaded while `STORAGE_PROVIDER` was `"supabase"`. It still downloads through Supabase. New uploads use the current provider; the app records the provider per submission. |
| Metadata error mentioning `storage_provider` | Run `supabase-s3-migration.sql` (or the current `supabase-setup.sql`) in the Supabase SQL Editor. |
| Works on Vercel but not localhost | Local static servers cannot run `api/presign.js`. For local S3 testing use the Vercel CLI (`vercel dev`, which also needs the environment variables), or test S3 on the deployed Vercel URL and use Demo Mode / Supabase provider locally. |

## Cost note

S3 charges for storage, requests, and data transfer out. For a class project (megabytes of PDFs, a handful of uploads/downloads), the cost is a few cents and is covered by new-account Free Tier credits on the Free plan. The $1 budget alert from Step 5 protects you from surprises. Do not upload large videos or share presigned URLs publicly.

## Security and viva explanation

- **Why is the bucket private?** Assignment files belong to students. With Block Public Access on, nobody can list or open files by guessing URLs. Access happens only through short-lived presigned URLs issued after the server checks who you are.
- **What is a presigned URL?** A normal S3 URL plus a cryptographic signature and expiry, created server-side with the IAM credentials. It grants one operation (PUT or GET) on one object key for a few minutes — 300 seconds for upload, 120 seconds for download in this project.
- **Why not put AWS keys in the frontend?** Anyone can read browser code and steal the keys, then upload/delete anything the keys allow. Keys stay in Vercel environment variables; the browser only receives temporary URLs.
- **How does the server know a student may upload?** The browser sends its Supabase session token. `api/presign.js` verifies it with Supabase Auth, reads the role from `profiles`, allows only students, and forces the key under that student's own `submissions/{student_id}/...` prefix. Downloads read the key from the database row and allow only the owning student or a teacher.
- **Least privilege:** the IAM policy allows only Put/Get/Delete on `submissions/*` in one bucket — no console access, no other buckets, no admin rights.
- **Multi-cloud architecture:** Vercel (hosting + serverless function), Supabase (Auth + PostgreSQL), AWS S3 (object storage). Each service does the job it is best at, and the metadata/database vs file/object-storage split is the same cloud concept as before.
- **Limitations to state honestly:** teacher role is still self-selected at sign-up; anyone with a presigned URL can use it until it expires; there is no virus/plagiarism scanning; the Free plan credits expire after 6 months.

## Cleanup after the project

1. Download anything you need to keep.
2. In S3, empty the bucket (delete objects under `submissions/`), then delete the bucket if you will not use it again.
3. In IAM, deactivate/delete the access key, then delete the `cloud-assignment-portal-app` user and its policy if no longer needed.
4. In Vercel, delete the project or remove the AWS environment variables.
5. Keep the $1 budget alert until the AWS account is closed or you are sure nothing is running.
