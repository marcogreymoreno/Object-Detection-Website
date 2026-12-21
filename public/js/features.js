(async function () {
  const $ = (s) => document.querySelector(s);
  const esc = (t) => String(t ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const toast = (m, bad) => { const t = $("#toast"); t.textContent = m; t.className = (bad ? "bad " : "") + "show"; setTimeout(() => (t.className = ""), 4500); };
  const LABEL = { electricfan: "Electric Fan", lightswitch: "Light Switch", wristwatch: "Wristwatch" };
  let sb, me = null, models = {}, lastRows = [], lastCam = null, batchName = null;

  try {
    const cfg = await (await fetch("/api/config")).json();
    if (!cfg.url || !cfg.anonKey) throw new Error("missing config");
    sb = supabase.createClient(cfg.url, cfg.anonKey);
  } catch (e) { $("#authMsg").textContent = "Database configuration is missing. Check the Supabase environment variables."; return; }

  /* ---------- auth + roles ---------- */
  function showApp(on) {
    $("#authView").hidden = on; $("#appView").hidden = !on;
    if (!on) return;
    $("#who").textContent = me.email + " (" + me.role + ")";
    document.querySelectorAll(".admin-only").forEach((e) => (e.hidden = me.role !== "admin"));
    go(location.hash.slice(1) || "dashboard");
  }
  async function loadProfile() {
    const { data: { session } } = await sb.auth.getSession();
    if (!session) return showApp(false);
    const { data, error } = await sb.from("profiles").select("*").eq("id", session.user.id).single();
    if (error || !data || !data.is_active) {
      await sb.auth.signOut();
      $("#authMsg").textContent = data && !data.is_active ? "This account is deactivated. Contact an administrator." : "Could not load your profile. Run the SQL schema first.";
      return showApp(false);
    }
    me = data;
    const { data: m } = await sb.from("model_metrics").select("*").order("model_id");
    models = Object.fromEntries((m || []).map((x) => [x.model_id, x]));
    showApp(true);
  }
  $("#loginBtn").onclick = async () => {
    const { error } = await sb.auth.signInWithPassword({ email: $("#email").value.trim(), password: $("#password").value });
    if (error) return ($("#authMsg").textContent = error.message);
    $("#authMsg").textContent = ""; loadProfile();
  };
  $("#registerBtn").onclick = async () => {
    const email = $("#email").value.trim(), password = $("#password").value;
    if (!/^\S+@\S+\.\S+$/.test(email)) return ($("#authMsg").textContent = "Enter a valid email address.");
    if (password.length < 6) return ($("#authMsg").textContent = "Password must be at least 6 characters.");
    const { data, error } = await sb.auth.signUp({ email, password, options: { data: { full_name: $("#fullName").value.trim() } } });
    if (error) return ($("#authMsg").textContent = error.message);
    if (!data.session) $("#authMsg").textContent = "Account created. Confirm your email if required, then log in.";
    else loadProfile();
  };
  $("#logoutBtn").onclick = async () => { await sb.auth.signOut(); me = null; showApp(false); };

  /* ---------- router ---------- */
  const loaders = { dashboard: loadDashboard, history: loadHistory, feedback: loadFeedback, models: loadModelInfo, perf: loadPerf, admin: loadUsers };
  function go(name) {
    if (name === "admin" && me.role !== "admin") { toast("Administrator access required.", true); name = "dashboard"; }
    if (!$("#v-" + name)) name = "dashboard";
    document.querySelectorAll(".view").forEach((v) => (v.hidden = v.id !== "v-" + name));
    if (loaders[name]) loaders[name]();
  }
  window.addEventListener("hashchange", () => me && go(location.hash.slice(1)));

  /* ---------- annotate / download ---------- */
  function annotate(src, dets, label, maxW) {
    const w = src.videoWidth || src.naturalWidth, h = src.videoHeight || src.naturalHeight;
    const s = maxW ? Math.min(1, maxW / w) : 1;
    const c = document.createElement("canvas"); c.width = Math.round(w * s); c.height = Math.round(h * s);
    const x = c.getContext("2d"); x.drawImage(src, 0, 0, c.width, c.height);
    x.lineWidth = Math.max(2, c.width / 200); const fs = Math.max(12, c.width / 35); x.font = "bold " + fs + "px Arial";
    dets.forEach((d) => {
      const bx = d.x1 * s, by = d.y1 * s, bw = (d.x2 - d.x1) * s, bh = (d.y2 - d.y1) * s;
      x.strokeStyle = "#00ff00"; x.strokeRect(bx, by, bw, bh);
      const t = label + " " + (d.confidence * 100).toFixed(1) + "%", tw = x.measureText(t).width + 8, th = fs + 6;
      x.fillStyle = "#00ff00"; x.fillRect(bx, Math.max(0, by - th), tw, th);
      x.fillStyle = "#000"; x.fillText(t, bx + 4, Math.max(fs, by - 5));
    });
    return c;
  }
  const download = (href, name) => { const a = document.createElement("a"); a.href = href; a.download = name; a.click(); };

  /* ---------- save detections ---------- */
  async function persist(d) {
    const dets = d.detections;
    const row = {
      model_id: d.modelName, source: d.isCamera ? "camera" : "upload",
      image_name: d.isCamera ? "camera frame" : (batchName || ($("#imageInput").files[0] || {}).name || "image"),
      object_count: dets.length, threshold: d.threshold, inference_ms: Math.round(d.inferenceTime * 10) / 10,
      avg_confidence: dets.length ? dets.reduce((a, b) => a + b.confidence, 0) / dets.length : null,
      boxes: dets.map((b) => ({ x1: Math.round(b.x1), y1: Math.round(b.y1), x2: Math.round(b.x2), y2: Math.round(b.y2), confidence: +b.confidence.toFixed(4) })),
      thumbnail: annotate(d.source, dets, d.label, 480).toDataURL("image/jpeg", 0.6),
    };
    const { data, error } = await sb.from("detections").insert(row).select("id").single();
    if (error) { toast("Result shown but NOT saved: " + error.message, true); return null; }
    return { id: data.id, row };
  }
  window.addEventListener("detection-done", async (e) => {
    const d = e.detail;
    if (d.isCamera) { lastCam = d; return; }
    const saved = await persist(d);
    const card = document.createElement("div"); card.className = "rescard";
    const name = batchName || ($("#imageInput").files[0] || {}).name || "image";
    const img = new Image(); img.src = annotate(d.source, d.detections, d.label, 320).toDataURL("image/jpeg", 0.7);
    card.append(img);
    const info = document.createElement("div");
    info.innerHTML = "<strong>" + esc(name) + "</strong><br>" + esc(d.label) + ": " + d.detections.length + " object(s)" + (d.detections.length ? "" : " — no object detected at " + Math.round(d.threshold * 100) + "%") + "<br>" + d.inferenceTime.toFixed(1) + " ms" + (saved ? "" : " (not saved)");
    const dl = document.createElement("button"); dl.textContent = "Download"; dl.onclick = () => download(annotate(d.source, d.detections, d.label).toDataURL("image/png"), "detected_" + name.replace(/\.\w+$/, "") + ".png");
    info.append(dl);
    if (saved) { const fb = document.createElement("button"); fb.className = "alt"; fb.textContent = "Report incorrect detection"; fb.onclick = () => feedbackForm(saved.id, name); info.append(fb); }
    card.append(info); $("#batchResults").prepend(card);
  });
  $("#saveFrameBtn").onclick = async () => {
    if (!lastCam) return toast("Start the camera and wait for a detection first.", true);
    const s = await persist(lastCam); if (s) toast("Camera frame saved to history.");
  };

  /* ---------- upload validation + batch ---------- */
  $("#imageInput").addEventListener("change", () => {
    const bad = [...$("#imageInput").files].find((f) => !/^image\/(jpeg|png|webp)$/.test(f.type) || f.size > 10 * 1024 * 1024);
    if (bad) { toast(bad.name + ": only JPEG/PNG/WebP files up to 10 MB are allowed.", true); $("#imageInput").value = ""; }
  }, true);
  $("#detectButton").addEventListener("click", async (ev) => {
    const files = [...$("#imageInput").files]; if (files.length < 2) return;
    ev.stopImmediatePropagation(); $("#detectButton").disabled = true; $("#batchResults").innerHTML = "";
    for (const f of files) {
      const img = new Image(); const url = URL.createObjectURL(f); img.src = url;
      try { await img.decode(); batchName = f.name; await window.runDetection(img, false); } catch (err) { toast(f.name + ": could not be processed.", true); }
      URL.revokeObjectURL(url);
    }
    batchName = null; $("#detectButton").disabled = false; $("#statusMessage").textContent = files.length + " images processed.";
  }, true);

  /* ---------- feedback ---------- */
  function feedbackForm(detId, name) {
    openModal("<h3>Report incorrect detection</h3><p class='muted'>" + esc(name) + "</p><select id='fbType'><option value='wrong_label'>Wrong label</option><option value='false_detection'>False detection</option><option value='missed_object'>Missed object</option><option value='other'>Other</option></select><textarea id='fbText' placeholder='What was wrong?'></textarea><button id='fbSend'>Submit</button>");
    $("#fbSend").onclick = async () => {
      const { error } = await sb.from("feedback").insert({ detection_id: detId, issue_type: $("#fbType").value, comment: $("#fbText").value.trim() });
      if (error) return toast(error.message, true); toast("Feedback saved."); $("#modal").hidden = true;
    };
  }
  async function loadFeedback() {
    const { data, error } = await sb.from("feedback").select("id,issue_type,comment,created_at,detection_id,detections(model_id,image_name,created_at)").order("created_at", { ascending: false });
    if (error) return toast(error.message, true);
    $("#fbTable").innerHTML = "<tr><th>When</th><th>Issue</th><th>Comment</th><th>Model</th><th>Image</th><th>Detection ID</th></tr>" + (data || []).map((f) => "<tr><td>" + new Date(f.created_at).toLocaleString() + "</td><td>" + esc(f.issue_type) + "</td><td>" + esc(f.comment) + "</td><td>" + esc(LABEL[f.detections?.model_id]) + "</td><td>" + esc(f.detections?.image_name) + "</td><td>" + esc(f.detection_id.slice(0, 8)) + "</td></tr>").join("");
  }

  /* ---------- history, filters, CSV ---------- */
  async function loadHistory() {
    let q = sb.from("detections").select("id,model_id,source,image_name,object_count,avg_confidence,threshold,inference_ms,created_at,user_id").order("created_at", { ascending: false }).limit(500);
    const m = $("#fModel").value, f = $("#fFrom").value, t = $("#fTo").value, s = $("#fText").value.trim().replace(/[%,]/g, "");
    if (m) q = q.eq("model_id", m); if (f) q = q.gte("created_at", new Date(f + "T00:00:00").toISOString());
    if (t) q = q.lte("created_at", new Date(t + "T23:59:59").toISOString());
    if (s) q = q.ilike("image_name", "%" + s + "%"); if ($("#fZero").checked) q = q.eq("object_count", 0);
    const { data, error } = await q; if (error) return toast(error.message, true);
    lastRows = data || [];
    $("#histTable").innerHTML = "<tr><th>Date / time</th><th>Model</th><th>Source</th><th>Image</th><th>Objects</th><th>Avg conf.</th><th>Threshold</th><th>ms</th></tr>" +
      (lastRows.length ? lastRows.map((r) => "<tr data-id='" + r.id + "'><td>" + new Date(r.created_at).toLocaleString() + "</td><td>" + esc(LABEL[r.model_id]) + "</td><td>" + r.source + "</td><td>" + esc(r.image_name) + "</td><td>" + r.object_count + "</td><td>" + (r.avg_confidence ? (r.avg_confidence * 100).toFixed(1) + "%" : "-") + "</td><td>" + Math.round(r.threshold * 100) + "%</td><td>" + r.inference_ms + "</td></tr>").join("") : "<tr><td colspan='8'>No records match.</td></tr>");
  }
  $("#fApply").onclick = loadHistory;
  $("#histTable").onclick = async (e) => {
    const tr = e.target.closest("tr[data-id]"); if (!tr) return;
    const { data, error } = await sb.from("detections").select("*").eq("id", tr.dataset.id).single(); if (error) return toast(error.message, true);
    openModal("<h3>" + esc(LABEL[data.model_id]) + " — " + new Date(data.created_at).toLocaleString() + "</h3><img src='" + data.thumbnail + "' style='max-width:100%'><p>" + data.object_count + " object(s) at " + Math.round(data.threshold * 100) + "% threshold, " + data.inference_ms + " ms</p><pre>" + esc(JSON.stringify(data.boxes, null, 1)) + "</pre><button id='dlH'>Download image</button> <button id='fbH' class='alt'>Report incorrect detection</button>");
    $("#dlH").onclick = () => download(data.thumbnail, "history_" + data.id.slice(0, 8) + ".jpg");
    $("#fbH").onclick = () => feedbackForm(data.id, data.image_name);
  };
  $("#csvBtn").onclick = () => {
    if (!lastRows.length) return toast("Nothing to export. Apply a filter that returns records.", true);
    const cols = ["created_at", "model_id", "source", "image_name", "object_count", "avg_confidence", "threshold", "inference_ms"];
    const csv = [cols.join(",")].concat(lastRows.map((r) => cols.map((c) => '"' + String(r[c] ?? "").replace(/"/g, '""') + '"').join(","))).join("\n");
    download(URL.createObjectURL(new Blob([csv], { type: "text/csv" })), "detection_report.csv");
  };

  /* ---------- dashboard + analytics ---------- */
  async function loadDashboard() {
    $("#modelCards").innerHTML = Object.values(models).map((m) => "<div class='card'><h3>" + esc(m.title) + "</h3><p>Class " + m.class_id + ": " + esc(m.class_name) + "</p><p>Test mAP50 " + m.map50 + "</p></div>").join("");
    const days = +$("#period").value;
    let q = sb.from("detections").select("model_id,object_count,inference_ms,created_at").limit(5000);
    if (days) q = q.gte("created_at", new Date(Date.now() - days * 864e5).toISOString());
    const { data, error } = await q; if (error) return toast(error.message, true);
    const rows = data || [], by = {};
    rows.forEach((r) => { const b = (by[r.model_id] ||= { runs: 0, objs: 0, ms: 0 }); b.runs++; b.objs += r.object_count; b.ms += +r.inference_ms || 0; });
    const tot = rows.reduce((a, r) => a + r.object_count, 0), ms = rows.reduce((a, r) => a + (+r.inference_ms || 0), 0);
    $("#stats").innerHTML = [["Detection runs", rows.length], ["Objects counted", tot], ["Avg inference (ms)", rows.length ? (ms / rows.length).toFixed(1) : "-"], ["Scope", me.role === "admin" ? "All users" : "Your records"]].map(([k, v]) => "<div class='card'><small>" + k + "</small><h3>" + v + "</h3></div>").join("");
    const max = Math.max(1, ...Object.values(by).map((b) => b.runs));
    $("#bars").innerHTML = "<h3>Runs per model</h3>" + Object.keys(LABEL).map((k) => { const b = by[k] || { runs: 0, objs: 0, ms: 0 }; return "<div class='bar'><span>" + LABEL[k] + "</span><div style='width:" + (b.runs / max * 100) + "%'></div><b>" + b.runs + " runs, " + b.objs + " objects, avg " + (b.runs ? (b.ms / b.runs).toFixed(1) : "-") + " ms</b></div>"; }).join("");
  }
  $("#period").onchange = loadDashboard;

  /* ---------- model information + performance ---------- */
  function loadModelInfo() {
    $("#modelInfo").innerHTML = Object.values(models).map((m) => "<div class='card'><h3>" + esc(m.title) + "</h3><p><b>Class ID " + m.class_id + ":</b> " + esc(m.class_name) + "</p><p><b>Dataset:</b> " + esc(m.dataset) + "</p><p><b>Images (train/val/test):</b> " + m.train_images + " / " + m.val_images + " / " + m.test_images + "</p><p><b>Limitations:</b> " + esc(m.limitations) + "</p><p class='muted'>ONNX SHA-256: " + esc(m.sha256) + "</p></div>").join("");
  }
  function loadPerf() {
    $("#perfBox").innerHTML = "<div class='scroll'><table><tr><th>Model</th><th>Test boxes</th><th>Precision</th><th>Recall</th><th>F1</th><th>mAP50</th><th>mAP50-95</th><th>TP / FP / FN @0.25</th><th>Best epoch / run</th></tr>" + Object.values(models).map((m) => "<tr><td>" + esc(m.title) + "</td><td>" + m.test_boxes + "</td><td>" + m.precision + "</td><td>" + m.recall + "</td><td>" + m.f1 + "</td><td>" + m.map50 + "</td><td>" + m.map5095 + "</td><td>" + m.tp + " / " + m.fp + " / " + m.fn + "</td><td>" + m.best_epoch + " / " + m.epochs_run + "</td></tr>").join("") + "</table></div><p class='muted'>Values come from the held-out test split in the Midterm item 18 evaluation.</p>";
  }

  /* ---------- admin ---------- */
  async function loadUsers() {
    const { data, error } = await sb.from("profiles").select("*").order("created_at"); if (error) return toast(error.message, true);
    $("#userTable").innerHTML = "<tr><th>Email</th><th>Name</th><th>Role</th><th>Active</th><th>Actions</th></tr>" + data.map((u) => "<tr><td>" + esc(u.email) + "</td><td>" + esc(u.full_name) + "</td><td>" + u.role + "</td><td>" + u.is_active + "</td><td>" + (u.id === me.id ? "(you)" : "<button data-a='role' data-id='" + u.id + "' data-v='" + (u.role === "admin" ? "user" : "admin") + "'>Make " + (u.role === "admin" ? "user" : "admin") + "</button> <button class='alt' data-a='active' data-id='" + u.id + "' data-v='" + !u.is_active + "'>" + (u.is_active ? "Deactivate" : "Activate") + "</button>") + "</td></tr>").join("");
  }
  $("#userTable").onclick = async (e) => {
    const b = e.target.closest("button[data-a]"); if (!b) return;
    const patch = b.dataset.a === "role" ? { role: b.dataset.v } : { is_active: b.dataset.v === "true" };
    const { error } = await sb.from("profiles").update(patch).eq("id", b.dataset.id);
    if (error) return toast(error.message, true); toast("User updated."); loadUsers();
  };

  /* ---------- modal ---------- */
  function openModal(html) { $("#modalBody").innerHTML = html; $("#modal").hidden = false; }
  $("#closeModal").onclick = () => ($("#modal").hidden = true);

  sb.auth.onAuthStateChange((ev) => { if (ev === "SIGNED_OUT") { me = null; showApp(false); } });
  loadProfile();
})();
