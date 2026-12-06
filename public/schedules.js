import { $, api, badge, button, closeDialog, date, dialogHead, esc, icon, modal, pageHeading, refreshState, rerender, store, toast, triggerLabel } from "./lib.js";
import { isActive, showRun, trackRun } from "./views/runs.js";

const weekdayNames = ["일", "월", "화", "수", "목", "금", "토"];

export function dayKey(value, timezone = "Asia/Seoul") {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(value));
  const part = (type) => parts.find((p) => p.type === type).value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function calendarDays() {
  const today = dayKey(new Date());
  const end = new Date(`${today}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() + ((7 - end.getUTCDay()) % 7));
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - 181);
  return Array.from({ length: 182 }, (_, i) => {
    const d = new Date(start);
    d.setUTCDate(d.getUTCDate() + i);
    return d.toISOString().slice(0, 10);
  });
}

export function frequencyLabel(s) {
  return `${s.frequency === "daily" ? "매일" : `${s.daysOfWeek?.map((n) => weekdayNames[n]).join("·")}요일`} ${s.time}`;
}

const workflowName = (id) => store.state.workflows.find((w) => w.id === id)?.name || id;

function render() {
  const { state, ui } = store;
  const scope = ui.scheduleWorkflow || "all";
  const schedules = state.schedules;
  const filtered = schedules.filter((s) => scope === "all" || s.workflowId === scope);
  const runs = state.runs.filter((r) => scope === "all" || r.workflowId === scope);
  const days = calendarDays();
  const today = dayKey(new Date());
  const grouped = new Map(days.map((day) => [day, []]));
  runs.forEach((r) => grouped.get(dayKey(r.startedAt))?.push(r));
  const enabled = schedules.filter((s) => s.enabled);
  const next = enabled.filter((s) => s.nextRunAt).sort((a, b) => a.nextRunAt.localeCompare(b.nextRunAt))[0];
  const succeeded = runs.filter((r) => r.status === "succeeded").length;
  let lastMonth = "";
  const months = Array.from({ length: 26 }, (_, i) => {
    const month = Number(days[i * 7].slice(5, 7));
    const text = month === lastMonth ? "" : `${month}월`;
    lastMonth = month;
    return `<span>${text}</span>`;
  }).join("");
  const cells = days
    .map((day) => {
      const dayRuns = grouped.get(day);
      const good = dayRuns.filter((r) => r.status === "succeeded").length;
      const bad = dayRuns.filter((r) => r.status === "failed").length;
      const live = dayRuns.filter(isActive).length;
      const future = day > today;
      const cls = future ? "future" : bad ? (good ? "mixed" : "failed") : good ? (good > 2 ? "level3" : good > 1 ? "level2" : "level1") : live ? "level1" : "empty-day";
      const label = `${day} · ${future ? "예정일" : dayRuns.length ? `${dayRuns.length}회 실행 · 성공 ${good} · 실패 ${bad}${live ? ` · 진행 중 ${live}` : ""}` : "실행 없음"}`;
      return `<button type="button" class="heatmap-day ${cls} ${day === today ? "today" : ""}" data-action="sch-day" data-date="${day}" title="${esc(label)}" aria-label="${esc(label)}" ${future ? "disabled" : ""}></button>`;
    })
    .join("");
  const rows = filtered
    .map((s) => {
      const last = state.runs.find((r) => r.id === s.lastRunId);
      return `<tr><td><button type="button" class="schedule-title" data-action="sch-edit" data-id="${esc(s.id)}">${esc(s.name)}</button><small class="block">${esc(workflowName(s.workflowId))}</small>${s.lastError ? `<small class="error-text block">${esc(s.lastError)}</small>` : ""}</td><td><strong>${esc(frequencyLabel(s))}</strong><small class="block">${esc(s.timezone)}</small></td><td>${s.enabled ? date(s.nextRunAt) : "일시정지"}${s.enabled && s.nextRunAt && s.nextRunAt < new Date().toISOString() ? '<small class="block">예약 시간 도달 · 실행 대기</small>' : ""}</td><td>${last ? `<button type="button" class="text-button" data-action="run-detail" data-id="${esc(last.id)}">${badge(last.status)}</button>` : s.lastRunAt ? date(s.lastRunAt) : '<span class="muted">아직 실행하지 않음</span>'}</td><td><button type="button" class="schedule-toggle ${s.enabled ? "on" : ""}" role="switch" aria-checked="${s.enabled}" aria-label="${esc(s.name)} 예약 사용" data-action="sch-toggle" data-id="${esc(s.id)}"><span></span></button><span class="toggle-label">${s.enabled ? "활성" : "일시정지"}</span></td><td><div class="schedule-actions"><button type="button" class="icon-btn" data-action="sch-run-now" data-id="${esc(s.id)}" aria-label="${esc(s.name)} 지금 실행" title="예약은 그대로 두고 지금 한 번 실행">${icon("play")}</button>${button("설정", "sch-edit", { class: "small", data: { id: s.id } })}</div></td></tr>`;
    })
    .join("");
  return `${ui.offline ? `<div class="callout error">${icon("alert")}<div><strong>로컬 서버와 연결이 끊겼습니다</strong><p>아래는 마지막으로 확인한 상태입니다(${date(ui.lastSyncedAt)}). 서버나 Docker 컨테이너를 확인하세요.</p></div></div>` : ""}${pageHeading("RHYTHM", "스케줄", "워크플로마다 실행 시각을 정하고, 실제 실행 기록을 캘린더로 확인합니다. 예약 실행은 저장된 워크플로를 사용합니다.", button("새 스케줄", "sch-new", { primary: true, icon: "plus" }))}
  <div class="metrics-row"><div class="metric"><span class="metric-icon teal">${icon("calendar")}</span><div><span>활성 스케줄</span><strong>${enabled.length}<small>개 / 전체 ${schedules.length}</small></strong></div></div><div class="metric"><span class="metric-icon blue">${icon("clock")}</span><div><span>다음 예약 실행</span><strong class="metric-text">${next ? date(next.nextRunAt) : "예약 없음"}</strong></div></div><div class="metric"><span class="metric-icon violet">${icon("check")}</span><div><span>성공한 실행 (조회 범위)</span><strong>${succeeded}<small>회</small></strong></div></div></div>
  <section class="surface calendar-panel"><div class="section-toolbar"><div><h2>실행 캘린더</h2><p>최근 26주 · 실제 실행 기록 기준 · 날짜를 눌러 실행을 확인하세요</p></div><label class="inline-field"><span>워크플로</span><select id="schedule-workflow-filter"><option value="all">모든 워크플로</option>${state.workflows.map((w) => `<option value="${esc(w.id)}" ${scope === w.id ? "selected" : ""}>${esc(w.name)}</option>`).join("")}</select></label></div>
  <div class="calendar-scroll"><div class="calendar-inner"><div class="calendar-months" aria-hidden="true">${months}</div><div class="calendar-with-days"><div class="calendar-weekdays" aria-hidden="true"><span>월</span><span></span><span>수</span><span></span><span>금</span><span></span><span>일</span></div><div class="heatmap">${cells}</div></div></div></div>
  <div class="calendar-legend"><span>Asia/Seoul 기준 · 최근 1,000회 실행을 보관합니다</span><div><i class="legend-square empty-day"></i>실행 없음<i class="legend-square level1"></i>성공<i class="legend-square mixed"></i>일부 실패<i class="legend-square failed"></i>실패</div></div></section>
  <section class="surface"><div class="section-toolbar"><div><h2>등록된 스케줄 <span class="count">${filtered.length}</span></h2><p>워크플로별로 여러 예약을 독립적으로 관리할 수 있습니다</p></div><span class="scheduler-status ${ui.offline ? "offline" : ""}"><span class="tiny-dot"></span>${ui.offline ? "서버 연결 끊김" : "로컬 스케줄러 · 15초마다 확인"}</span></div>
  ${filtered.length ? `<div class="table-scroll"><table class="list-table"><thead><tr><th scope="col">스케줄 / 워크플로</th><th scope="col">주기</th><th scope="col">다음 실행 (한국 시간)</th><th scope="col">최근 실행</th><th scope="col">사용</th><th scope="col">관리</th></tr></thead><tbody>${rows}</tbody></table></div>` : `<div class="empty">${icon("calendar")}<h3>반복되는 일은 스케줄에 맡기세요</h3><p>매일 아침 9시, 또는 필요한 요일만.<br>워크플로마다 실행 시간을 정할 수 있습니다.</p><div class="empty-actions">${button("첫 스케줄 만들기", "sch-new", { primary: true, icon: "plus" })}</div></div>`}</section>
  <p class="footnote">${icon("info")}컴퓨터와 Tide 서버가 켜져 있을 때 실행됩니다. 꺼져 있던 동안 지난 예약은 재시작 시 한 번으로 합쳐 실행하며, 전체 기간을 재처리하지 않습니다.</p>`;
}

export function renderScheduleForm(schedule) {
  const { state, ui } = store;
  const s = schedule || { workflowId: ui.workflowId, name: "", frequency: "daily", time: "09:00", daysOfWeek: [1, 2, 3, 4, 5], timezone: "Asia/Seoul", enabled: true };
  return `${dialogHead(schedule ? "스케줄 설정" : "새 스케줄", "예약 실행은 마지막으로 저장된 워크플로를 사용합니다.")}<form id="schedule-form" ${schedule ? `data-id="${esc(s.id)}"` : ""}><div class="field"><label for="sch-wf">워크플로</label><select id="sch-wf" name="workflowId" required>${state.workflows.map((w) => `<option value="${esc(w.id)}" ${w.id === s.workflowId ? "selected" : ""}>${esc(w.name)}</option>`).join("")}</select></div><div class="field"><label for="sch-name">스케줄 이름</label><input id="sch-name" name="name" placeholder="예: 평일 아침 가격 갱신" value="${esc(s.name)}" maxlength="100" required></div><div class="grid-2"><div class="field"><label for="schedule-frequency">주기</label><select name="frequency" id="schedule-frequency"><option value="daily" ${s.frequency === "daily" ? "selected" : ""}>매일</option><option value="weekly" ${s.frequency === "weekly" ? "selected" : ""}>요일 선택</option></select></div><div class="field"><label for="sch-time">시각</label><input id="sch-time" name="time" type="time" value="${esc(s.time)}" required></div></div><fieldset class="weekday-field" id="weekday-field" ${s.frequency === "daily" ? "hidden" : ""}><legend>실행할 요일</legend><div class="weekday-choices">${[1, 2, 3, 4, 5, 6, 0].map((n) => `<label><input type="checkbox" name="weekday" value="${n}" ${s.daysOfWeek?.includes(n) ? "checked" : ""}><span>${weekdayNames[n]}</span></label>`).join("")}</div></fieldset><div class="field"><label for="sch-tz">시간대</label><select id="sch-tz" name="timezone"><option value="Asia/Seoul" ${s.timezone === "Asia/Seoul" ? "selected" : ""}>Asia/Seoul · 한국 시간</option><option value="UTC" ${s.timezone === "UTC" ? "selected" : ""}>UTC</option></select></div><label class="check"><input name="enabled" type="checkbox" ${s.enabled ? "checked" : ""}> 스케줄 사용</label><div class="dialog-footer">${schedule ? button("삭제", "sch-delete", { class: "danger", icon: "trash" }) : ""}<button class="btn primary" type="submit">${schedule ? "변경 사항 저장" : "스케줄 만들기"}</button></div></form>`;
}

function renderDayDetail(day) {
  const scope = store.ui.scheduleWorkflow || "all";
  const runs = store.state.runs.filter((r) => dayKey(r.startedAt) === day && (scope === "all" || r.workflowId === scope));
  return `${dialogHead(`${esc(day)} 실행 기록`, `${runs.length}회 실행 · Asia/Seoul 기준`)}${
    runs.length
      ? `<div class="day-run-list">${runs.map((r) => `<button type="button" data-action="run-detail" data-id="${esc(r.id)}"><span><strong>${esc(r.workflowName)}</strong><small>${date(r.startedAt)} · ${triggerLabel(r.trigger)}</small></span>${badge(r.status)}</button>`).join("")}</div>`
      : '<div class="calendar-day-empty"><p>이 날짜에 기록된 실행이 없습니다.</p><small>예약이 있어도 실제로 실행되기 전에는 캘린더에 표시하지 않습니다.</small></div>'
  }`;
}

function mount() {
  const el = $(".calendar-scroll");
  if (!el) return;
  el.scrollLeft = store.ui.calendarScroll ?? el.scrollWidth;
  el.addEventListener("scroll", () => (store.ui.calendarScroll = el.scrollLeft), { passive: true });
}

function openForm(id) {
  store.ui.scheduleId = id || null;
  modal(renderScheduleForm(store.state.schedules.find((s) => s.id === id)));
}

export default {
  render,
  mount,
  actions: {
    "sch-new": () => openForm(),
    "sch-edit": (el) => openForm(el.dataset.id),
    "sch-day": (el) => modal(renderDayDetail(el.dataset.date)),
    "sch-toggle": async (el) => {
      el.disabled = true;
      const s = store.state.schedules.find((x) => x.id === el.dataset.id);
      try {
        await api(`/schedules/${encodeURIComponent(s.id)}/toggle`, { json: { enabled: !s.enabled } });
        await refreshState();
        rerender();
        toast(s.enabled ? "스케줄을 일시정지했습니다." : "스케줄을 다시 켰습니다.");
      } finally {
        el.disabled = false;
      }
    },
    "sch-run-now": async (el) => {
      el.disabled = true;
      try {
        const { runId } = await api(`/schedules/${encodeURIComponent(el.dataset.id)}/run-now`, { method: "POST" });
        await refreshState();
        rerender();
        showRun(runId);
        trackRun(runId, { notify: true });
        toast("지금 실행을 시작했습니다. 다음 예약 시각은 그대로입니다.");
      } finally {
        el.disabled = false;
      }
    },
    "sch-delete": async () => {
      if (!store.ui.scheduleId) return;
      await api(`/schedules/${encodeURIComponent(store.ui.scheduleId)}`, { method: "DELETE" });
      await refreshState();
      closeDialog();
      rerender();
      toast("스케줄을 삭제했습니다. 기존 실행 기록은 유지됩니다.");
    },
  },
  submit: {
    "schedule-form": async (form, values) => {
      const data = {
        name: values.name,
        workflowId: values.workflowId,
        frequency: values.frequency,
        time: values.time,
        timezone: values.timezone,
        daysOfWeek: new FormData(form).getAll("weekday").map(Number),
        enabled: new FormData(form).has("enabled"),
      };
      if (data.frequency === "weekly" && !data.daysOfWeek.length) throw new Error("실행할 요일을 하나 이상 고르세요.");
      const id = form.dataset.id;
      const result = await api(id ? `/schedules/${encodeURIComponent(id)}` : "/schedules", { method: id ? "PUT" : "POST", json: data });
      await refreshState();
      closeDialog();
      rerender();
      toast(result.enabled ? `스케줄을 저장했습니다. 다음 실행 ${date(result.nextRunAt)}` : "일시정지된 스케줄을 저장했습니다.");
    },
  },
  change(e) {
    if (e.target.id === "schedule-frequency") {
      $("#weekday-field").hidden = e.target.value !== "weekly";
      return true;
    }
    if (e.target.id === "schedule-workflow-filter") {
      store.ui.scheduleWorkflow = e.target.value;
      rerender();
      return true;
    }
    return false;
  },
};
