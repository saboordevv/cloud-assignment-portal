/* Cloud Assignment Portal — AWS S3 presigned URL service.
 *
 * Runs only on the server (Vercel serverless function). The browser
 * never sees AWS credentials: it asks this function for a short-lived
 * presigned URL, then uploads/downloads directly to/from the private
 * S3 bucket.
 *
 * Required Vercel Environment Variables (server-side only):
 *   AWS_REGION, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY,
 *   S3_BUCKET_NAME, SUPABASE_URL, SUPABASE_ANON_KEY
 *
 * Security model:
 *   - Every request must carry a valid Supabase session JWT.
 *   - The JWT is verified against Supabase Auth, and the caller's
 *     role is read from the profiles table (with the caller's own
 *     JWT, so Row Level Security still applies).
 *   - Only students may upload, and only into their own key prefix:
 *       submissions/{student_id}/{assignment_id}/{file}
 *   - Downloads resolve the object key from the submissions row in
 *     the database (not from a client-supplied key) and are allowed
 *     only for the owning student or a teacher.
 *   - Deletes are limited to the owning student / a teacher and to
 *     keys inside that submission's own prefix (old-file cleanup).
 */

"use strict";

var MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 MB, same as the frontend
var UPLOAD_EXPIRES_SECONDS = 300;
var DOWNLOAD_EXPIRES_SECONDS = 120;

var MIME_BY_EXTENSION = {
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};
var ALLOWED_MIME_TYPES = [
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
  "image/gif",
];

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(payload));
}

function fail(res, status, message) {
  sendJson(res, status, { error: message });
}

function readBody(req) {
  if (req.body && typeof req.body === "object") return Promise.resolve(req.body);
  if (typeof req.body === "string" && req.body.trim() !== "") {
    try {
      return Promise.resolve(JSON.parse(req.body));
    } catch (e) {
      return Promise.reject(new Error("Request body must be valid JSON."));
    }
  }
  return new Promise(function (resolve, reject) {
    var chunks = [];
    req.on("data", function (chunk) { chunks.push(chunk); });
    req.on("end", function () {
      var raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(new Error("Request body must be valid JSON."));
      }
    });
    req.on("error", reject);
  });
}

function getEnv() {
  var env = {
    region: process.env.AWS_REGION,
    accessKeyId: process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
    bucket: process.env.S3_BUCKET_NAME,
    supabaseUrl: (process.env.SUPABASE_URL || "").replace(/\/+$/, ""),
    supabaseAnonKey: process.env.SUPABASE_ANON_KEY,
  };
  var missing = [];
  if (!env.region) missing.push("AWS_REGION");
  if (!env.accessKeyId) missing.push("AWS_ACCESS_KEY_ID");
  if (!env.secretAccessKey) missing.push("AWS_SECRET_ACCESS_KEY");
  if (!env.bucket) missing.push("S3_BUCKET_NAME");
  if (!env.supabaseUrl) missing.push("SUPABASE_URL");
  if (!env.supabaseAnonKey) missing.push("SUPABASE_ANON_KEY");
  env.missing = missing;
  return env;
}

var cachedS3Client = null;
var cachedS3ClientKey = "";
function getS3Client(env) {
  var cacheKey = env.region + "|" + env.accessKeyId + "|" + env.bucket;
  if (cachedS3Client && cachedS3ClientKey === cacheKey) return cachedS3Client;
  var clientS3 = require("@aws-sdk/client-s3");
  cachedS3Client = new clientS3.S3Client({
    region: env.region,
    credentials: {
      accessKeyId: env.accessKeyId,
      secretAccessKey: env.secretAccessKey,
    },
  });
  cachedS3ClientKey = cacheKey;
  return cachedS3Client;
}

function sanitizeFileName(name) {
  var clean = String(name || "file").replace(/[^a-zA-Z0-9._-]+/g, "_");
  clean = clean.replace(/^\.+/, "");
  return clean.slice(-120) || "file";
}

function extensionOf(fileName) {
  var parts = String(fileName || "").split(".");
  return parts.length > 1 ? parts.pop().toLowerCase() : "";
}

function isUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    String(value || "")
  );
}

function validateUpload(body) {
  var fileName = sanitizeFileName(body.fileName);
  var ext = extensionOf(fileName);
  var contentType = String(body.contentType || "").toLowerCase();
  var fileSize = Number(body.fileSize);

  if (!isUuid(body.assignmentId)) {
    return { error: "A valid assignmentId is required." };
  }
  if (!MIME_BY_EXTENSION[ext]) {
    return {
      error:
        "Unsupported file type. Please upload a PDF, DOC, DOCX, or image (PNG, JPG, JPEG, WEBP, GIF).",
    };
  }
  if (!contentType) contentType = MIME_BY_EXTENSION[ext];
  if (ALLOWED_MIME_TYPES.indexOf(contentType) === -1) {
    return { error: "Unsupported file type (" + contentType + ")." };
  }
  // The declared type must match the extension family, so a renamed
  // file cannot smuggle a different content type into the bucket.
  var expected = MIME_BY_EXTENSION[ext];
  var typeMatches =
    contentType === expected ||
    (expected === "image/jpeg" && contentType === "image/jpg");
  if (!typeMatches) {
    return { error: "File type does not match the file extension." };
  }
  if (!Number.isFinite(fileSize) || fileSize <= 0) {
    return { error: "That file is empty. Please choose a valid file." };
  }
  if (fileSize > MAX_FILE_BYTES) {
    return { error: "File is too large. Maximum size is 10 MB." };
  }
  return {
    fileName: fileName,
    contentType: expected,
    fileSize: Math.floor(fileSize),
  };
}

function supabaseHeaders(env, token) {
  return {
    apikey: env.supabaseAnonKey,
    Authorization: "Bearer " + token,
    Accept: "application/json",
  };
}

async function verifyUser(env, token) {
  var response = await fetch(env.supabaseUrl + "/auth/v1/user", {
    method: "GET",
    headers: supabaseHeaders(env, token),
  });
  if (!response.ok) return null;
  var user = await response.json();
  if (!user || !user.id) return null;
  return user;
}

async function fetchProfile(env, token, userId) {
  var url =
    env.supabaseUrl +
    "/rest/v1/profiles?id=eq." +
    encodeURIComponent(userId) +
    "&select=id,email,full_name,role";
  var response = await fetch(url, { headers: supabaseHeaders(env, token) });
  if (!response.ok) return null;
  var rows = await response.json();
  return Array.isArray(rows) && rows.length ? rows[0] : null;
}

async function fetchAssignment(env, token, assignmentId) {
  var url =
    env.supabaseUrl +
    "/rest/v1/assignments?id=eq." +
    encodeURIComponent(assignmentId) +
    "&select=id";
  var response = await fetch(url, { headers: supabaseHeaders(env, token) });
  if (!response.ok) return null;
  var rows = await response.json();
  return Array.isArray(rows) && rows.length ? rows[0] : null;
}

async function fetchSubmission(env, token, submissionId) {
  var url =
    env.supabaseUrl +
    "/rest/v1/submissions?id=eq." +
    encodeURIComponent(submissionId) +
    "&select=id,assignment_id,student_id,file_name,file_path,storage_provider,file_type,file_size";
  var response = await fetch(url, { headers: supabaseHeaders(env, token) });
  if (!response.ok) return null;
  var rows = await response.json();
  return Array.isArray(rows) && rows.length ? rows[0] : null;
}

function keyBelongsToSubmission(key, studentId, assignmentId) {
  if (typeof key !== "string") return false;
  var prefix = "submissions/" + studentId + "/" + assignmentId + "/";
  if (key.indexOf(prefix) !== 0) return false;
  var rest = key.slice(prefix.length);
  if (!rest || rest.indexOf("/") !== -1 || rest.indexOf("..") !== -1) return false;
  return !!MIME_BY_EXTENSION[extensionOf(rest)];
}

async function handleUpload(env, user, profile, body, res) {
  if (profile.role !== "student") {
    return fail(res, 403, "Only students can upload submissions.");
  }
  var checked = validateUpload(body);
  if (checked.error) return fail(res, 400, checked.error);

  var assignment = await fetchAssignment(env, body._token, body.assignmentId);
  if (!assignment) return fail(res, 404, "Assignment not found.");

  var key =
    "submissions/" +
    user.id +
    "/" +
    body.assignmentId +
    "/" +
    Date.now() +
    "-" +
    checked.fileName;

  var clientS3 = require("@aws-sdk/client-s3");
  var presigner = require("@aws-sdk/s3-request-presigner");
  var command = new clientS3.PutObjectCommand({
    Bucket: env.bucket,
    Key: key,
    ContentType: checked.contentType,
    ContentLength: checked.fileSize,
  });
  var uploadUrl = await presigner.getSignedUrl(getS3Client(env), command, {
    expiresIn: UPLOAD_EXPIRES_SECONDS,
  });

  return sendJson(res, 200, {
    uploadUrl: uploadUrl,
    key: key,
    contentType: checked.contentType,
    expiresIn: UPLOAD_EXPIRES_SECONDS,
    storageProvider: "s3",
  });
}

async function handleDownload(env, user, profile, body, res) {
  if (!isUuid(body.submissionId)) {
    return fail(res, 400, "A valid submissionId is required.");
  }
  var submission = await fetchSubmission(env, body._token, body.submissionId);
  if (!submission) return fail(res, 404, "Submission not found.");

  var isOwner = submission.student_id === user.id;
  if (!isOwner && profile.role !== "teacher") {
    return fail(res, 403, "You can only download your own submission.");
  }
  if ((submission.storage_provider || "supabase") !== "s3") {
    return fail(
      res,
      400,
      "This submission is stored in Supabase Storage, not AWS S3."
    );
  }
  if (
    !keyBelongsToSubmission(
      submission.file_path,
      submission.student_id,
      submission.assignment_id
    )
  ) {
    return fail(res, 400, "Stored file path is not a valid S3 submission key.");
  }

  var clientS3 = require("@aws-sdk/client-s3");
  var presigner = require("@aws-sdk/s3-request-presigner");
  var downloadName = sanitizeFileName(submission.file_name);
  var command = new clientS3.GetObjectCommand({
    Bucket: env.bucket,
    Key: submission.file_path,
    ResponseContentDisposition:
      'attachment; filename="' + downloadName.replace(/"/g, "") + '"',
    ResponseContentType:
      ALLOWED_MIME_TYPES.indexOf(submission.file_type) !== -1
        ? submission.file_type
        : MIME_BY_EXTENSION[extensionOf(downloadName)],
  });
  var downloadUrl = await presigner.getSignedUrl(getS3Client(env), command, {
    expiresIn: DOWNLOAD_EXPIRES_SECONDS,
  });

  return sendJson(res, 200, {
    downloadUrl: downloadUrl,
    fileName: submission.file_name,
    expiresIn: DOWNLOAD_EXPIRES_SECONDS,
    storageProvider: "s3",
  });
}

async function handleDelete(env, user, profile, body, res) {
  var key = typeof body.key === "string" ? body.key : "";
  var studentId = null;
  var assignmentId = null;

  if (body.submissionId) {
    if (!isUuid(body.submissionId)) {
      return fail(res, 400, "A valid submissionId is required.");
    }
    var submission = await fetchSubmission(env, body._token, body.submissionId);
    if (!submission) return fail(res, 404, "Submission not found.");
    var isOwner = submission.student_id === user.id;
    if (!isOwner && profile.role !== "teacher") {
      return fail(res, 403, "You can only delete your own submission file.");
    }
    studentId = submission.student_id;
    assignmentId = submission.assignment_id;
    // No explicit key: delete the object the database points to.
    if (!key) {
      if ((submission.storage_provider || "supabase") !== "s3") {
        return fail(
          res,
          400,
          "This submission is stored in Supabase Storage, not AWS S3."
        );
      }
      key = submission.file_path;
    }
  } else if (body.assignmentId && key) {
    // Orphan cleanup: the file reached S3 but saving its metadata
    // failed, so there is no submission row yet. A student may clean
    // up only inside their own prefix for that assignment.
    if (!isUuid(body.assignmentId)) {
      return fail(res, 400, "A valid assignmentId is required.");
    }
    if (profile.role !== "student") {
      return fail(res, 403, "Only students can clean up their uploaded files.");
    }
    studentId = user.id;
    assignmentId = body.assignmentId;
  } else {
    return fail(res, 400, "Provide submissionId, or assignmentId with key.");
  }

  if (!keyBelongsToSubmission(key, studentId, assignmentId)) {
    return fail(res, 403, "That file key does not belong to this submission.");
  }

  var clientS3 = require("@aws-sdk/client-s3");
  await getS3Client(env).send(
    new clientS3.DeleteObjectCommand({ Bucket: env.bucket, Key: key })
  );
  return sendJson(res, 200, { deleted: true, key: key });
}

async function handler(req, res) {
  try {
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return fail(res, 405, "Method not allowed. Use POST.");
    }

    var env = getEnv();
    if (env.missing.length) {
      // Name the missing variables (never their values) so setup
      // mistakes are easy to fix in the Vercel dashboard.
      return fail(
        res,
        500,
        "Server is not configured. Missing environment variables: " +
          env.missing.join(", ") +
          ". Add them in Vercel Project Settings -> Environment Variables, then redeploy."
      );
    }

    var authHeader = req.headers.authorization || req.headers.Authorization || "";
    var match = /^Bearer\s+(.+)$/i.exec(String(authHeader));
    if (!match) {
      return fail(res, 401, "Missing Supabase session token. Please sign in again.");
    }
    var token = match[1].trim();

    var body;
    try {
      body = await readBody(req);
    } catch (e) {
      return fail(res, 400, e.message);
    }
    if (!body || typeof body !== "object") body = {};
    body._token = token;

    var user = await verifyUser(env, token);
    if (!user) {
      return fail(res, 401, "Your session is invalid or expired. Please sign in again.");
    }
    var profile = await fetchProfile(env, token, user.id);
    if (!profile) {
      return fail(res, 403, "No profile found for this account. Please sign in again.");
    }

    if (body.action === "upload") return await handleUpload(env, user, profile, body, res);
    if (body.action === "download") return await handleDownload(env, user, profile, body, res);
    if (body.action === "delete") return await handleDelete(env, user, profile, body, res);
    return fail(res, 400, 'Unknown action. Use "upload", "download", or "delete".');
  } catch (err) {
    // Log server-side for Vercel function logs; never return secrets,
    // stack traces, or raw AWS/Supabase error details to the browser.
    console.error("presign error:", err && err.name ? err.name : "unknown");
    if (!res.writableEnded) {
      return fail(
        res,
        500,
        "Could not create a secure storage link. Check the Vercel function logs and AWS/Supabase settings."
      );
    }
  }
}

module.exports = handler;
// Exported for the mocked unit tests in tests/presign.test.js.
module.exports._test = {
  validateUpload: validateUpload,
  sanitizeFileName: sanitizeFileName,
  keyBelongsToSubmission: keyBelongsToSubmission,
  MAX_FILE_BYTES: MAX_FILE_BYTES,
};
