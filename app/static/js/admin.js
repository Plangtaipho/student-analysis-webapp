// Admin: review payment slips, list teachers.
(async function () {
  const $ = (s) => document.getElementById(s);
  const BADGE = { pending: "badge-trial", approved: "badge-open", rejected: "badge-danger" };

  function slipCard(s) {
    return `
      <article class="slip-card" data-id="${s.id}">
        <a href="/api/admin/subscriptions/${s.id}/slip" target="_blank" rel="noopener" class="slip-thumb">
          <img src="/api/admin/subscriptions/${s.id}/slip" alt="สลิปของ ${API.esc(s.teacher.full_name)}" loading="lazy">
        </a>
        <div class="slip-info">
          <h3>${API.esc(s.teacher.full_name)}</h3>
          <div class="muted small">${API.esc(s.teacher.school_name)}<br>${API.esc(s.teacher.email)}</div>
          <div class="mt-2">ภาคเรียนที่ ${s.semester}/${s.academic_year} · ${s.amount} บาท</div>
          <div class="muted small">${s.submitted_at ? "ส่งเมื่อ " + API.thaiDateTime(s.submitted_at) : ""}</div>
          <span class="badge ${BADGE[s.status]} mt-2">${API.esc(s.status_text)}</span>
          ${s.reject_reason ? `<div class="small stamp-text">เหตุผล: ${API.esc(s.reject_reason)}</div>` : ""}
          <div class="row mt-3">
            ${s.status !== "approved" ? `<button class="btn btn-primary btn-sm" data-act="approve">เปิดใช้งานอีกครั้ง</button>` : ""}
            ${s.status !== "rejected" ? `<button class="btn btn-sm" data-act="reject">ปฏิเสธ</button>` : ""}
          </div>
          <form class="reject-form hidden mt-2">
            <input name="reason" required minlength="2" maxlength="200" placeholder="เหตุผล เช่น ยอดเงินไม่ตรง / สลิปไม่ชัด" aria-label="เหตุผลที่ปฏิเสธ">
            <button class="btn btn-sm btn-danger" type="submit">ยืนยันปฏิเสธ</button>
          </form>
        </div>
      </article>`;
  }

  async function loadSubs() {
    const list = await API.get(`/api/admin/subscriptions?status_filter=${$("sub-filter").value}`);
    $("subs").innerHTML = list.map(slipCard).join("");
    $("subs-empty").classList.toggle("hidden", list.length > 0);
  }

  async function loadTeachers() {
    const list = await API.get("/api/admin/teachers");
    $("teacher-count").textContent = `(${list.length} คน)`;
    $("teachers-body").innerHTML = list.map((t) => `
      <tr><td class="who">${API.esc(t.full_name)}<span class="when">${API.esc(t.email)}</span></td>
      <td>${API.esc(t.school_name)}</td><td>${t.rooms}</td><td>${t.paid_terms}</td>
      <td class="small">${API.thaiDateTime(t.created_at)}</td>
      <td><div class="row">
        <button class="btn btn-sm" type="button" data-fix-name="${t.id}" data-name="${API.esc(t.full_name)}" data-school="${API.esc(t.school_name)}">แก้ชื่อ</button>
        ${t.rooms ? `<button class="btn btn-sm" type="button" data-rooms="${t.id}" aria-expanded="false">ห้อง/รหัสวิชา</button>` : ""}
      </div></td></tr>`).join("");
  }

  // A teacher's classrooms: the admin corrects subject name, รหัสวิชา or ชั้น on request.
  function roomForm(r) {
    return `
      <form class="room-fix" data-room="${r.id}">
        <div class="muted small">ภาคเรียนที่ ${r.semester}/${r.academic_year} · ส่งแล้ว ${r.submitted} คน${r.mixed_classes ? " · ห้องคละ" : ""}</div>
        <div class="fields mt-2">
          <div class="field half"><label>ชื่อวิชา</label><input name="subject_name" required maxlength="120" value="${API.esc(r.subject_name)}"></div>
          <div class="field third"><label>รหัสวิชา</label><input name="subject_code" maxlength="20" value="${API.esc(r.subject_code)}"></div>
          <div class="field third span-3"><label>ชั้น</label><input name="grade_label" required maxlength="40" value="${API.esc(r.grade_label)}"></div>
        </div>
        <button class="btn btn-sm btn-primary mt-2" type="submit">บันทึก</button>
      </form>`;
  }

  async function toggleRooms(btn) {
    const tr = btn.closest("tr");
    const open = tr.nextElementSibling && tr.nextElementSibling.classList.contains("rooms-row");
    if (open) {
      tr.nextElementSibling.remove();
      btn.setAttribute("aria-expanded", "false");
      return;
    }
    try {
      const rooms = await API.get(`/api/admin/teachers/${btn.dataset.rooms}/classrooms`);
      tr.insertAdjacentHTML("afterend", `<tr class="rooms-row"><td colspan="6">${rooms.map(roomForm).join("") || '<p class="muted small">ไม่มีห้อง</p>'}</td></tr>`);
      btn.setAttribute("aria-expanded", "true");
    } catch (e) { API.toast(e.message); }
  }

  $("teachers-body").addEventListener("submit", async (ev) => {
    const form = ev.target.closest("form.room-fix");
    if (!form) return;
    ev.preventDefault();
    const btn = form.querySelector("button[type=submit]");
    btn.disabled = true;
    try {
      await API.put(`/api/admin/classrooms/${form.dataset.room}`, {
        subject_name: form.subject_name.value,
        subject_code: form.subject_code.value,
        grade_label: form.grade_label.value,
      });
      API.toast("แก้ข้อมูลวิชาแล้ว ครูออก PDF ใหม่จะได้ข้อมูลที่แก้");
    } catch (e) { API.toast(e.message); }
    btn.disabled = false;
  });

  // Teachers' names lock once they pay; the admin fixes typos on request.
  $("teachers-body").addEventListener("click", async (ev) => {
    const roomsBtn = ev.target.closest("button[data-rooms]");
    if (roomsBtn) { await toggleRooms(roomsBtn); return; }
    const btn = ev.target.closest("button[data-fix-name]");
    if (!btn) return;
    const full_name = prompt("ชื่อ-สกุล (มีคำนำหน้า)", btn.dataset.name);
    if (full_name === null) return;
    const school_name = prompt("โรงเรียน", btn.dataset.school);
    if (school_name === null) return;
    try {
      await API.put(`/api/admin/teachers/${btn.dataset.fixName}/name`, { full_name, school_name });
      API.toast("แก้ชื่อแล้ว");
      await loadTeachers();
    } catch (e) { API.toast(e.message); }
  });

  $("sub-filter").addEventListener("change", loadSubs);

  $("subs").addEventListener("click", async (ev) => {
    const btn = ev.target.closest("button[data-act]");
    if (!btn) return;
    const card = btn.closest(".slip-card");
    if (btn.dataset.act === "reject") {
      card.querySelector(".reject-form").classList.toggle("hidden");
      return;
    }
    btn.disabled = true;
    try {
      await API.post(`/api/admin/subscriptions/${card.dataset.id}/approve`);
      API.toast("เปิดใช้งานแล้ว");
      await Promise.all([loadSubs(), loadTeachers()]);
    } catch (e) { API.toast(e.message); btn.disabled = false; }
  });

  $("subs").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const card = ev.target.closest(".slip-card");
    try {
      await API.post(`/api/admin/subscriptions/${card.dataset.id}/reject`, { reason: ev.target.reason.value });
      API.toast("ปฏิเสธแล้ว ครูจะเห็นเหตุผลในหน้าชำระเงิน");
      await loadSubs();
    } catch (e) { API.toast(e.message); }
  });

  try {
    await API.loadMe();
    await Promise.all([loadSubs(), loadTeachers()]);
  } catch (e) { API.toast(e.message); }
})();
