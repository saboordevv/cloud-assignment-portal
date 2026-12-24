/* Cloud Assignment Portal
   Static frontend (HTML/CSS/vanilla JS) + cloud backend services.
   - Cloud Mode: Supabase Auth + PostgreSQL for accounts/data, and
     file storage in a private AWS S3 bucket (primary, through
     presigned URLs from the Vercel function in api/presign.js) or
     the private Supabase Storage bucket (fallback). The provider
     is chosen by STORAGE_PROVIDER in config.js.
   - Demo Mode: only when config.js still has placeholders (or the
     Supabase CDN cannot load). Uses localStorage sample data and
     stores upload metadata only — files are NOT uploaded anywhere. */
(function () {
  "use strict";

  var BUCKET = "assignment-files";
  var MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 MB
  var ALLOWED_EXTENSIONS = ["pdf", "doc", "docx", "png", "jpg", "jpeg", "webp", "gif"];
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
  var DEMO_STORAGE_KEY = "cloud-assignment-portal-demo-v1";

  var config = window.APP_CONFIG || {};
  var isConfigured =
    typeof config.SUPABASE_URL === "string" &&
    typeof config.SUPABASE_ANON_KEY === "string" &&
    config.SUPABASE_URL.indexOf("YOUR_PROJECT_REF") === -1 &&
    config.SUPABASE_ANON_KEY.indexOf("YOUR_SUPABASE_ANON_KEY") === -1 &&
    config.SUPABASE_URL.trim() !== "" &&
    config.SUPABASE_ANON_KEY.trim() !== "";
  var cdnLoaded = typeof window.supabase !== "undefined" && !!window.supabase.createClient;
  var mode = isConfigured && cdnLoaded ? "cloud" : "demo";
  var storageProvider =
    String(config.STORAGE_PROVIDER || "s3").toLowerCase() === "supabase" ? "supabase" : "s3";
  var presignApiPath =
    typeof config.PRESIGN_API_PATH === "string" && config.PRESIGN_API_PATH.trim() !== ""
      ? config.PRESIGN_API_PATH.trim()
      : "/api/presign";
  var supabaseClient = null;

  var currentUser = null; // { id, email, full_name, role }
  var assignments = [];
  var submissions = [];
  var profilesById = {};
  var authMode = "signin"; // or "signup"
  var enteringApp = false;
  var toastTimer = null;

  function $(id) { return document.getElementById(id); }

  var els = {
    modeBadge: $("modeBadge"),
    modeBanner: $("modeBanner"),
    userChip: $("userChip"),
    signOutBtn: $("signOutBtn"),
    authView: $("authView"),
    appView: $("appView"),
    demoPanel: $("demoPanel"),
    cloudAuthPanel: $("cloudAuthPanel"),
    demoTeacherBtn: $("demoTeacherBtn"),
    demoStudentBtn: $("demoStudentBtn"),
    resetDemoBtn: $("resetDemoBtn"),
    tabSignIn: $("tabSignIn"),
    tabSignUp: $("tabSignUp"),
    authForm: $("authForm"),
    nameField: $("nameField"),
    roleField: $("roleField"),
    fullName: $("fullName"),
    role: $("role"),
    email: $("email"),
    password: $("password"),
    authSubmitBtn: $("authSubmitBtn"),
    authMessage: $("authMessage"),
    dashboardSub: $("dashboardSub"),
    refreshBtn: $("refreshBtn"),
    statsRow: $("statsRow"),
    teacherPanel: $("teacherPanel"),
    assignmentForm: $("assignmentForm"),
    aTitle: $("aTitle"),
    aSubject: $("aSubject"),
    aDescription: $("aDescription"),
    aDeadline: $("aDeadline"),
    createAssignmentBtn: $("createAssignmentBtn"),
    assignmentMessage: $("assignmentMessage"),
    searchInput: $("searchInput"),
    filterSelect: $("filterSelect"),
    assignmentsList: $("assignmentsList"),
    assignmentsEmpty: $("assignmentsEmpty"),
    assignmentsEmptyText: $("assignmentsEmptyText"),
    submissionsTitle: $("submissionsTitle"),
    submissionsList: $("submissionsList"),
    submissionsEmpty: $("submissionsEmpty"),
    submissionsEmptyText: $("submissionsEmptyText"),
    toast: $("toast"),
    confirmModal: $("confirmModal"),
    confirmText: $("confirmText"),
    confirmCancelBtn: $("confirmCancelBtn"),
    confirmDeleteBtn: $("confirmDeleteBtn"),
    loadingOverlay: $("loadingOverlay"),
    loadingText: $("loadingText"),
  };

  /* ---------------- Utilities ---------------- */

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatDateTime(value) {
    if (!value) return "—";
    var d = new Date(value);
    if (isNaN(d.getTime())) return "—";
    return d.toLocaleString(undefined, {
      day: "numeric", month: "short", year: "numeric",
      hour: "numeric", minute: "2-digit",
    });
  }

  function formatFileSize(bytes) {
    var n = Number(bytes) || 0;
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
    return (n / (1024 * 1024)).toFixed(2) + " MB";
  }

  function statusLabel(status) {
    if (status === "graded") return "Graded";
    if (status === "needs_resubmission") return "Resubmission requested";
    return "Submitted";
  }

  function showToast(message, type) {
    els.toast.textContent = message;
    els.toast.className = "toast" + (type ? " toast-" + type : "");
    els.toast.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { els.toast.hidden = true; }, 5200);
  }

  function setLoading(show, text) {
    els.loadingText.textContent = text || "Loading…";
    els.loadingOverlay.hidden = !show;
  }

  function setMessage(el, message, type) {
    el.textContent = message || "";
    el.className = "form-message" + (type ? " " + type : "");
  }

  function errorMessage(err) {
    if (!err) return "Something went wrong. Please try again.";
    return err.message || String(err);
  }

  function toLocalInputValue(date) {
    function pad(n) { return String(n).padStart(2, "0"); }
    return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate()) +
      "T" + pad(date.getHours()) + ":" + pad(date.getMinutes());
  }

  function sanitizeFileName(name) {
    var clean = String(name || "file").replace(/[^a-zA-Z0-9._-]+/g, "_");
    return clean.slice(-120) || "file";
  }

  function validateFile(file) {
    if (!file) return "Please choose a file first.";
    if (file.size === 0) return "That file is empty. Please choose a valid file.";
    if (file.size > MAX_FILE_BYTES) {
      return "File is too large (" + formatFileSize(file.size) + "). Maximum size is 10 MB.";
    }
    var ext = (file.name.split(".").pop() || "").toLowerCase();
    if (ALLOWED_EXTENSIONS.indexOf(ext) === -1) {
      return "Unsupported file type. Please upload a PDF, DOC, DOCX, or image (PNG, JPG, JPEG, WEBP, GIF).";
    }
    if (file.type && ALLOWED_MIME_TYPES.indexOf(file.type) === -1) {
      return "Unsupported file type (" + file.type + "). Please upload a PDF, DOC, DOCX, or image file.";
    }
    return "";
  }

  /* ---------------- Demo Mode data ---------------- */

  var DEMO_TEACHER = { id: "demo-teacher", email: "teacher@demo.local", full_name: "Demo Teacher", role: "teacher" };
  var DEMO_STUDENT = { id: "demo-student", email: "student@demo.local", full_name: "Demo Student", role: "student" };

  function daysFromNow(days, hour) {
    var d = new Date();
    d.setDate(d.getDate() + days);
    d.setHours(hour == null ? 23 : hour, 59, 0, 0);
    return d.toISOString();
  }

  function seedDemoData() {
    var data = {
      profiles: [
        DEMO_TEACHER,
        DEMO_STUDENT,
        { id: "demo-student-b", email: "student.b@demo.local", full_name: "Demo Student B", role: "student" },
        { id: "demo-student-c", email: "student.c@demo.local", full_name: "Demo Student C", role: "student" },
      ],
      assignments: [
        {
          id: "demo-a1",
          title: "Cloud Service Models Report",
          subject: "Cloud Computing",
          description: "Write a short report comparing IaaS, PaaS, and SaaS with one real example of each. Submit as PDF (maximum 5 pages).",
          deadline: daysFromNow(3),
          created_by: "demo-teacher",
          created_at: daysFromNow(-4, 10),
        },
        {
          id: "demo-a2",
          title: "Virtualization vs Containers Lab",
          subject: "Cloud Computing",
          description: "Explain the difference between virtual machines and containers with a diagram. Submit a PDF or DOCX file.",
          deadline: daysFromNow(7),
          created_by: "demo-teacher",
          created_at: daysFromNow(-2, 10),
        },
        {
          id: "demo-a3",
          title: "Cloud Storage Case Study",
          subject: "Cloud Computing",
          description: "Choose one cloud storage service and discuss its pricing model, durability, and security features.",
          deadline: daysFromNow(-1),
          created_by: "demo-teacher",
          created_at: daysFromNow(-9, 10),
        },
      ],
      submissions: [
        {
          id: "demo-s1",
          assignment_id: "demo-a1",
          student_id: "demo-student",
          file_name: "cloud-service-models.pdf",
          file_path: "demo-local/cloud-service-models.pdf",
          file_size: 248320,
          file_type: "application/pdf",
          status: "graded",
          marks: 85,
          feedback: "Good comparison with clear examples. Add a small table next time.",
          submitted_at: daysFromNow(-1, 18),
        },
        {
          id: "demo-s2",
          assignment_id: "demo-a1",
          student_id: "demo-student-b",
          file_name: "service-models-report.docx",
          file_path: "demo-local/service-models-report.docx",
          file_size: 98304,
          file_type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          status: "submitted",
          marks: null,
          feedback: "",
          submitted_at: daysFromNow(0, 9),
        },
        {
          id: "demo-s3",
          assignment_id: "demo-a2",
          student_id: "demo-student-c",
          file_name: "vm-vs-containers.pdf",
          file_path: "demo-local/vm-vs-containers.pdf",
          file_size: 512000,
          file_type: "application/pdf",
          status: "submitted",
          marks: null,
          feedback: "",
          submitted_at: daysFromNow(0, 11),
        },
      ],
    };
    saveDemoData(data);
    return data;
  }

  function saveDemoData(data) {
    try { localStorage.setItem(DEMO_STORAGE_KEY, JSON.stringify(data)); } catch (e) { /* storage unavailable */ }
  }

  function loadDemoData() {
    try {
      var raw = localStorage.getItem(DEMO_STORAGE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.assignments) && Array.isArray(parsed.submissions)) {
          if (!Array.isArray(parsed.profiles)) parsed.profiles = [DEMO_TEACHER, DEMO_STUDENT];
          return parsed;
        }
      }
    } catch (e) { /* fall through to seed */ }
    return seedDemoData();
  }

  /* ---------------- Mode / view handling ---------------- */

  function renderMode() {
    if (mode === "cloud") {
      els.modeBadge.textContent = "Cloud Mode";
      els.modeBadge.className = "badge badge-cloud";
      els.modeBanner.className = "mode-banner mode-banner-cloud";
      els.modeBanner.textContent = storageProvider === "s3"
        ? "Cloud Mode: accounts and data are in Supabase (Auth + PostgreSQL); submitted files are stored in a private AWS S3 bucket through secure presigned URLs."
        : "Cloud Mode: accounts, data, and files are stored in Supabase (Auth + PostgreSQL + Storage).";
      els.demoPanel.hidden = true;
      els.cloudAuthPanel.hidden = false;
    } else {
      els.modeBadge.textContent = "Demo Mode";
      els.modeBadge.className = "badge badge-demo";
      els.modeBanner.className = "mode-banner mode-banner-demo";
      els.modeBanner.textContent = isConfigured && !cdnLoaded
        ? "Demo Mode (fallback): the Supabase library could not load from the CDN, so sample local data is being used. Files are not uploaded to any cloud."
        : "Demo Mode: Supabase is not connected yet. Sample data is saved only in this browser — files are not uploaded to any cloud. See README.md to connect Supabase.";
      els.demoPanel.hidden = false;
      els.cloudAuthPanel.hidden = true;
    }
  }

  function showAuthView() {
    currentUser = null;
    assignments = [];
    submissions = [];
    profilesById = {};
    els.authView.hidden = false;
    els.appView.hidden = true;
    els.userChip.hidden = true;
    els.signOutBtn.hidden = true;
  }

  function showAppView() {
    els.authView.hidden = true;
    els.appView.hidden = false;
    els.userChip.hidden = false;
    els.signOutBtn.hidden = false;
    els.userChip.textContent =
      currentUser.full_name + " · " + (currentUser.role === "teacher" ? "Teacher" : "Student");
    els.dashboardSub.textContent =
      "Signed in as " + currentUser.email + " (" + currentUser.role + ")" +
      (mode === "demo"
        ? " — Demo Mode, data stays in this browser."
        : storageProvider === "s3"
          ? " — connected to Supabase + AWS S3 cloud storage."
          : " — connected to Supabase cloud.");
    els.teacherPanel.hidden = currentUser.role !== "teacher";
    els.submissionsTitle.textContent =
      currentUser.role === "teacher" ? "All student submissions" : "My submissions";
    if (currentUser.role === "teacher" && !els.aDeadline.value) {
      var d = new Date();
      d.setDate(d.getDate() + 7);
      d.setHours(23, 59, 0, 0);
      els.aDeadline.value = toLocalInputValue(d);
    }
  }

  /* ---------------- Data loading ---------------- */

  function indexProfiles(profiles) {
    profilesById = {};
    (profiles || []).forEach(function (p) { profilesById[p.id] = p; });
  }

  function loadDemoIntoState() {
    var data = loadDemoData();
    assignments = data.assignments.slice().sort(function (a, b) {
      return new Date(a.deadline) - new Date(b.deadline);
    });
    submissions = data.submissions.slice();
    if (currentUser.role === "student") {
      submissions = submissions.filter(function (s) { return s.student_id === currentUser.id; });
    }
    indexProfiles(data.profiles);
  }

  function persistDemoFromState() {
    var data = loadDemoData();
    // Merge current in-memory rows back into the stored demo dataset.
    // Teacher sees everything; a student only sees own submissions,
    // so keep other students' stored submissions untouched.
    data.assignments = assignments.slice();
    if (currentUser.role === "teacher") {
      data.submissions = submissions.slice();
    } else {
      var others = data.submissions.filter(function (s) { return s.student_id !== currentUser.id; });
      data.submissions = others.concat(submissions);
    }
    saveDemoData(data);
  }

  function loadCloudData() {
    var assignmentsQuery = supabaseClient
      .from("assignments")
      .select("*")
      .order("deadline", { ascending: true });

    var submissionsQuery = supabaseClient
      .from("submissions")
      .select("*")
      .order("submitted_at", { ascending: false });
    if (currentUser.role === "student") {
      submissionsQuery = submissionsQuery.eq("student_id", currentUser.id);
    }

    var profilesQuery = supabaseClient
      .from("profiles")
      .select("id, email, full_name, role");

    return Promise.all([assignmentsQuery, submissionsQuery, profilesQuery]).then(function (results) {
      if (results[0].error) throw results[0].error;
      if (results[1].error) throw results[1].error;
      assignments = results[0].data || [];
      submissions = results[1].data || [];
      // Profiles are only used to display student names; do not fail
      // the whole dashboard if that read is unavailable.
      indexProfiles(results[2].error ? [] : results[2].data || []);
    });
  }

  function loadData() {
    setLoading(true, "Loading assignments…");
    var done = function () { setLoading(false); renderAll(); };
    if (mode === "demo") {
      loadDemoIntoState();
      done();
      return Promise.resolve();
    }
    return loadCloudData().then(done).catch(function (err) {
      setLoading(false);
      showToast("Could not load data: " + errorMessage(err), "error");
      renderAll();
    });
  }

  /* ---------------- Rendering ---------------- */

  function mySubmissionFor(assignmentId) {
    for (var i = 0; i < submissions.length; i++) {
      if (submissions[i].assignment_id === assignmentId &&
          submissions[i].student_id === currentUser.id) {
        return submissions[i];
      }
    }
    return null;
  }

  function submissionsFor(assignmentId) {
    return submissions.filter(function (s) { return s.assignment_id === assignmentId; });
  }

  function assignmentById(id) {
    for (var i = 0; i < assignments.length; i++) {
      if (assignments[i].id === id) return assignments[i];
    }
    return null;
  }

  function renderStats() {
    var stats;
    if (currentUser.role === "teacher") {
      var graded = submissions.filter(function (s) { return s.status === "graded"; }).length;
      stats = [
        { value: assignments.length, label: "Assignments" },
        { value: submissions.length, label: "Submissions received" },
        { value: graded, label: "Graded" },
        { value: submissions.length - graded, label: "Waiting for grading" },
      ];
    } else {
      var myGraded = submissions.filter(function (s) { return s.status === "graded"; });
      var avg = myGraded.length
        ? Math.round(myGraded.reduce(function (sum, s) { return sum + Number(s.marks || 0); }, 0) / myGraded.length)
        : "—";
      stats = [
        { value: assignments.length, label: "Assignments" },
        { value: submissions.length, label: "Submitted by me" },
        { value: assignments.length - submissions.length, label: "Still to submit" },
        { value: avg === "—" ? "—" : avg + " / 100", label: "Average marks" },
      ];
    }
    els.statsRow.innerHTML = stats.map(function (s) {
      return '<div class="stat"><div class="stat-value">' + escapeHtml(s.value) +
        '</div><div class="stat-label">' + escapeHtml(s.label) + "</div></div>";
    }).join("");
  }

  function filteredAssignments() {
    var query = els.searchInput.value.trim().toLowerCase();
    var filter = els.filterSelect.value;
    var now = new Date();
    return assignments.filter(function (a) {
      if (query) {
        var haystack = (a.title + " " + a.subject + " " + (a.description || "")).toLowerCase();
        if (haystack.indexOf(query) === -1) return false;
      }
      var past = new Date(a.deadline) < now;
      if (filter === "open" && past) return false;
      if (filter === "past" && !past) return false;
      if (filter === "submitted" || filter === "pending") {
        var has = currentUser.role === "teacher"
          ? submissionsFor(a.id).length > 0
          : !!mySubmissionFor(a.id);
        if (filter === "submitted" && !has) return false;
        if (filter === "pending" && has) return false;
      }
      return true;
    });
  }

  function renderAssignments() {
    var list = filteredAssignments();
    els.assignmentsEmpty.hidden = list.length !== 0;
    els.assignmentsEmptyText.textContent = assignments.length === 0
      ? (currentUser.role === "teacher"
          ? "Create your first assignment using the form above."
          : "Your teacher has not published any assignment yet.")
      : "No assignment matches your search/filter. Try clearing them.";

    var now = new Date();
    els.assignmentsList.innerHTML = list.map(function (a) {
      var deadline = new Date(a.deadline);
      var overdue = deadline < now;
      var soon = !overdue && deadline - now < 48 * 60 * 60 * 1000;
      var html = '<article class="assignment-card">';
      html += '<span class="subject-tag">' + escapeHtml(a.subject) + "</span>";
      html += "<h3>" + escapeHtml(a.title) + "</h3>";
      if (a.description) html += '<p class="desc">' + escapeHtml(a.description) + "</p>";
      html += '<p class="deadline' + (overdue ? " overdue" : soon ? " soon" : "") + '">Deadline: ' +
        escapeHtml(formatDateTime(a.deadline)) + (overdue ? " (passed)" : soon ? " (due soon)" : "") + "</p>";

      if (currentUser.role === "teacher") {
        var subs = submissionsFor(a.id);
        var gradedCount = subs.filter(function (s) { return s.status === "graded"; }).length;
        html += '<div class="my-status"><strong>' + subs.length + "</strong> submission(s) received · <strong>" +
          gradedCount + "</strong> graded</div>";
        html += '<button class="btn btn-danger" type="button" data-delete-assignment="' +
          escapeHtml(a.id) + '">Delete assignment</button>';
      } else {
        var mine = mySubmissionFor(a.id);
        if (mine) {
          html += '<div class="my-status">Your status: <strong>' + escapeHtml(statusLabel(mine.status)) + "</strong>" +
            (mine.status === "graded" && mine.marks != null
              ? ' · Marks: <strong>' + escapeHtml(mine.marks) + " / 100</strong>" : "") +
            "<br>File: " + escapeHtml(mine.file_name) +
            "<br>Submitted: " + escapeHtml(formatDateTime(mine.submitted_at)) +
            (mine.feedback ? "<br>Teacher feedback: " + escapeHtml(mine.feedback) : "") +
            "</div>";
        } else {
          html += '<div class="my-status">You have <strong>not submitted</strong> this assignment yet.</div>';
        }
        html += '<div class="upload-box">' +
          '<label for="file-' + escapeHtml(a.id) + '">' +
            (mine ? "Replace your submission file" : "Upload your submission file") + "</label>" +
          '<input id="file-' + escapeHtml(a.id) + '" type="file" ' +
            'accept=".pdf,.doc,.docx,image/png,image/jpeg,image/webp,image/gif" />' +
          '<p class="file-hint">PDF, DOC, DOCX, or image · maximum 10 MB' +
            (mode === "demo"
              ? " · Demo Mode saves file details only; the file is not uploaded."
              : storageProvider === "s3"
                ? " · stored privately in AWS S3."
                : " · stored privately in Supabase Storage.") +
            (mine ? " Resubmitting replaces your previous file and resets marks/feedback." : "") +
            (overdue ? " Deadline has passed — this will be shown as a late submission." : "") +
          "</p>" +
          '<button class="btn btn-primary" type="button" data-upload="' + escapeHtml(a.id) + '">' +
            (mine ? "Resubmit assignment" : "Submit assignment") + "</button>" +
          "</div>";
      }
      html += "</article>";
      return html;
    }).join("");
  }

  function renderSubmissions() {
    var sorted = submissions.slice().sort(function (a, b) {
      return new Date(b.submitted_at) - new Date(a.submitted_at);
    });
    els.submissionsEmpty.hidden = sorted.length !== 0;
    els.submissionsEmptyText.textContent = currentUser.role === "teacher"
      ? "When students submit files, they will appear here for download and grading."
      : "Upload a file from an assignment card above and it will appear here.";

    els.submissionsList.innerHTML = sorted.map(function (s) {
      var assignment = assignmentById(s.assignment_id);
      var student = profilesById[s.student_id] || {};
      var late = assignment && new Date(s.submitted_at) > new Date(assignment.deadline);
      var html = '<article class="submission-card">';
      html += '<div class="submission-head"><div>';
      html += "<h3>" + escapeHtml(assignment ? assignment.title : "Assignment") + "</h3>";
      html += '<p class="submission-meta">';
      if (currentUser.role === "teacher") {
        html += "Student: <strong>" + escapeHtml(student.full_name || "Unknown student") + "</strong>" +
          (student.email ? " (" + escapeHtml(student.email) + ")" : "") + "<br>";
      }
      html += "File: " + escapeHtml(s.file_name) + " · " + escapeHtml(formatFileSize(s.file_size)) +
        "<br>Submitted: " + escapeHtml(formatDateTime(s.submitted_at)) +
        (late ? ' · <strong style="color:var(--danger)">Late</strong>' : "") +
        (mode === "demo"
          ? "<br>Demo record — file itself is not stored in any cloud."
          : "<br>Storage: " +
            ((s.storage_provider || "supabase") === "s3" ? "AWS S3 (private bucket)" : "Supabase Storage (private bucket)")) +
        "</p></div>";
      html += '<span class="pill pill-' + escapeHtml(s.status) + '">' + escapeHtml(statusLabel(s.status)) + "</span>";
      html += "</div>";

      if (currentUser.role === "teacher") {
        html += '<div class="grade-grid">' +
          '<div><label for="marks-' + escapeHtml(s.id) + '">Marks (0–100)</label>' +
          '<input id="marks-' + escapeHtml(s.id) + '" type="number" min="0" max="100" step="0.5" value="' +
            (s.marks == null ? "" : escapeHtml(s.marks)) + '" placeholder="e.g. 85" /></div>' +
          '<div><label for="status-' + escapeHtml(s.id) + '">Status</label>' +
          '<select id="status-' + escapeHtml(s.id) + '">' +
            '<option value="submitted"' + (s.status === "submitted" ? " selected" : "") + ">Submitted</option>" +
            '<option value="graded"' + (s.status === "graded" ? " selected" : "") + ">Graded</option>" +
            '<option value="needs_resubmission"' + (s.status === "needs_resubmission" ? " selected" : "") + ">Needs resubmission</option>" +
          "</select></div>" +
          '<div><label for="feedback-' + escapeHtml(s.id) + '">Feedback</label>' +
          '<input id="feedback-' + escapeHtml(s.id) + '" type="text" value="' + escapeHtml(s.feedback || "") +
            '" placeholder="Short feedback for the student" /></div>' +
          "</div>";
        html += '<div class="submission-actions">' +
          '<button class="btn btn-secondary btn-small" type="button" data-download="' + escapeHtml(s.id) + '">' +
            (mode === "demo" ? "Download (unavailable in demo)" : "Download submitted file") + "</button>" +
          '<button class="btn btn-primary btn-small" type="button" data-grade="' + escapeHtml(s.id) + '">Save marks / feedback</button>' +
          "</div>";
      } else {
        if (s.status === "graded" && s.marks != null) {
          html += '<p class="marks-big">Marks: ' + escapeHtml(s.marks) + " / 100</p>";
        }
        if (s.feedback) {
          html += '<div class="feedback-box"><strong>Teacher feedback:</strong> ' + escapeHtml(s.feedback) + "</div>";
        }
        html += '<div class="submission-actions">' +
          '<button class="btn btn-ghost btn-small" type="button" data-download="' + escapeHtml(s.id) + '">' +
            (mode === "demo" ? "Download (unavailable in demo)" : "Download my submitted file") + "</button>" +
          "</div>";
      }
      html += "</article>";
      return html;
    }).join("");
  }

  function renderAll() {
    if (!currentUser) return;
    renderStats();
    renderAssignments();
    renderSubmissions();
  }

  /* ---------------- Actions ---------------- */

  function createAssignment(event) {
    event.preventDefault();
    var title = els.aTitle.value.trim();
    var subject = els.aSubject.value.trim();
    var description = els.aDescription.value.trim();
    var deadlineValue = els.aDeadline.value;
    if (!title || !subject || !deadlineValue) {
      setMessage(els.assignmentMessage, "Please fill in title, subject, and deadline.", "error");
      return;
    }
    var deadline = new Date(deadlineValue);
    if (isNaN(deadline.getTime()) || deadline <= new Date()) {
      setMessage(els.assignmentMessage, "Please choose a deadline in the future.", "error");
      return;
    }
    setMessage(els.assignmentMessage, "");
    els.createAssignmentBtn.disabled = true;

    function finish() {
      els.createAssignmentBtn.disabled = false;
      els.assignmentForm.reset();
      var d = new Date();
      d.setDate(d.getDate() + 7);
      d.setHours(23, 59, 0, 0);
      els.aDeadline.value = toLocalInputValue(d);
      setMessage(els.assignmentMessage, "Assignment published successfully.", "success");
      showToast("Assignment published.", "success");
    }

    if (mode === "demo") {
      assignments.push({
        id: "demo-a-" + Date.now(),
        title: title, subject: subject, description: description,
        deadline: deadline.toISOString(),
        created_by: currentUser.id,
        created_at: new Date().toISOString(),
      });
      assignments.sort(function (a, b) { return new Date(a.deadline) - new Date(b.deadline); });
      persistDemoFromState();
      renderAll();
      finish();
      return;
    }

    setLoading(true, "Publishing assignment to the cloud…");
    supabaseClient
      .from("assignments")
      .insert({
        title: title, subject: subject, description: description,
        deadline: deadline.toISOString(), created_by: currentUser.id,
      })
      .select()
      .single()
      .then(function (result) {
        if (result.error) throw result.error;
        return loadCloudData();
      })
      .then(function () { setLoading(false); renderAll(); finish(); })
      .catch(function (err) {
        setLoading(false);
        els.createAssignmentBtn.disabled = false;
        setMessage(els.assignmentMessage, "Could not publish: " + errorMessage(err), "error");
      });
  }

  function confirmDeleteAssignment(assignment, submissionCount) {
    return new Promise(function (resolve) {
      els.confirmText.textContent =
        "Delete assignment \"" + assignment.title + "\"? " +
        "This will remove it for ALL students, delete " + submissionCount +
        " submission record(s), marks, feedback, and the submitted files from cloud storage. " +
        "This cannot be undone.";
      els.confirmModal.hidden = false;
      function cleanup(result) {
        els.confirmModal.hidden = true;
        els.confirmCancelBtn.removeEventListener("click", onCancel);
        els.confirmDeleteBtn.removeEventListener("click", onDelete);
        resolve(result);
      }
      function onCancel() { cleanup(false); }
      function onDelete() { cleanup(true); }
      els.confirmCancelBtn.addEventListener("click", onCancel);
      els.confirmDeleteBtn.addEventListener("click", onDelete);
    });
  }

  function deleteAssignment(assignmentId, button) {
    if (!currentUser || currentUser.role !== "teacher") return;
    var assignment = assignmentById(assignmentId);
    if (!assignment) return;
    var subs = submissionsFor(assignmentId);
    confirmDeleteAssignment(assignment, subs.length).then(function (confirmed) {
      if (!confirmed) return;
      performDeleteAssignment(assignmentId, button, subs);
    });
  }

  function performDeleteAssignment(assignmentId, button, subs) {
    if (button) button.disabled = true;

    if (mode === "demo") {
      assignments = assignments.filter(function (a) { return a.id !== assignmentId; });
      submissions = submissions.filter(function (x) { return x.assignment_id !== assignmentId; });
      persistDemoFromState();
      renderAll();
      showToast("Assignment deleted for all students.", "success");
      return;
    }

    setLoading(true, "Deleting assignment and student files…");
    // Delete stored files first (best effort per file), then delete the
    // assignment row; submissions rows cascade-delete in PostgreSQL, so
    // the assignment disappears from every student dashboard.
    var fileDeletions = subs.map(function (sub) {
      return deleteStoredFile(
        sub.storage_provider || "supabase", sub.file_path, sub.id, assignmentId
      ).catch(function () { return null; });
    });
    Promise.all(fileDeletions)
      .then(function () {
        return supabaseClient.from("assignments").delete().eq("id", assignmentId).select();
      })
      .then(function (result) {
        if (result.error) throw result.error;
        if (!result.data || result.data.length === 0) {
          throw new Error("Assignment was not deleted. Please refresh and try again.");
        }
        return loadCloudData();
      })
      .then(function () {
        setLoading(false);
        renderAll();
        showToast("Assignment deleted for all students.", "success");
      })
      .catch(function (err) {
        setLoading(false);
        if (button) button.disabled = false;
        showToast("Could not delete assignment: " + errorMessage(err), "error");
      });
  }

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

  function contentTypeForFile(file) {
    var ext = (file.name.split(".").pop() || "").toLowerCase();
    return MIME_BY_EXTENSION[ext] || file.type || "application/octet-stream";
  }

  function apiUnavailableError() {
    return new Error(
      "The S3 presign API (" + presignApiPath + ") is not available here. " +
      "AWS S3 mode needs the app deployed on Vercel (so api/presign.js can run), " +
      "or set STORAGE_PROVIDER to \"supabase\" in config.js to use Supabase Storage instead."
    );
  }

  function callPresignApi(payload) {
    if (window.location.protocol === "file:") {
      return Promise.reject(apiUnavailableError());
    }
    return supabaseClient.auth.getSession().then(function (sessionResult) {
      var session = sessionResult.data && sessionResult.data.session;
      if (!session || !session.access_token) {
        throw new Error("Your session has expired. Please sign in again.");
      }
      return fetch(presignApiPath, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + session.access_token,
        },
        body: JSON.stringify(payload),
      });
    }).then(function (response) {
      return response.text().then(function (text) {
        var data = null;
        try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
        if (!response.ok) {
          if (response.status === 404 || !data) throw apiUnavailableError();
          throw new Error(data.error || "Storage request failed (" + response.status + ").");
        }
        if (!data) throw apiUnavailableError();
        return data;
      });
    }).catch(function (err) {
      // fetch() itself rejects when there is no server function at all
      // (for example GitHub Pages or a plain static file server).
      if (err && err.name === "TypeError") throw apiUnavailableError();
      throw err;
    });
  }

  function deleteStoredFile(provider, filePath, submissionId, assignmentId) {
    if (!filePath) return Promise.resolve();
    if (provider === "s3") {
      var payload = { action: "delete", key: filePath };
      if (submissionId) payload.submissionId = submissionId;
      else payload.assignmentId = assignmentId;
      return callPresignApi(payload);
    }
    return supabaseClient.storage.from(BUCKET).remove([filePath]).then(function (result) {
      if (result.error) throw result.error;
      return result;
    });
  }

  function saveSubmissionMetadata(assignmentId, file, filePath, provider) {
    return supabaseClient
      .from("submissions")
      .upsert(
        {
          assignment_id: assignmentId,
          student_id: currentUser.id,
          file_name: file.name,
          file_path: filePath,
          storage_provider: provider,
          file_size: file.size,
          file_type: contentTypeForFile(file),
          status: "submitted",
          marks: null,
          feedback: "",
          submitted_at: new Date().toISOString(),
        },
        { onConflict: "assignment_id,student_id" }
      )
      .select()
      .single()
      .then(function (result) {
        if (result.error) throw result.error;
        return result.data;
      });
  }

  function uploadSubmission(assignmentId, button) {
    var input = $("file-" + assignmentId);
    var file = input && input.files && input.files[0];
    var problem = validateFile(file);
    if (problem) {
      showToast(problem, "error");
      if (input) input.focus();
      return;
    }
    var existing = mySubmissionFor(assignmentId);
    button.disabled = true;
    button.textContent = "Uploading…";

    function resetButton() {
      button.disabled = false;
      button.textContent = existing ? "Resubmit assignment" : "Submit assignment";
    }

    if (mode === "demo") {
      var record = {
        id: existing ? existing.id : "demo-s-" + Date.now(),
        assignment_id: assignmentId,
        student_id: currentUser.id,
        file_name: file.name,
        file_path: "demo-local/" + sanitizeFileName(file.name),
        file_size: file.size,
        file_type: file.type || "",
        status: "submitted",
        marks: null,
        feedback: "",
        submitted_at: new Date().toISOString(),
      };
      submissions = submissions.filter(function (s) { return s.id !== record.id; });
      submissions.push(record);
      persistDemoFromState();
      renderAll();
      showToast("Demo submission saved locally (file details only — not uploaded to any cloud).", "success");
      return;
    }

    var oldPath = existing ? existing.file_path : null;
    var oldProvider = existing ? (existing.storage_provider || "supabase") : null;
    var newPath = null;
    var uploadPromise;

    if (storageProvider === "s3") {
      setLoading(true, "Requesting a secure AWS S3 upload link…");
      uploadPromise = callPresignApi({
        action: "upload",
        assignmentId: assignmentId,
        fileName: file.name,
        contentType: contentTypeForFile(file),
        fileSize: file.size,
      }).then(function (presigned) {
        newPath = presigned.key;
        setLoading(true, "Uploading file directly to private AWS S3 bucket…");
        return fetch(presigned.uploadUrl, {
          method: "PUT",
          headers: { "Content-Type": presigned.contentType || contentTypeForFile(file) },
          body: file,
        }).then(function (response) {
          if (!response.ok) {
            throw new Error(
              "AWS S3 rejected the upload (" + response.status + "). " +
              "Check the bucket CORS rules, region, and IAM policy in README-AWS-S3.md."
            );
          }
          return presigned;
        }).catch(function (err) {
          if (err && err.name === "TypeError") {
            throw new Error(
              "Could not reach AWS S3 from the browser. This is usually bucket CORS: " +
              "add this website's exact origin to the S3 bucket CORS rules (see README-AWS-S3.md)."
            );
          }
          throw err;
        });
      });
    } else {
      newPath = currentUser.id + "/" + assignmentId + "/" + Date.now() + "-" + sanitizeFileName(file.name);
      setLoading(true, "Uploading file to Supabase Storage…");
      uploadPromise = supabaseClient.storage
        .from(BUCKET)
        .upload(newPath, file, { upsert: false, contentType: contentTypeForFile(file) })
        .then(function (uploadResult) {
          if (uploadResult.error) throw uploadResult.error;
          return uploadResult;
        });
    }

    uploadPromise
      .then(function () {
        return saveSubmissionMetadata(assignmentId, file, newPath, storageProvider)
          .catch(function (metadataError) {
            // Metadata save failed: remove the just-uploaded file so
            // storage does not keep an orphaned object.
            return deleteStoredFile(storageProvider, newPath, null, assignmentId)
              .catch(function () { return null; })
              .then(function () { throw metadataError; });
          });
      })
      .then(function (saved) {
        if (oldPath && oldPath !== newPath) {
          // Best-effort cleanup of the replaced file, whichever
          // provider it was stored with before.
          return deleteStoredFile(oldProvider, oldPath, saved.id, assignmentId)
            .catch(function () { return null; });
        }
        return null;
      })
      .then(function () { return loadCloudData(); })
      .then(function () {
        setLoading(false);
        renderAll();
        showToast(
          existing
            ? "Resubmitted successfully. Previous file replaced."
            : "Submitted successfully to " + (storageProvider === "s3" ? "AWS S3." : "the cloud."),
          "success"
        );
      })
      .catch(function (err) {
        setLoading(false);
        resetButton();
        showToast("Upload failed: " + errorMessage(err), "error");
      });
  }

  function downloadSubmission(submissionId) {
    var sub = null;
    submissions.forEach(function (s) { if (s.id === submissionId) sub = s; });
    if (!sub) return;
    if (mode === "demo") {
      showToast("Demo Mode: this file was never uploaded, so there is nothing to download. Connect Supabase for real cloud downloads.", "error");
      return;
    }
    // Open the tab first so popup blockers do not stop the download.
    var win = window.open("", "_blank");
    setLoading(true, "Creating a secure download link…");

    var provider = sub.storage_provider || "supabase";
    var linkPromise = provider === "s3"
      ? callPresignApi({ action: "download", submissionId: sub.id })
          .then(function (presigned) { return presigned.downloadUrl; })
      : supabaseClient.storage
          .from(BUCKET)
          .createSignedUrl(sub.file_path, 120, { download: sub.file_name })
          .then(function (result) {
            if (result.error) throw result.error;
            return result.data.signedUrl;
          });

    linkPromise
      .then(function (signedUrl) {
        setLoading(false);
        if (win) {
          win.opener = null;
          win.location.href = signedUrl;
        } else {
          window.location.href = signedUrl;
        }
      })
      .catch(function (err) {
        setLoading(false);
        if (win) win.close();
        showToast("Download failed: " + errorMessage(err), "error");
      });
  }

  function gradeSubmission(submissionId, button) {
    var marksInput = $("marks-" + submissionId);
    var statusInput = $("status-" + submissionId);
    var feedbackInput = $("feedback-" + submissionId);
    var marksRaw = marksInput.value.trim();
    var status = statusInput.value;
    var feedback = feedbackInput.value.trim();
    var marks = marksRaw === "" ? null : Number(marksRaw);

    if (marks !== null && (isNaN(marks) || marks < 0 || marks > 100)) {
      showToast("Marks must be a number between 0 and 100.", "error");
      marksInput.focus();
      return;
    }
    if (status === "graded" && marks === null) {
      showToast("Please enter marks before marking this submission as graded.", "error");
      marksInput.focus();
      return;
    }
    if (marks !== null && status === "submitted") status = "graded";

    button.disabled = true;

    if (mode === "demo") {
      submissions.forEach(function (s) {
        if (s.id === submissionId) {
          s.marks = marks;
          s.status = status;
          s.feedback = feedback;
        }
      });
      persistDemoFromState();
      renderAll();
      showToast("Marks and feedback saved (demo data).", "success");
      return;
    }

    setLoading(true, "Saving marks to the cloud database…");
    supabaseClient
      .from("submissions")
      .update({ marks: marks, status: status, feedback: feedback })
      .eq("id", submissionId)
      .select()
      .single()
      .then(function (result) {
        if (result.error) throw result.error;
        return loadCloudData();
      })
      .then(function () {
        setLoading(false);
        renderAll();
        showToast("Marks and feedback saved.", "success");
      })
      .catch(function (err) {
        setLoading(false);
        button.disabled = false;
        showToast("Could not save: " + errorMessage(err), "error");
      });
  }

  /* ---------------- Authentication ---------------- */

  function setAuthMode(next) {
    authMode = next;
    var signup = next === "signup";
    els.tabSignIn.classList.toggle("tab-active", !signup);
    els.tabSignUp.classList.toggle("tab-active", signup);
    els.tabSignIn.setAttribute("aria-selected", String(!signup));
    els.tabSignUp.setAttribute("aria-selected", String(signup));
    els.nameField.hidden = !signup;
    els.roleField.hidden = !signup;
    els.authSubmitBtn.textContent = signup ? "Create account" : "Sign in";
    els.password.setAttribute("autocomplete", signup ? "new-password" : "current-password");
    setMessage(els.authMessage, "");
  }

  function ensureProfile(user) {
    return supabaseClient
      .from("profiles")
      .select("id, email, full_name, role")
      .eq("id", user.id)
      .maybeSingle()
      .then(function (result) {
        if (result.error) throw result.error;
        if (result.data) return result.data;
        var meta = user.user_metadata || {};
        var profile = {
          id: user.id,
          email: user.email,
          full_name: meta.full_name || (user.email || "User").split("@")[0],
          role: "student",
        };
        return supabaseClient
          .from("profiles")
          .insert(profile)
          .select("id, email, full_name, role")
          .single()
          .then(function (insertResult) {
            if (insertResult.error) {
              // The database trigger may have created it first; re-read.
              return supabaseClient
                .from("profiles")
                .select("id, email, full_name, role")
                .eq("id", user.id)
                .single()
                .then(function (retry) {
                  if (retry.error) throw insertResult.error;
                  return retry.data;
                });
            }
            return insertResult.data;
          });
      });
  }

  function enterCloudApp(user) {
    if (enteringApp) return Promise.resolve();
    if (currentUser && currentUser.id === user.id && !els.appView.hidden) return Promise.resolve();
    enteringApp = true;
    setLoading(true, "Loading your profile…");
    return ensureProfile(user)
      .then(function (profile) {
        currentUser = {
          id: profile.id,
          email: profile.email || user.email,
          full_name: profile.full_name || user.email,
          role: profile.role === "teacher" ? "teacher" : "student",
        };
        showAppView();
        return loadCloudData();
      })
      .then(function () {
        setLoading(false);
        renderAll();
      })
      .catch(function (err) {
        setLoading(false);
        showToast("Could not load your profile: " + errorMessage(err) +
          " Make sure supabase-setup.sql was run in the SQL Editor.", "error");
      })
      .then(function () { enteringApp = false; });
  }

  function handleAuthSubmit(event) {
    event.preventDefault();
    var email = els.email.value.trim();
    var password = els.password.value;
    if (!email || email.indexOf("@") === -1) {
      setMessage(els.authMessage, "Please enter a valid email address.", "error");
      return;
    }
    if (!password || password.length < 6) {
      setMessage(els.authMessage, "Password must be at least 6 characters.", "error");
      return;
    }
    els.authSubmitBtn.disabled = true;
    setMessage(els.authMessage, "");

    function done() { els.authSubmitBtn.disabled = false; }

    if (authMode === "signup") {
      var fullName = els.fullName.value.trim();
      if (!fullName) {
        done();
        setMessage(els.authMessage, "Please enter your full name.", "error");
        return;
      }
      setLoading(true, "Creating your cloud account…");
      supabaseClient.auth
        .signUp({
          email: email,
          password: password,
          options: { data: { full_name: fullName, role: "student" } },
        })
        .then(function (result) {
          setLoading(false);
          done();
          if (result.error) throw result.error;
          if (result.data.session && result.data.user) {
            showToast("Account created. Welcome!", "success");
            return enterCloudApp(result.data.user);
          }
          setMessage(
            els.authMessage,
            "Account created, but email confirmation is ON in Supabase. Either confirm from your inbox, " +
              "or turn off \"Confirm email\" in Supabase (Authentication -> Sign In / Providers -> Email) and sign in.",
            "success"
          );
          setAuthMode("signin");
          return null;
        })
        .catch(function (err) {
          setLoading(false);
          done();
          setMessage(els.authMessage, errorMessage(err), "error");
        });
    } else {
      setLoading(true, "Signing in…");
      supabaseClient.auth
        .signInWithPassword({ email: email, password: password })
        .then(function (result) {
          setLoading(false);
          done();
          if (result.error) throw result.error;
          return enterCloudApp(result.data.user);
        })
        .catch(function (err) {
          setLoading(false);
          done();
          setMessage(els.authMessage, errorMessage(err), "error");
        });
    }
  }

  function enterDemo(user) {
    currentUser = { id: user.id, email: user.email, full_name: user.full_name, role: user.role };
    showAppView();
    loadDemoIntoState();
    renderAll();
    showToast("Welcome to Demo Mode as " + user.full_name + ". Data is stored only in this browser.", "success");
  }

  function signOut() {
    if (mode === "demo") {
      showAuthView();
      showToast("Signed out of demo.", "success");
      return;
    }
    setLoading(true, "Signing out…");
    supabaseClient.auth.signOut().then(function () {
      setLoading(false);
      showAuthView();
    }).catch(function (err) {
      setLoading(false);
      showToast("Sign out failed: " + errorMessage(err), "error");
    });
  }

  /* ---------------- Wiring ---------------- */

  function bindEvents() {
    els.demoTeacherBtn.addEventListener("click", function () { enterDemo(DEMO_TEACHER); });
    els.demoStudentBtn.addEventListener("click", function () { enterDemo(DEMO_STUDENT); });
    els.resetDemoBtn.addEventListener("click", function () {
      try { localStorage.removeItem(DEMO_STORAGE_KEY); } catch (e) { /* ignore */ }
      seedDemoData();
      showToast("Demo data reset to the original sample assignments.", "success");
    });
    els.tabSignIn.addEventListener("click", function () { setAuthMode("signin"); });
    els.tabSignUp.addEventListener("click", function () { setAuthMode("signup"); });
    els.authForm.addEventListener("submit", handleAuthSubmit);
    els.signOutBtn.addEventListener("click", signOut);
    els.refreshBtn.addEventListener("click", loadData);
    els.assignmentForm.addEventListener("submit", createAssignment);
    els.searchInput.addEventListener("input", renderAssignments);
    els.filterSelect.addEventListener("change", renderAssignments);

    els.assignmentsList.addEventListener("click", function (event) {
      var deleteBtn = event.target.closest("[data-delete-assignment]");
      if (deleteBtn) {
        deleteAssignment(deleteBtn.getAttribute("data-delete-assignment"), deleteBtn);
        return;
      }
      var btn = event.target.closest("[data-upload]");
      if (btn) uploadSubmission(btn.getAttribute("data-upload"), btn);
    });
    els.submissionsList.addEventListener("click", function (event) {
      var downloadBtn = event.target.closest("[data-download]");
      if (downloadBtn) {
        downloadSubmission(downloadBtn.getAttribute("data-download"));
        return;
      }
      var gradeBtn = event.target.closest("[data-grade]");
      if (gradeBtn) gradeSubmission(gradeBtn.getAttribute("data-grade"), gradeBtn);
    });
  }

  function init() {
    renderMode();
    bindEvents();
    setAuthMode("signin");
    showAuthView();

    if (mode !== "cloud") return;

    supabaseClient = window.supabase.createClient(
      config.SUPABASE_URL.trim(),
      config.SUPABASE_ANON_KEY.trim()
    );

    supabaseClient.auth.onAuthStateChange(function (event, session) {
      if (event === "SIGNED_OUT") {
        showAuthView();
      } else if (session && session.user) {
        enterCloudApp(session.user);
      }
    });

    supabaseClient.auth.getSession().then(function (result) {
      if (result.data && result.data.session && result.data.session.user) {
        enterCloudApp(result.data.session.user);
      }
    }).catch(function (err) {
      showToast("Could not check your session: " + errorMessage(err), "error");
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
