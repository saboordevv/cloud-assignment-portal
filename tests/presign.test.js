/* Mocked unit tests for api/presign.js.
 *
 * No real AWS/Supabase calls are made: global fetch is stubbed to
 * imitate Supabase Auth/PostgREST, and fake AWS credentials are used
 * only so the AWS SDK can sign presigned URLs locally. The delete
 * path is tested for its authorization rejection only, because a
 * successful delete would call the real S3 endpoint.
 *
 * Run: npm test   (after npm install)
 */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

process.env.AWS_REGION = "ap-southeast-2";
process.env.AWS_ACCESS_KEY_ID = "test-access-key-id";
process.env.AWS_SECRET_ACCESS_KEY = "test-" + "secret-access-key";
process.env.S3_BUCKET_NAME = "test-assignment-bucket";
process.env.SUPABASE_URL = "https://test-project.supabase.co";
process.env.SUPABASE_ANON_KEY = "test-anon-key";

const STUDENT_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_STUDENT_ID = "22222222-2222-4222-8222-222222222222";
const TEACHER_ID = "33333333-3333-4333-8333-333333333333";
const ASSIGNMENT_ID = "44444444-4444-4444-8444-444444444444";
const SUBMISSION_ID = "55555555-5555-4555-8555-555555555555";

const USERS = {
  "token-student": { id: STUDENT_ID, email: "student@example.com" },
  "token-other": { id: OTHER_STUDENT_ID, email: "other@example.com" },
  "token-teacher": { id: TEACHER_ID, email: "teacher@example.com" },
};
const PROFILES = {
  [STUDENT_ID]: { id: STUDENT_ID, email: "student@example.com", full_name: "Student", role: "student" },
  [OTHER_STUDENT_ID]: { id: OTHER_STUDENT_ID, email: "other@example.com", full_name: "Other", role: "student" },
  [TEACHER_ID]: { id: TEACHER_ID, email: "teacher@example.com", full_name: "Teacher", role: "teacher" },
};

function jsonResponse(status, payload) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  };
}

global.fetch = async (url, options = {}) => {
  const auth = (options.headers && options.headers.Authorization) || "";
  const token = auth.replace(/^Bearer\s+/i, "");
  const user = USERS[token];

  if (String(url).includes("/auth/v1/user")) {
    return user ? jsonResponse(200, user) : jsonResponse(401, { message: "invalid" });
  }
  if (String(url).includes("/rest/v1/profiles")) {
    const id = decodeURIComponent(String(url).match(/id=eq\.([^&]+)/)[1]);
    return jsonResponse(200, PROFILES[id] ? [PROFILES[id]] : []);
  }
  if (String(url).includes("/rest/v1/assignments")) {
    return jsonResponse(200, [{ id: ASSIGNMENT_ID }]);
  }
  if (String(url).includes("/rest/v1/submissions")) {
    return jsonResponse(200, [
      {
        id: SUBMISSION_ID,
        assignment_id: ASSIGNMENT_ID,
        student_id: STUDENT_ID,
        file_name: "report.pdf",
        file_path: `submissions/${STUDENT_ID}/${ASSIGNMENT_ID}/123-report.pdf`,
        storage_provider: "s3",
        file_type: "application/pdf",
        file_size: 12345,
      },
    ]);
  }
  throw new Error("Unexpected fetch in test: " + url);
};

const handler = require("../api/presign.js");

async function call(body, token) {
  const req = {
    method: "POST",
    headers: token ? { authorization: "Bearer " + token } : {},
    body,
  };
  const res = {
    statusCode: null,
    headers: {},
    writableEnded: false,
    setHeader(name, value) {
      this.headers[name.toLowerCase()] = value;
    },
    end(payload) {
      this.writableEnded = true;
      this.payload = JSON.parse(payload);
    },
  };
  await handler(req, res);
  return res;
}

test("rejects requests without a Supabase token", async () => {
  const res = await call({ action: "upload" }, null);
  assert.equal(res.statusCode, 401);
});

test("rejects teacher uploads", async () => {
  const res = await call(
    {
      action: "upload",
      assignmentId: ASSIGNMENT_ID,
      fileName: "report.pdf",
      contentType: "application/pdf",
      fileSize: 1000,
    },
    "token-teacher"
  );
  assert.equal(res.statusCode, 403);
});

test("student upload returns a presigned URL and own-prefix key", async () => {
  const res = await call(
    {
      action: "upload",
      assignmentId: ASSIGNMENT_ID,
      fileName: "My Report (final).pdf",
      contentType: "application/pdf",
      fileSize: 2048,
    },
    "token-student"
  );
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.storageProvider, "s3");
  assert.equal(res.payload.expiresIn, 300);
  assert.ok(
    res.payload.key.startsWith(`submissions/${STUDENT_ID}/${ASSIGNMENT_ID}/`),
    res.payload.key
  );
  assert.ok(res.payload.key.endsWith("-My_Report_final_.pdf"), res.payload.key);
  const url = new URL(res.payload.uploadUrl);
  assert.ok(url.hostname.includes("test-assignment-bucket"), url.hostname);
  assert.ok(url.hostname.includes("ap-southeast-2"), url.hostname);
  assert.ok(url.searchParams.has("X-Amz-Signature"));
  assert.equal(url.searchParams.get("X-Amz-Expires"), "300");
});

test("rejects unsupported type and oversize files", async () => {
  const badType = await call(
    {
      action: "upload",
      assignmentId: ASSIGNMENT_ID,
      fileName: "payload.exe",
      contentType: "application/octet-stream",
      fileSize: 1000,
    },
    "token-student"
  );
  assert.equal(badType.statusCode, 400);

  const mismatched = await call(
    {
      action: "upload",
      assignmentId: ASSIGNMENT_ID,
      fileName: "report.pdf",
      contentType: "image/png",
      fileSize: 1000,
    },
    "token-student"
  );
  assert.equal(mismatched.statusCode, 400);

  const tooBig = await call(
    {
      action: "upload",
      assignmentId: ASSIGNMENT_ID,
      fileName: "report.pdf",
      contentType: "application/pdf",
      fileSize: 10 * 1024 * 1024 + 1,
    },
    "token-student"
  );
  assert.equal(tooBig.statusCode, 400);
});

test("other student cannot download someone else's submission", async () => {
  const res = await call(
    { action: "download", submissionId: SUBMISSION_ID },
    "token-other"
  );
  assert.equal(res.statusCode, 403);
});

test("teacher download returns a 120-second presigned GET URL", async () => {
  const res = await call(
    { action: "download", submissionId: SUBMISSION_ID },
    "token-teacher"
  );
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.expiresIn, 120);
  const url = new URL(res.payload.downloadUrl);
  assert.ok(url.pathname.includes(encodeURIComponent("123-report.pdf")) || url.pathname.includes("123-report.pdf"));
  assert.equal(url.searchParams.get("X-Amz-Expires"), "120");
  assert.ok(url.searchParams.has("X-Amz-Signature"));
});

test("owner student can download own submission", async () => {
  const res = await call(
    { action: "download", submissionId: SUBMISSION_ID },
    "token-student"
  );
  assert.equal(res.statusCode, 200);
});

test("delete rejects keys outside the submission prefix", async () => {
  const res = await call(
    {
      action: "delete",
      submissionId: SUBMISSION_ID,
      key: `submissions/${OTHER_STUDENT_ID}/${ASSIGNMENT_ID}/123-report.pdf`,
    },
    "token-student"
  );
  assert.equal(res.statusCode, 403);
});

test("delete rejects other students entirely", async () => {
  const res = await call(
    { action: "delete", submissionId: SUBMISSION_ID },
    "token-other"
  );
  assert.equal(res.statusCode, 403);
});
